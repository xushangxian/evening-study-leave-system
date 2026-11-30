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
    const { password, action, date, id, patch, names, configPatch, name } = event || {};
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
      // 已设请假码的姓名（供后台「重置码」按钮显隐）
      const pinRows = check(await db.from("student_pins").select("name").order("name")) || [];
      const pinNames = pinRows.map(r => r.name);
      return { ok: true, rows: rows.map(mapRow), config, dupDevices, pinNames };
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
      check(await db.from("roster").delete().gte("id", 0));
      const rows = clean.map((n, i) => ({ name: n, sort_order: i + 1 }));
      check(await db.from("roster").insert(rows));
      return { ok: true, count: clean.length };
    }
    return { ok: false, error: "未知操作" };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
};
