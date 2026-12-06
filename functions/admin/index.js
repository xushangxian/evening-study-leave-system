const pkg = require("@cloudbase/js-sdk");
const cloudbase = pkg.default || pkg;
const crypto = require("crypto");

const ENV = process.env.CLOUDBASE_ENV || "YOUR_ENV_ID";
const app = cloudbase.init({ env: ENV });
const db = app.rdb();

function check(res) {
  if (res && res.error) throw new Error(res.error.message || String(res.error));
  return res.data;
}
function hashPass(salt, password) {
  return crypto.createHash("sha256").update(salt + password).digest("hex");
}
function mapConfig(row) {
  return {
    key: row.key, className: row.class_name, slots: row.slots, deadline: row.deadline,
    openTime: row.open_time || "06:00",
    passSalt: row.pass_salt, adminPassHash: row.admin_pass_hash, pushToken: row.push_token,
    channels: row.channels || { wecom: true, dingtalk: false, qq: false },
    wecomWebhook: row.wecom_webhook || "",
    dingtalkWebhook: row.dingtalk_webhook || "",
    dingtalkSecret: row.dingtalk_secret || "",
    qqAppid: row.qq_appid || "",
    qqGroupOpenid: row.qq_group_openid || "",
    // 密钥类只回显「已配置/未配置」，不回传明文，避免明文在管理端往返
    dingtalkSecretSet: !!row.dingtalk_secret,
    qqAppsecretSet: !!row.qq_appsecret,
  };
}
function mapRow(row) {
  return { _id: row.id, date: row.leave_date, name: row.name, slot: row.slot, reason: row.reason, createdAt: row.created_at, updatedAt: row.updated_at, deviceId: row.device_id || "" };
}

