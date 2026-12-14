"use strict";
const pkg = require("@cloudbase/js-sdk");
const cloudbase = pkg.default || pkg;
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

const ENV = process.env.CLOUDBASE_ENV || "YOUR_ENV_ID";
const app = cloudbase.init({ env: ENV });
const db = app.rdb();
// 上传图片到 PG 存储需要显式服务端凭据（事件函数的 storage API 不自动注入）
const storageApp = process.env.CLOUDBASE_APIKEY
  ? cloudbase.init({ env: ENV, accessKey: process.env.CLOUDBASE_APIKEY })
  : app;

// 注册字体（完整黑体，覆盖任意自由填写的汉字）
const FONT_PATH = require("path").join(__dirname, "font.ttf");
GlobalFonts.registerFromPath(FONT_PATH, "Hei");
const FONT = '"Hei"';

function check(res) {
  if (res && res.error) throw new Error(res.error.message || String(res.error));
  return res.data;
}
function httpRequest(url, options, body) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, options || {}, res => {
      const chunks = [];
      res.on("data", c => chunks.push(Buffer.from(c)));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
function postJson(url, obj) {
  const payload = JSON.stringify(obj);
  return httpRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
  }, payload).then(r => {
    let p = {};
    try { p = JSON.parse(r.body); } catch (e) { p = { raw: r.body }; }
    return { status: r.status, errcode: p.errcode, errmsg: p.errmsg, code: p.code, raw: p };
  });
}

// ---------- 渠道 1：企业微信群机器人 ----------
async function pushWecom(webhook, summary) {
  const md = await postJson(webhook, { msgtype: "markdown", markdown: { content: summary.md } });
  // 企业微信 image 消息：base64 + md5（原始二进制），≤2MB
  const image = await postJson(webhook, {
    msgtype: "image",
    image: { base64: summary.png.toString("base64"), md5: crypto.createHash("md5").update(summary.png).digest("hex") }
  });
  return { ok: md.errcode === 0 && image.errcode === 0, markdown: md, image };
}

// ---------- 渠道 2：钉钉群自定义机器人 ----------
async function pushDingtalk(webhook, secret, summary) {
  let url = webhook;
  if (secret) {
    // 加签：timestamp + "\n" + secret，HmacSHA256 → base64 → urlencode
    const timestamp = Date.now();
    const sign = crypto.createHmac("sha256", secret)
      .update(timestamp + "\n" + secret).digest("base64");
    url += (url.indexOf("?") >= 0 ? "&" : "?") + "timestamp=" + timestamp + "&sign=" + encodeURIComponent(sign);
  }
  // 钉钉 Markdown 支持图片外链；用已上传的公网 PNG 直链
  const md = await postJson(url, {
    msgtype: "markdown",
    markdown: { title: summary.title, text: summary.md + "\n\n![](" + summary.imgUrl + ")" }
  });
  return { ok: md.errcode === 0, markdown: md };
}

