"use strict";
// QQ 机器人 Webhook 回调：
//  1) 处理 op:13 验权挑战（AppSecret 派生 Ed25519 私钥，签 event_ts+plain_token）
//  2) 校验事件推送签名（X-Signature-Ed25519）
//  3) 捕获 GROUP_ADD_ROBOT / GROUP_AT_MESSAGE_CREATE 事件里的 group_openid 写入数据库
const http = require("http");
const crypto = require("crypto");
const pkg = require("@cloudbase/js-sdk");
const cloudbase = pkg.default || pkg;

const ENV = process.env.CLOUDBASE_ENV || "YOUR_ENV_ID";
const app = cloudbase.init({ env: ENV });
const db = app.rdb();

function check(res) {
  if (res && res.error) throw new Error(res.error.message || String(res.error));
  return res.data;
}
function sendJson(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

// AppSecret → 32字节 seed（repeat 到够长再截断）→ Ed25519 密钥对
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
function seedBytes(secret) {
  let s = String(secret);
  while (Buffer.byteLength(s) < 32) s = s + s;
  return Buffer.from(s, "utf8").slice(0, 32);
}
function keyPair(secret) {
  const seed = seedBytes(secret);
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const pub = crypto.createPublicKey(priv);
  return { priv, pub };
}

// 事件推送验签：msg = timestamp + rawBody，sig = hex 解码的 X-Signature-Ed25519
function verifyEventSig(secret, timestamp, signatureHex, rawBody) {
  try {
    if (!secret) return true; // 未配置密钥时跳过（引导阶段）
    if (!timestamp || !signatureHex) return false;
    const { pub } = keyPair(secret);
    const sig = Buffer.from(signatureHex, "hex");
    if (sig.length !== 64) return false;
    const msg = Buffer.concat([Buffer.from(String(timestamp)), Buffer.from(rawBody, "utf8")]);
    return crypto.verify(null, msg, pub, sig);
  } catch (e) {
    return false;
  }
}

// 验权挑战：msg = event_ts + plain_token，返回 hex 签名
function handleValidation(secret, plainToken, eventTs) {
  const { priv } = keyPair(secret);
  const msg = Buffer.concat([Buffer.from(String(eventTs)), Buffer.from(String(plainToken))]);
  return crypto.sign(null, msg, priv).toString("hex");
}

async function getAppSecret() {
  try {
    const row = check(await db.from("app_config").select("*").eq("key", "main"))[0];
    return row ? String(row.qq_appsecret || "") : "";
  } catch (e) {
    return "";
  }
}
async function saveGroupOpenid(groupOpenid) {
  if (!groupOpenid) return false;
  check(await db.from("app_config").update({ qq_group_openid: String(groupOpenid).slice(0, 100) }).eq("key", "main"));
  return true;
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", c => chunks.push(Buffer.from(c)));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.method === "GET") return sendJson(res, 200, { ok: true, service: "qqCallback" });
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method Not Allowed" });

    let body = {};
    try { body = JSON.parse(raw); } catch (e) { return sendJson(res, 400, { error: "invalid json" }); }

    const appsecret = await getAppSecret();

    // 验权挑战：op=13，d 里含 plain_token + event_ts
    if (body.op === 13 || (body.d && body.d.plain_token && body.d.event_ts)) {
      const d = body.d || {};
      try {
        const signature = handleValidation(appsecret, d.plain_token, d.event_ts);
        return sendJson(res, 200, { plain_token: d.plain_token, signature });
      } catch (e) {
        return sendJson(res, 500, { error: String(e && e.message || e) });
      }
    }

    // 旧版 challenge 兼容（某些回调格式）
    if (body.challenge) return sendJson(res, 200, { challenge: body.challenge });

    // 事件推送：先验签
    const sig = req.headers["x-signature-ed25519"] || "";
    const ts = req.headers["x-signature-timestamp"] || "";
    if (!verifyEventSig(appsecret, ts, sig, raw)) {
      return sendJson(res, 401, { error: "invalid signature" });
    }

    try {
      const eventType = (body.t || body.type || "").toUpperCase();
      const d = body.d || {};
      let captured = null;
      if (eventType === "GROUP_ADD_ROBOT" && d.group_openid) {
        captured = d.group_openid;
      } else if ((eventType === "GROUP_AT_MESSAGE_CREATE" || eventType === "GROUP_MESSAGE_CREATE") && d.group_openid) {
        captured = d.group_openid;
      }
      if (captured) await saveGroupOpenid(captured);

      return sendJson(res, 200, {
        ok: true, event: eventType || null,
        groupOpenid: captured ? String(captured).slice(0, 6) + "..." : null,
        saved: !!captured
      });
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: String(err && err.message || err) });
    }
  });
});

server.listen(9000);
