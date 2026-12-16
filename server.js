"use strict";
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

try { process.loadEnvFile(path.join(__dirname, ".env")); } catch { /* no .env file: use defaults */ }

const { handleApi } = require("./src/api");
const auth = require("./src/auth");
const shop = require("./src/shop");
const mpesa = require("./src/mpesa");

const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT) || 3000;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function notFound(res) {
  const page = path.join(PUBLIC_DIR, "404.html");
  res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
  if (fs.existsSync(page)) fs.createReadStream(page).pipe(res);
  else res.end("<h1>Page not found</h1><p><a href=\"/\">Go to the homepage</a></p>");
}

function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return;
  }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return notFound(res); }
  if (rel.endsWith("/")) rel += "index.html";
  if (!path.extname(rel)) rel += ".html";
  if (rel.split("/").some((part) => part.startsWith("."))) return notFound(res);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return notFound(res);

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return notFound(res);
    const ext = path.extname(file).toLowerCase();
    const headers = {
      "Content-Type": TYPES[ext] || "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": ext === ".html" || ext === ".js" || ext === ".css" ? "no-cache" : "public, max-age=86400",
    };

    // Range requests: needed for video on iPhone/Safari, and for skipping ahead in any browser.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (range && (range[1] || range[2])) {
      let start, end;
      if (range[1]) {
        start = Number(range[1]);
        end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      } else {
        start = Math.max(stat.size - Number(range[2]), 0); // "bytes=-N": the last N bytes
        end = stat.size - 1;
      }
      if (start > end || start >= stat.size) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }

    res.writeHead(200, { ...headers, "Content-Length": stat.size });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  securityHeaders(res);
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) return void handleApi(req, res, url);
  serveStatic(req, res, url.pathname);
});

auth.ensureAdmin();
shop.expireStaleOrders();
auth.purgeExpiredSessions();
setInterval(() => {
  try {
    shop.expireStaleOrders();
    auth.purgeExpiredSessions();
  } catch (err) {
    console.error("Cleanup failed:", err);
  }
}, 60e3).unref();

server.listen(PORT, () => {
  console.log(`Mirrors Focus Studio running at http://localhost:${PORT}`);
  console.log(`M-Pesa mode: ${mpesa.MODE}${mpesa.MODE === "mock" ? " (test payments, no real money)" : ""}`);
});