// ---------- 渠道 3：QQ 群机器人（Webhook 接入，主动消息） ----------
const QQ_API = "https://api.sgroup.qq.com";
let qqTokenCache = { token: "", expire: 0 };
async function getQQToken(appid, appsecret) {
  if (qqTokenCache.token && Date.now() < qqTokenCache.expire - 60000) return qqTokenCache.token;
  const payload = JSON.stringify({ appId: appid, clientSecret: appsecret });
  const r = await httpRequest("https://bots.qq.com/app/getAppAccessToken", {
    method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
  }, payload);
  let p = {};
  try { p = JSON.parse(r.body); } catch (e) { p = { raw: r.body }; }
  if (!p.access_token) throw new Error("QQ token 获取失败: " + r.body);
  qqTokenCache = { token: p.access_token, expire: Date.now() + (parseInt(p.expires_in, 10) || 7200) * 1000 };
  return p.access_token;
}
async function qqApi(token, path, options, body) {
  const opt = Object.assign({}, options || {}, {
    headers: Object.assign({ "Authorization": "QQBot " + token }, (options && options.headers) || {})
  });
  return httpRequest(QQ_API + path, opt, body);
}
async function pushQQ(appid, appsecret, groupOpenid, summary) {
  const token = await getQQToken(appid, appsecret);
  // 1) 富媒体图片：整文件上传拿 file_info
  const boundary = "----wb" + Date.now();
  const head = Buffer.from(
    "--" + boundary + "\r\n" +
    "Content-Disposition: form-data; name=\"file_type\"\r\n\r\n1\r\n" +
    "--" + boundary + "\r\n" +
    "Content-Disposition: form-data; name=\"srv_send_msg\"\r\n\r\nfalse\r\n" +
    "--" + boundary + "\r\n" +
    "Content-Disposition: form-data; name=\"file\"; filename=\"leave.png\"\r\n" +
    "Content-Type: image/png\r\n\r\n"
  );
  const tail = Buffer.from("\r\n--" + boundary + "--\r\n");
  const multipart = Buffer.concat([head, summary.png, tail]);
  const up = await qqApi(token, "/v2/groups/" + encodeURIComponent(groupOpenid) + "/files", {
    method: "POST",
    headers: { "Content-Type": "multipart/form-data; boundary=" + boundary, "Content-Length": multipart.length }
  }, multipart);
  let upJson = {};
  try { upJson = JSON.parse(up.body); } catch (e) { upJson = { raw: up.body }; }
  if (!upJson.file_info) throw new Error("QQ 图片上传失败: " + up.body);
  // 2) 文字摘要（Markdown，msg_type=2）
  const md = await qqApi(token, "/v2/groups/" + encodeURIComponent(groupOpenid) + "/messages", {
    method: "POST", headers: { "Content-Type": "application/json" }
  }, JSON.stringify({ msg_type: 2, markdown: { content: summary.md } }));
  // 3) 图片消息（msg_type=7）
  const img = await qqApi(token, "/v2/groups/" + encodeURIComponent(groupOpenid) + "/messages", {
    method: "POST", headers: { "Content-Type": "application/json" }
  }, JSON.stringify({ msg_type: 7, media: { file_info: upJson.file_info } }));
  let mdJ = {}, imgJ = {};
  try { mdJ = JSON.parse(md.body); } catch (e) { mdJ = { raw: md.body }; }
  try { imgJ = JSON.parse(img.body); } catch (e) { imgJ = { raw: img.body }; }
  return {
    ok: !mdJ.err_code && !imgJ.err_code,
    markdown: { err_code: mdJ.err_code, message: mdJ.message },
    image: { err_code: imgJ.err_code, message: imgJ.message, upload: up.status },
  };
}
function shParts(d) {
  d = d || new Date();
  const p = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(d).forEach(x => { p[x.type] = x.value; });
  return { y: +p.year, m: +p.month, d: +p.day, hh: (+p.hour) % 24, mm: +p.minute };
}
const pad = n => (n < 10 ? "0" : "") + n;
const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
function weekday(ymd) {
  const a = ymd.split("-").map(Number);
  return WEEK[new Date(Date.UTC(a[0], a[1] - 1, a[2])).getUTCDay()];
}
function mdText(ymd) { const a = ymd.split("-").map(Number); return a[1] + "月" + a[2] + "日"; }
function slotText(s) { return String(s == null ? "" : s).replace(/^全程\s*/, ""); }

