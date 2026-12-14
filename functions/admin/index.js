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
function mapLong(row) {
  return { _id: row.id, name: row.name, startDate: row.start_date, endDate: row.end_date, reason: row.reason, createdAt: row.created_at, updatedAt: row.updated_at };
}
function validDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function shiftDate(ymd, days) {
  return new Date(Date.parse(ymd + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}
function shanghaiToday() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
// 去掉"生病：/有事：/其他："标签后的正文（与前台、代填一致）
function stripTag(r) {
  let body = r;
  for (const t of ["生病", "有事", "其他"]) {
    for (const sep of ["：", ":"]) {
      const pre = t + sep;
      if (r === pre || r.indexOf(pre) === 0) { body = r.slice(pre.length).trim(); break; }
    }
    if (body !== r) break;
  }
  return body;
}

exports.main = async (event) => {
  try {
    const { password, action, date, id, patch, names, configPatch, name, pin, slot, reason, startDate, endDate } = event || {};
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
      // 长期请假记录（覆盖当天者用于名单标注；后台管理面板用全量）
      const longRows = check(await db.from("long_leaves").select("*").order("start_date")) || [];
      return { ok: true, rows: rows.map(mapRow), config, dupDevices, pinNames: pinRows.map(r => r.name), pins, students, longLeaves: longRows.map(mapLong) };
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

    // ---------- 长期请假 ----------
    // 新增（name 唯一，已存在则整体覆盖：改起止日期/原因等价于重设）
    if (action === "addLong") {
      if (typeof name !== "string" || !name.trim()) return { ok: false, error: "请选择姓名" };
      const cleanName = name.trim();
      const roster = check(await db.from("roster").select("id").eq("name", cleanName));
      if (!roster.length) return { ok: false, error: "姓名不在班级名单中" };
      if (!validDate(startDate) || !validDate(endDate)) return { ok: false, error: "请填写有效的起止日期" };
      if (endDate < startDate) return { ok: false, error: "结束日期不能早于开始日期" };
      if (typeof reason !== "string" || reason.length > 500) return { ok: false, error: "原因不能超过 500 字" };
      const rr = reason.trim();
      const body = stripTag(rr);
      if (!body) return { ok: false, error: "请在标签后补充具体原因" };
      if (body.replace(/\s/g, "").length < 10) return { ok: false, error: "请假原因至少 10 个字，请写清楚具体情况" };
      const now = new Date().toISOString();
      const payload = { name: cleanName, start_date: startDate, end_date: endDate, reason: rr, updated_at: now };
      const existing = check(await db.from("long_leaves").select("id").eq("name", cleanName));
      if (existing.length) {
        check(await db.from("long_leaves").update(payload).eq("id", existing[0].id));
      } else {
        payload.created_at = now;
        check(await db.from("long_leaves").insert(payload));
      }
      return { ok: true, action: "addLong", name: cleanName };
    }
    // 修改（提前结束 = 把 endDate 改成今天，保留历史区间）
    if (action === "updateLong") {
      if (!id) return { ok: false, error: "缺少记录 ID" };
      if (!patch || typeof patch !== "object") return { ok: false, error: "参数不完整" };
      const cur = check(await db.from("long_leaves").select("*").eq("id", id))[0];
      if (!cur) return { ok: false, error: "记录不存在" };
      const sd = patch.startDate !== undefined ? patch.startDate : cur.start_date;
      const ed = patch.endDate !== undefined ? patch.endDate : cur.end_date;
      if (!validDate(sd) || !validDate(ed)) return { ok: false, error: "日期格式应为 YYYY-MM-DD" };
      if (ed < sd) return { ok: false, error: "结束日期不能早于开始日期" };
      const safe = { start_date: sd, end_date: ed, updated_at: new Date().toISOString() };
      if (patch.reason !== undefined) {
        const rr = String(patch.reason).trim();
        const body = stripTag(rr);
        if (!body || body.replace(/\s/g, "").length < 10) return { ok: false, error: "请假原因至少 10 个字" };
        safe.reason = rr.slice(0, 500);
      }
      check(await db.from("long_leaves").update(safe).eq("id", id));
      return { ok: true, action: "updateLong" };
    }
    // 删除整条长期请假
    if (action === "deleteLong") {
      if (!id) return { ok: false, error: "缺少记录 ID" };
      check(await db.from("long_leaves").delete().eq("id", id));
      return { ok: true };
    }
    // 近一月请假交叉表：第一列学号、第二列姓名、其余每列一天
    // 值：'请假' / ''（未请假留空） / '长期'（当天处于长期请假区间）
    if (action === "monthlyReport") {
      const days = Math.min(Math.max(parseInt(event.days, 10) || 30, 1), 60);
      const end = validDate(event.endDate) ? event.endDate : shanghaiToday();
      const start = shiftDate(end, -(days - 1));
      const dates = [];
      for (let d = start; d <= end; d = shiftDate(d, 1)) dates.push(d);
      const students = check(await db.from("roster").select("name,student_id").order("sort_order")) || [];
      const leaves = check(await db.from("leaves").select("leave_date,name").gte("leave_date", start).lte("leave_date", end)) || [];
      const longRows = check(await db.from("long_leaves").select("*")) || [];
      const leaveSet = {};
      leaves.forEach(r => { leaveSet[String(r.leave_date).slice(0, 10) + "|" + r.name] = true; });
      const longOf = name => longRows.find(l => l.name === name);
      const cells = {};
      students.forEach(st => {
        const nm = st.name, lg = longOf(nm);
        cells[nm] = dates.map(d => {
          if (lg && d >= String(lg.start_date).slice(0, 10) && d <= String(lg.end_date).slice(0, 10)) return "长期";
          return leaveSet[d + "|" + nm] ? "请假" : "";
        });
      });
      return { ok: true, action: "monthlyReport", dates, students: students.map(s => ({ name: s.name, studentId: s.student_id || "" })), cells };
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