exports.main = async (event) => {
  try {
    const { password, action, date, id, patch, names, configPatch, name, pin, slot, reason } = event || {};
    const cfgRow = check(await db.from("app_config").select("*").eq("key", "main"))[0];
    if (!cfgRow) return { ok: false, error: "配置未初始化" };
    const config = mapConfig(cfgRow);
    if (typeof password !== "string" || hashPass(config.passSalt, password) !== config.adminPassHash) {
      return { ok: false, error: "口令错误" };
    }

    if (action === "list") {
      const rows = check(await db.from("leaves").select("*").eq("leave_date", date || "1970-01-01").order("created_at"));
      // 同一设备当日替多人提交 → 异常标记
      const deviceCount = {};
      rows.forEach(r => { if (r.device_id) deviceCount[r.device_id] = (deviceCount[r.device_id] || 0) + 1; });
      const dupDevices = Object.keys(deviceCount).filter(d => deviceCount[d] > 1);
      // 请假码：姓名 → 明文码（仅班长后台可见，匿名不可读 student_pins）
      const pinRows = check(await db.from("student_pins").select("name,pin_plain").order("name")) || [];
      const pins = {};
      pinRows.forEach(r => { if (r.pin_plain) pins[r.name] = r.pin_plain; });
      // 名单 + 学号（学号仅服务端可读，匿名走 roster_public 视图拿不到）
      const students = check(await db.from("roster").select("name,student_id").order("sort_order")) || [];
      return { ok: true, rows: rows.map(mapRow), config, dupDevices, pinNames: pinRows.map(r => r.name), pins, students };
    }
    if (action === "setPin") {
      if (typeof name !== "string" || !name.trim()) return { ok: false, error: "缺少姓名" };
      if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) return { ok: false, error: "请假码必须是 4 位数字" };
      const cleanName = name.trim();
      const salt = crypto.randomBytes(4).toString("hex");
      const now = new Date().toISOString();
      const existing = check(await db.from("student_pins").select("name").eq("name", cleanName));
      if (existing.length) {
        check(await db.from("student_pins").update({
          pin_salt: salt, pin_hash: hashPass(salt, pin), pin_plain: pin, updated_at: now
        }).eq("name", cleanName));
      } else {
        check(await db.from("student_pins").insert({
          name: cleanName, pin_salt: salt, pin_hash: hashPass(salt, pin), pin_plain: pin,
          created_at: now, updated_at: now
        }));
      }
      return { ok: true, name: cleanName };
    }
    if (action === "resetPin") {
      if (typeof name !== "string" || !name.trim()) return { ok: false, error: "缺少姓名" };
      check(await db.from("student_pins").delete().eq("name", name.trim()));
      return { ok: true, name: name.trim() };
    }
    if (action === "all") {
      const rows = check(await db.from("leaves").select("*"));
      return { ok: true, rows: rows.map(mapRow) };
    }
    // 班长代填：手动补录一条请假，不受提交窗口/请假码/设备限额限制（口令已校验）。
    // 姓名须在班级名单中；同日同人已有记录则覆盖（与前台重复提交覆盖一致）。
    // device_id 留空标记为"班长代填"，不参与同设备多条的异常统计。
    if (action === "add") {
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "缺少有效的请假日期" };
      if (typeof name !== "string" || !name.trim()) return { ok: false, error: "请选择姓名" };
      const cleanName = name.trim();
      const roster = check(await db.from("roster").select("id").eq("name", cleanName));
      if (!roster.length) return { ok: false, error: "姓名不在班级名单中" };
      if (typeof slot !== "string" || !slot.trim() || slot.length > 100) return { ok: false, error: "请填写请假时段" };
      if (typeof reason !== "string" || reason.length > 500) return { ok: false, error: "原因不能超过 500 字" };
      const r = reason.trim();
      if (!r) return { ok: false, error: "请填写请假原因" };
      // 与前台一致：去掉"生病：/有事：/其他："标签后，去空白至少 10 字
      const TAGS = ["生病", "有事", "其他"];
      let body = r;
      for (const t of TAGS) {
        for (const sep of ["：", ":"]) {
          const pre = t + sep;
          if (r === pre || r.indexOf(pre) === 0) { body = r.slice(pre.length).trim(); break; }
        }
        if (body !== r) break;
      }
      if (!body) return { ok: false, error: "请在标签后补充具体原因" };
      if (body.replace(/\s/g, "").length < 10) return { ok: false, error: "请假原因至少 10 个字，请写清楚具体情况" };

      const now = new Date().toISOString();
      const existing = check(await db.from("leaves").select("id").eq("leave_date", date).eq("name", cleanName));
      const payload = {
        leave_date: date, name: cleanName, slot: slot.trim(), reason: r,
        device_id: "", updated_at: now
      };
      let overwritten = false;
      if (existing.length) {
        check(await db.from("leaves").update(payload).eq("id", existing[0].id));
        overwritten = true;
      } else {
        payload.created_at = now;
        check(await db.from("leaves").insert(payload));
      }
      return { ok: true, action: "add", date, name: cleanName, overwritten };
    }
    if (action === "update") {
      if (!id || !patch || typeof patch !== "object") return { ok: false, error: "参数不完整" };
      const safe = { updated_at: new Date().toISOString() };
      if (patch.slot !== undefined) safe.slot = String(patch.slot).slice(0, 100);
      if (patch.reason !== undefined) safe.reason = String(patch.reason).slice(0, 500);
      if (patch.name !== undefined) safe.name = String(patch.name).slice(0, 50);
      if (patch.date !== undefined) safe.leave_date = String(patch.date).slice(0, 10);
      check(await db.from("leaves").update(safe).eq("id", id));
      return { ok: true };
    }
    if (action === "delete") {
      if (!id) return { ok: false, error: "缺少记录 ID" };
      check(await db.from("leaves").delete().eq("id", id));
      return { ok: true };
    }
    if (action === "setConfig") {
      if (!configPatch || typeof configPatch !== "object") return { ok: false, error: "参数不完整" };
      const update = {};
      if (configPatch.className !== undefined) update.class_name = String(configPatch.className).slice(0, 100);
      if (configPatch.deadline !== undefined) update.deadline = String(configPatch.deadline).slice(0, 5);
      if (configPatch.openTime !== undefined) update.open_time = String(configPatch.openTime).slice(0, 5);
      if (configPatch.pushToken !== undefined) update.push_token = String(configPatch.pushToken).slice(0, 500);
      if (configPatch.wecomWebhook !== undefined) update.wecom_webhook = String(configPatch.wecomWebhook).slice(0, 500);
      if (configPatch.dingtalkWebhook !== undefined) update.dingtalk_webhook = String(configPatch.dingtalkWebhook).slice(0, 500);
      if (configPatch.dingtalkSecret !== undefined) update.dingtalk_secret = String(configPatch.dingtalkSecret).slice(0, 200);
      if (configPatch.qqAppid !== undefined) update.qq_appid = String(configPatch.qqAppid).slice(0, 100);
      if (configPatch.qqAppsecret !== undefined) update.qq_appsecret = String(configPatch.qqAppsecret).slice(0, 200);
      if (configPatch.qqGroupOpenid !== undefined) update.qq_group_openid = String(configPatch.qqGroupOpenid).slice(0, 100);
      if (configPatch.channels && typeof configPatch.channels === "object") {
        update.channels = {
          wecom: !!configPatch.channels.wecom,
          dingtalk: !!configPatch.channels.dingtalk,
          qq: !!configPatch.channels.qq,
        };
      }
      if (Array.isArray(configPatch.slots)) update.slots = configPatch.slots.map((s) => String(s).slice(0, 100)).filter(Boolean).slice(0, 20);
      if (configPatch.newPassword) {
        const salt = crypto.randomBytes(4).toString("hex");
        update.pass_salt = salt;
        update.admin_pass_hash = hashPass(salt, String(configPatch.newPassword));
      }
      check(await db.from("app_config").update(update).eq("key", "main"));
      const next = check(await db.from("app_config").select("*").eq("key", "main"))[0];
      return { ok: true, config: mapConfig(next) };
    }
    if (action === "setRoster") {
      if (!Array.isArray(names) || !names.length || names.length > 100) return { ok: false, error: "名单需为 1-100 个姓名" };
      const clean = names.map((n) => String(n).trim()).filter(Boolean);
      // 重建名单前保留原学号（按姓名映射）
      const oldRows = check(await db.from("roster").select("name,student_id")) || [];
      const sidByName = {};
      oldRows.forEach(r => { sidByName[String(r.name).trim()] = r.student_id || ""; });
      check(await db.from("roster").delete().gte("id", 0));
      const rows = clean.map((n, i) => ({ name: n, sort_order: i + 1, student_id: sidByName[n] || "" }));
      check(await db.from("roster").insert(rows));
      return { ok: true, count: clean.length };
    }
    return { ok: false, error: "未知操作" };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
};