function wrapText(ctx, text, maxW) {
  const lines = []; let line = "";
  String(text == null ? "" : text).split("").forEach(ch => {
    if (ch === "\n") { lines.push(line); line = ""; return; }
    const t = line + ch;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = ch; }
    else line = t;
  });
  lines.push(line);
  return lines.length ? lines : [""];
}
function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawReport(className, date, rows) {
  const W = 750, PAD = 56;
  const c = createCanvas(W, 800);
  const ctx = c.getContext("2d");
  const F = {
    brand: "500 24px " + FONT, title: "600 66px " + FONT,
    meta: "400 25px " + FONT, head: "500 22px " + FONT,
    cell: "400 26px " + FONT, cellB: "600 26px " + FONT
  };
  const COL = { no: PAD, name: PAD + 58, slot: PAD + 212, reason: PAD + 436 };
  const REASON_W = W - PAD - COL.reason;
  ctx.font = F.cell;
  const laid = rows.map(r => ({
    r, reasonLines: wrapText(ctx, r.reason || "—", REASON_W),
    slotLines: [slotText(r.slot)]
  }));
  const rowH = it => 68 + (Math.max(it.reasonLines.length, it.slotLines.length) - 1) * 36;
  const TOP = 288, HEAD_H = 62;
  let bodyH = 0;
  laid.forEach(it => (bodyH += rowH(it)));
  if (!rows.length) bodyH = 180;
  c.height = TOP + HEAD_H + bodyH + 72;
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#86868b"; ctx.font = F.brand; ctx.fillText(className, PAD, 92);
  ctx.fillStyle = "#1d1d1f"; ctx.font = F.title; ctx.fillText(mdText(date), PAD, 182);
  ctx.fillStyle = "#86868b"; ctx.font = F.meta;
  ctx.fillText(weekday(date) + " · 晚自习请假名单 · 共 " + rows.length + " 人", PAD, 232);
  let y = TOP;
  ctx.fillStyle = "#f5f5f7"; rr(ctx, PAD - 20, y, W - 2 * (PAD - 20), HEAD_H, 14); ctx.fill();
  ctx.fillStyle = "#86868b"; ctx.font = F.head;
  ctx.fillText("序号", COL.no, y + 40); ctx.fillText("姓名", COL.name, y + 40);
  ctx.fillText("时段", COL.slot, y + 40); ctx.fillText("原因", COL.reason, y + 40);
  y += HEAD_H;
  if (!rows.length) {
    ctx.fillStyle = "#86868b"; ctx.font = F.cell; ctx.fillText("当日暂无请假记录", PAD, y + 70); y += 140;
  }
  laid.forEach((it, i) => {
    const h = rowH(it), cy = y + 44;
    ctx.fillStyle = "#86868b"; ctx.font = F.cell; ctx.fillText(String(i + 1), COL.no, cy);
    ctx.fillStyle = "#1d1d1f"; ctx.font = F.cellB; ctx.fillText(it.r.name, COL.name, cy);
    ctx.fillStyle = "#86868b"; ctx.font = F.cell;
    it.slotLines.forEach((ln, k) => ctx.fillText(ln, COL.slot, cy + k * 36));
    ctx.fillStyle = "#1d1d1f"; ctx.font = F.cell;
    it.reasonLines.forEach((ln, k) => ctx.fillText(ln, COL.reason, cy + k * 36));
    y += h;
    ctx.strokeStyle = "#f5f5f7"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(PAD - 20, y); ctx.lineTo(W - PAD + 20, y); ctx.stroke();
  });
  return c.toBuffer("image/png");
}

// 未请假名单出图：两列网格，适合 40+ 人；rows 为姓名数组
function drawPresentList(className, date, names, total) {
  const W = 750, PAD = 56;
  const COLS = 2, COL_W = (W - 2 * PAD) / COLS, CELL_H = 60;
  const c = createCanvas(W, 800);
  const ctx = c.getContext("2d");
  const F = {
    brand: "500 24px " + FONT, title: "600 66px " + FONT,
    meta: "400 25px " + FONT, cell: "400 26px " + FONT, cellB: "600 26px " + FONT
  };
  const cellRows = Math.ceil(names.length / COLS);
  const bodyH = names.length ? cellRows * CELL_H : 180;
  c.height = 288 + bodyH + 72;
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#86868b"; ctx.font = F.brand; ctx.fillText(className, PAD, 92);
  ctx.fillStyle = "#1d1d1f"; ctx.font = F.title; ctx.fillText(mdText(date), PAD, 182);
  ctx.fillStyle = "#86868b"; ctx.font = F.meta;
  ctx.fillText(weekday(date) + " · 未请假名单 · " + names.length + " / " + total + " 人", PAD, 232);
  const TOP = 288;
  if (!names.length) {
    ctx.fillStyle = "#86868b"; ctx.font = F.cell;
    ctx.fillText("全班均已请假", PAD, TOP + 60);
  }
  names.forEach((nm, i) => {
    const col = i % COLS, row = Math.floor(i / COLS);
    const x = PAD + col * COL_W, y = TOP + row * CELL_H + 40;
    ctx.fillStyle = "#86868b"; ctx.font = F.cell;
    ctx.fillText(String(i + 1), x, y);
    ctx.fillStyle = "#1d1d1f"; ctx.font = F.cellB;
    ctx.fillText(nm, x + 52, y);
  });
  return c.toBuffer("image/png");
}

