const pkg = require("@cloudbase/js-sdk");
const cloudbase = pkg.default || pkg;

const ENV = process.env.CLOUDBASE_ENV || "YOUR_ENV_ID";
const app = cloudbase.init({ env: ENV });
const db = app.rdb();

function shanghai() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}
function nextDate(date) {
  return new Date(Date.parse(date + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
}
function check(res) {
  if (res && res.error) throw new Error(res.error.message || String(res.error));
  return res.data;
}
function mapRow(row) {
  if (!row) return row;
  return { _id: row.id, name: row.name, slot: row.slot, reason: row.reason, createdAt: row.created_at, updatedAt: row.updated_at };
}

exports.main = async (event) => {
  try {
    const { action = "submit", date, name, slot, reason } = event || {};
    const info = shanghai();
    const cfg = check(await db.from("app_config").select("*").eq("key", "main"))[0] || { deadline: "17:30" };
    const target = info.time < cfg.deadline ? info.date : nextDate(info.date);

    if (date !== target) return { ok: false, error: "只能提交当前应报日期（" + target + "）", target };
    if (typeof name !== "string" || !name.trim()) return { ok: false, error: "请选择姓名" };

    const roster = check(await db.from("roster").select("id").eq("name", name.trim()));
    if (!roster.length) return { ok: false, error: "姓名不在班级名单中" };

    if (action === "cancel") {
      check(await db.from("leaves").delete().eq("leave_date", target).eq("name", name.trim()));
      const rows = check(await db.from("leaves").select("id").eq("leave_date", target));
      return { ok: true, action: "cancel", target, count: rows.length };
    }
    if (action !== "submit") return { ok: false, error: "未知操作" };
    if (typeof slot !== "string" || !slot.trim() || slot.length > 100) return { ok: false, error: "请选择或填写请假时段" };
    if (typeof reason !== "string" || reason.length > 500) return { ok: false, error: "原因不能超过 500 字" };

    const existing = check(await db.from("leaves").select("id").eq("leave_date", target).eq("name", name.trim()));
    const payload = { leave_date: target, name: name.trim(), slot: slot.trim(), reason: reason.trim(), updated_at: new Date().toISOString() };
    if (existing.length) {
      check(await db.from("leaves").update(payload).eq("id", existing[0].id));
    } else {
      payload.created_at = payload.updated_at;
      check(await db.from("leaves").insert(payload));
    }
    const rows = check(await db.from("leaves").select("id").eq("leave_date", target));
    return { ok: true, action: "submit", target, count: rows.length };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
};
