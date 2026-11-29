const http = require("http");
const { URL } = require("url");

// The HTTP gateway fills Access-Control-Allow-Origin from the environment's
// security-domain allowlist. Do not set it here or browsers see two values.
const CORS_HEADERS = {};

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    ...CORS_HEADERS,
  });
  res.end(JSON.stringify(data));
}

function sendOptions(res) {
  res.writeHead(204, CORS_HEADERS);
  res.end();
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    sendOptions(res);
    return;
  }

  const url = new URL(req.url || "/", "http://127.0.0.1");

  if (url.pathname === "/" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      message: "hello from CloudBase",
      service: "hello",
    });
    return;
  }

  if (url.pathname === "/health" && req.method === "GET") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === "/" || url.pathname === "/health") {
    sendJson(res, 405, { error: "Method Not Allowed" });
    return;
  }

  sendJson(res, 404, { error: "Not Found" });
});

server.listen(9000);