exports.main = async (event) => {
  try {
    // 决定是否发送：定时触发自动发；手动 invoke 带 force 也发
    const force = !!(event && event.force);
    const cfgRow = check(await db.from("app_config").select("*").eq("key", "main"))[0];
    if (!cfgRow) return { ok: false, error: "配置未初始化" };
    const className = cfgRow.class_name || "班级";
    const channels = cfgRow.channels || { wecom: true, dingtalk: false, qq: false };

    // 应报日：以服务器上海时间为准（17:32 触发时为当天截止名单）
    const p = shParts();
    const today = p.y + "-" + pad(p.m) + "-" + pad(p.d);

    const rows = check(await db.from("leaves").select("*").eq("leave_date", today).order("created_at"));
    const list = rows.map(r => ({
      name: r.name, slot: slotText(r.slot), reason: r.reason || "", isLong: false
    }));

    // 长期请假：当天处于区间内的人，纳入请假名单并标注"长期"；当天已有普通请假记录者不重复添加。
    const longRows = check(await db.from("long_leaves").select("*")) || [];
    const longToday = longRows.filter(l => today >= String(l.start_date).slice(0, 10) && today <= String(l.end_date).slice(0, 10));
    const existingNames = {};
    list.forEach(r => (existingNames[r.name] = true));
    longToday.forEach(l => {
      if (existingNames[l.name]) {
        // 当天既有普通记录又处于长期区间：在姓名上标注"长期"
        const hit = list.find(r => r.name === l.name);
        if (hit) hit.isLong = true;
      } else {
        list.push({ name: l.name, slot: "长期", reason: l.reason || "", isLong: true });
      }
    });

    // 未请假名单 = 全班 roster 减去当日请假人、减去长期请假人
    const rosterRows = check(await db.from("roster").select("name").order("sort_order"));
    const leaveNames = {};
    list.forEach(r => (leaveNames[r.name] = true));
    const presentNames = (rosterRows || []).map(r => r.name).filter(n => n && !leaveNames[n]);

    // 出图
    const png = drawReport(className, today, list);

    // 上传到 PG 存储的 public bucket，拿永久公网直链（钉钉/QQ 用外链，企微用二进制）
    // 文件名带内容哈希：名单一旦变化，图片 URL 就变化，绕过 CDN/钉钉客户端对固定 URL 的缓存，
    // 避免出现「文字是本次实时数据、图片却是上一次旧图」的错位。
    const leaveHash = crypto.createHash("md5").update(png).digest("hex").slice(0, 8);
    const objectKey = "leave-" + today + "-" + leaveHash + ".png";
    const blob = new Blob([png], { type: "image/png" });
    const up = await storageApp.storage.from("reports").upload(objectKey, blob, { contentType: "image/png", upsert: true });
    if (up && up.error) throw new Error(up.error.message || String(up.error));
    const pub = storageApp.storage.from("reports").getPublicUrl(objectKey);
    const imgUrl = pub && pub.data && pub.data.publicUrl;
    if (!imgUrl) return { ok: false, error: "获取图片直链失败", upload: up && up.data };

    // 未请假名单图上传（同样带内容哈希，避免固定 URL 缓存）
    const presentPng = drawPresentList(className, today, presentNames, (rosterRows || []).length);
    const presentHash = crypto.createHash("md5").update(presentPng).digest("hex").slice(0, 8);
    const presentKey = "present-" + today + "-" + presentHash + ".png";
    const presentBlob = new Blob([presentPng], { type: "image/png" });
    const up2 = await storageApp.storage.from("reports").upload(presentKey, presentBlob, { contentType: "image/png", upsert: true });
    if (up2 && up2.error) throw new Error(up2.error.message || String(up2.error));
    const pub2 = storageApp.storage.from("reports").getPublicUrl(presentKey);
    const presentImgUrl = pub2 && pub2.data && pub2.data.publicUrl;

    // 组装文字摘要
    const slotSummary = {};
    list.forEach(r => (slotSummary[r.slot] = (slotSummary[r.slot] || 0) + 1));
    const slotLine = Object.keys(slotSummary).map(k => k + " " + slotSummary[k] + " 人").join("；");
    const nameLine = list.map(r => r.name + "（" + r.slot + "）" + (r.reason ? " " + r.reason : "")).join("、");
    const md =
      "### " + className + " " + mdText(today) + " 晚自习请假名单\n" +
      "> 共 **" + list.length + "** 人" + (slotLine ? " · " + slotLine : "") + "\n\n" +
      (nameLine || "当日无请假记录") + "\n\n" +
      "[查看 / 保存大图](" + imgUrl + ")";
    const summary = {
      png, imgUrl, md, title: className + " " + mdText(today) + " 请假名单"
    };

    // 未请假名单摘要
    const presentMd =
      "### " + className + " " + mdText(today) + " 未请假名单\n" +
      "> 全班 **" + ((rosterRows || []).length) + "** 人 · 请假 **" + list.length + "** 人 · 未请假 **" + presentNames.length + "** 人\n\n" +
      (presentNames.length ? presentNames.join("、") : "全班均已请假") +
      (presentImgUrl ? "\n\n[查看 / 保存大图](" + presentImgUrl + ")" : "");
    const presentSummary = {
      png: presentPng, imgUrl: presentImgUrl || "", md: presentMd,
      title: className + " " + mdText(today) + " 未请假名单"
    };

    // 逐渠道推送：单渠道失败不影响其他渠道
    const results = {};
    const jobs = [];
    if (channels.wecom) {
      const hook = String(cfgRow.wecom_webhook || process.env.WECOM_WEBHOOK || "").trim();
      if (hook) {
        jobs.push(["wecom", pushWecom(hook, summary).catch(e => ({ ok: false, error: String(e && e.message || e) }))]);
      } else results.wecom = { ok: false, skipped: true, reason: "未配置企业微信 Webhook" };
    } else results.wecom = { ok: false, skipped: true, reason: "渠道已关闭" };

    if (channels.dingtalk) {
      const hook = String(cfgRow.dingtalk_webhook || "").trim();
      const dingSecret = String(cfgRow.dingtalk_secret || "");
      if (hook) {
        // 钉钉推送两条：① 请假名单 ② 未请假名单；单条失败不影响另一条
        jobs.push(["dingtalk", (async () => {
          const leave = await pushDingtalk(hook, dingSecret, summary);
          let present = { ok: false, skipped: true, reason: "未请假名单图链不可用" };
          if (presentImgUrl) {
            present = await pushDingtalk(hook, dingSecret, presentSummary)
              .catch(e => ({ ok: false, error: String(e && e.message || e) }));
          }
          return { ok: leave.ok && present.ok, leave, present, presentCount: presentNames.length };
        })().catch(e => ({ ok: false, error: String(e && e.message || e) }))]);
      } else results.dingtalk = { ok: false, skipped: true, reason: "未配置钉钉 Webhook" };
    } else results.dingtalk = { ok: false, skipped: true, reason: "渠道已关闭" };

    if (channels.qq) {
      const appid = String(cfgRow.qq_appid || "").trim();
      const appsecret = String(cfgRow.qq_appsecret || "").trim();
      const groupOpenid = String(cfgRow.qq_group_openid || "").trim();
      if (appid && appsecret && groupOpenid) {
        jobs.push(["qq", pushQQ(appid, appsecret, groupOpenid, summary).catch(e => ({ ok: false, error: String(e && e.message || e) }))]);
      } else results.qq = { ok: false, skipped: true, reason: "QQ 配置不完整（需 AppID/AppSecret/群 OpenID）" };
    } else results.qq = { ok: false, skipped: true, reason: "渠道已关闭" };

    // 并发执行已配置的渠道
    const settled = await Promise.all(jobs.map(j => j[1]));
    jobs.forEach((j, i) => { results[j[0]] = settled[i]; });

    const anyOk = Object.keys(results).some(k => results[k] && results[k].ok);
    return {
      ok: anyOk, sent: jobs.length > 0, date: today, count: list.length, imgUrl, channels, results,
      present: { count: presentNames.length, total: (rosterRows || []).length, imgUrl: presentImgUrl || "" }
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
};
