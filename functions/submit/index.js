const pkg = require("@cloudbase/js-sdk");
const cloudbase = pkg.default || pkg;
const crypto = require("crypto");

const ENV = process.env.CLOUDBASE_ENV || "YOUR_ENV_ID";
const app = cloudbase.init({ env: ENV });
const db = app.rdb();

function shanghai() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}
const DEFAULT_OPEN_TIME = "06:00"; // 配置缺失时的兜底开放时刻；实际值从 app_config.open_time 读取
function nextDate(date) {
  return new Date(Date.parse(date + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
}
function check(res) {
  if (res && res.error) throw new Error(res.error.message || String(res.error));
  return res.data;
}
function hashPass(salt, password) {
  return crypto.createHash("sha256").update(salt + password).digest("hex");
}

// 实例级 PIN 失败限速：同一姓名连续猜错 5 次后，10 分钟内拒绝
const pinFails = new Map();
function isRateLimited(name) {
  const f = pinFails.get(name);
  if (!f) return false;
  if (Date.now() < f.until) return f.count >= 5;
  pinFails.delete(name);
  return false;
}
function markFail(name) {
  const f = pinFails.get(name) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) f.until = Date.now() + 10 * 60 * 1000;
  pinFails.set(name, f);
}
function clearFails(name) { pinFails.delete(name); }

// 校验请假码；首次提交时自动设置（allowFirst=true）。返回 {ok, error?, mode?}
async function ensurePin(name, pinRaw, allowFirst) {
  if (isRateLimited(name)) return { ok: false, error: "尝试次数过多，请 10 分钟后再试" };
  const pins = check(await db.from("student_pins").select("*").eq("name", name));
  if (!pins.length) {
    if (!allowFirst) return { ok: false, error: "该姓名尚未设置请假码，请先提交一次完成设置" };
    if (!/^\d{4}$/.test(pinRaw)) return { ok: false, error: "请设置 4 位数字请假码（首次提交时自行设置并牢记）" };
    const salt = crypto.randomBytes(4).toString("hex");
    const now = new Date().toISOString();
    const row = { name, pin_salt: salt, pin_hash: hashPass(salt, pinRaw), pin_plain: pinRaw, created_at: now, updated_at: now };
    try {
      check(await db.from("student_pins").insert(row));
    } catch (e) {
      // 并发双击首设：主键冲突后重新读取，走"已有码"匹配分支
      const again = check(await db.from("student_pins").select("*").eq("name", name));
      if (!again.length) throw e;
      const r = again[0];
      if (hashPass(r.pin_salt, pinRaw) !== r.pin_hash) {
        markFail(name);
        return { ok: false, error: "请假码错误，请重新输入" };
      }
    }
    clearFails(name);
    return { ok: true, mode: "first" };
  }
  const r = pins[0];
  if (!/^\d{4}$/.test(pinRaw) || hashPass(r.pin_salt, pinRaw) !== r.pin_hash) {
    markFail(name);
    return { ok: false, error: "请假码错误，请重新输入" };
  }
  clearFails(name);
  return { ok: true, mode: "existing" };
}

exports.main = async (event) => {
  try {
    const { action = "submit", date, name, slot, reason, pin, deviceId } = event || {};
    const info = shanghai();

    // 前台私有读取：本机设备只拿到自己那天的请假记录（其余成员对前台不可见）
    // 放在所有校验之前，避免受 target/姓名/理由等提交校验影响。
    // 不返回当天总人数：请假用户不应得知有谁/多少人请假。
    if (action === "mine") {
      const d = (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) ? date : info.date;
      const mDid = typeof deviceId === "string" ? deviceId.slice(0, 64) : "";
      if (!mDid) return { ok: true, rows: [] };
      const rows = check(await db.from("leaves").select("*").eq("leave_date", d).eq("device_id", mDid));
      return { ok: true, rows };
    }

    const cfg = check(await db.from("app_config").select("*").eq("key", "main"))[0] || { deadline: "17:30", open_time: DEFAULT_OPEN_TIME };
    // 提交窗口：每天 open_time（默认 06:00）至 deadline（默认 17:30）开放；
    // 两个时刻都由班长在后台设置。截止后停止提交，次日 open_time 才重新开放。
    // target 永远是提交当天，随日期自动更新，不再自动切到次日。
    const openTime = cfg.open_time || DEFAULT_OPEN_TIME;
    const deadline = cfg.deadline || "17:30";
    const target = info.date;
    const inWindow = info.time >= openTime && info.time < deadline;
    if (!inWindow) {
      return { ok: false, error: "当前非提交时段，每天 " + openTime + "—" + deadline + " 开放提交", target };
    }

    if (date !== target) return { ok: false, error: "只能提交当天（" + target + "）的请假", target };
    if (typeof name !== "string" || !name.trim()) return { ok: false, error: "请选择姓名" };
    const cleanName = name.trim();

    const roster = check(await db.from("roster").select("id").eq("name", cleanName));
    if (!roster.length) return { ok: false, error: "姓名不在班级名单中" };

    const did = typeof deviceId === "string" ? deviceId.slice(0, 64) : "";
    const pinRaw = typeof pin === "string" ? pin.trim() : "";

    // 撤销：只验请假码，不限设备（请假码即身份凭证）
    if (action === "cancel") {
      const p = await ensurePin(cleanName, pinRaw, false);
      if (!p.ok) return { ok: false, error: p.error, pinRequired: true };
      check(await db.from("leaves").delete().eq("leave_date", target).eq("name", cleanName));
      const rows = check(await db.from("leaves").select("id").eq("leave_date", target));
      return { ok: true, action: "cancel", target, count: rows.length };
    }
    if (action !== "submit") return { ok: false, error: "未知操作" };

    // 长期请假期间禁止本人提交（服务端校验，防止绕过前端）；撤销不受此限制。
    const longRows = check(await db.from("long_leaves").select("*").eq("name", cleanName));
    const longToday = (longRows || []).find(l => target >= String(l.start_date).slice(0, 10) && target <= String(l.end_date).slice(0, 10));
    if (longToday) {
      return { ok: false, error: "您已设置长期请假（至 " + String(longToday.end_date).slice(0, 10) + "），期间无需每日提交；如需撤销请联系班长", longLeave: true };
    }

    if (typeof slot !== "string" || !slot.trim() || slot.length > 100) return { ok: false, error: "请选择或填写请假时段" };
    if (typeof reason !== "string" || reason.length > 500) return { ok: false, error: "原因不能超过 500 字" };
    // 理由必须具体：去掉标签前缀后，去掉空白至少 10 个字
    const r = reason.trim();
    if (!r) return { ok: false, error: "请填写请假原因" };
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

    // 请假码：首次设置 / 之后校验（身份先于额度）
    const p = await ensurePin(cleanName, pinRaw, true);
    if (!p.ok) return { ok: false, error: p.error, pinRequired: true };

    // 设备限额：一台设备一天只能为一人提交；同姓名（修改/覆盖）放行；空设备ID放行
    if (did) {
      const devRows = check(await db.from("leaves").select("name").eq("leave_date", target).eq("device_id", did));
      if ((devRows || []).some(r => r.name !== cleanName)) {
        return { ok: false, error: "本设备今日已为其他同学提交过请假，如需代填请联系班长处理", deviceLimit: true };
      }
    }

    const existing = check(await db.from("leaves").select("id").eq("leave_date", target).eq("name", cleanName));
    const payload = {
      leave_date: target, name: cleanName, slot: slot.trim(), reason: reason.trim(),
      device_id: did, updated_at: new Date().toISOString()
    };
    if (existing.length) {
      check(await db.from("leaves").update(payload).eq("id", existing[0].id));
    } else {
      payload.created_at = payload.updated_at;
      check(await db.from("leaves").insert(payload));
    }
    const rows = check(await db.from("leaves").select("id").eq("leave_date", target));
    return { ok: true, action: "submit", target, count: rows.length, pinMode: p.mode };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
};
