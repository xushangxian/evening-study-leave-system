// 一次性脚本：导入学号 + 按学号后四位初始化请假码
// 用法：node tools/setStudentPins.js [--pin-only]
global.window = global;
if (!global.localStorage) {
  const _s = {};
  global.localStorage = { getItem: k => (k in _s ? _s[k] : null), setItem: (k, v) => { _s[k] = String(v); }, removeItem: k => { delete _s[k]; }, clear: () => { for (const k in _s) delete _s[k]; } };
}
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
const pkg = require(path.join(__dirname, "../functions/dailyPush/node_modules/@cloudbase/js-sdk"));
const cloudbase = pkg.default || pkg;
const app = cloudbase.init({ env: cfg.envId, accessKey: cfg.serverApiKey });
const db = app.rdb();
function check(res) { if (res && res.error) throw new Error(res.error.message || String(res.error)); return res.data; }
function hashPass(salt, pin) { return crypto.createHash("sha256").update(salt + pin).digest("hex"); }

// 姓名 -> 学号（注意：写入前 trim，避免不可见空白）
// 按你班级修改：["姓名", "学号"]（请假码 = 学号后四位）
// 填好后运行：node tools/setStudentPins.js
// 注意：学号属于敏感信息，含真实学号的清单请勿提交到公开仓库
const STUDENTS = [
  // ["张三", "202601010001"],
  // ["李四", "202601010002"],
];

(async () => {
  const roster = check(await db.from("roster").select("id,name,student_id").order("sort_order"));
  const rosterByName = {};
  roster.forEach(r => { rosterByName[String(r.name).trim()] = r; });
  const listNames = STUDENTS.map(s => s[0]);
  const missing = listNames.filter(n => !rosterByName[n]);
  const extra = roster.map(r => String(r.name).trim()).filter(n => listNames.indexOf(n) < 0);
  console.log("名单核对: 名单表 " + roster.length + " 人, 导入清单 " + STUDENTS.length + " 人");
  if (missing.length) console.log("清单中有但名单表没有:", missing.join("|"));
  if (extra.length) console.log("名单表有但清单中没有:", extra.join("|"));
  if (missing.length || extra.length) { console.log("存在差异，中止（先核对姓名）。"); process.exit(1); }

  // 1) 写入学号
  for (const [name, sid] of STUDENTS) {
    const r = rosterByName[name];
    if (r.student_id !== sid) {
      check(await db.from("roster").update({ student_id: sid }).eq("id", r.id));
    }
  }
  console.log("学号写入完成: " + STUDENTS.length + " 人");

  // 2) 初始化请假码 = 学号后四位（覆盖已有码）
  const now = new Date().toISOString();
  let set = 0, keep = 0;
  for (const [name, sid] of STUDENTS) {
    const pin = sid.slice(-4);
    const salt = crypto.randomBytes(4).toString("hex");
    const existing = check(await db.from("student_pins").select("name").eq("name", name));
    if (existing.length) {
      check(await db.from("student_pins").update({
        pin_salt: salt, pin_hash: hashPass(salt, pin), pin_plain: pin, updated_at: now
      }).eq("name", name));
      keep++;
    } else {
      check(await db.from("student_pins").insert({
        name, pin_salt: salt, pin_hash: hashPass(salt, pin), pin_plain: pin,
        created_at: now, updated_at: now
      }));
      set++;
    }
  }
  console.log("请假码初始化完成: 新设 " + set + " 人, 覆盖 " + keep + " 人");
  const verify = check(await db.from("student_pins").select("name,pin_plain").order("name"));
  console.log("校验: student_pins 共 " + verify.length + " 条, 示例: " +
    verify.slice(0, 3).map(r => r.name + "=" + r.pin_plain).join(", "));
  process.exit(0);
})().catch(e => { console.error("ERR", e.message); process.exit(1); });
