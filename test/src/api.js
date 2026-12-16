"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { db } = require("./db");
const { HttpError, sendJson, readJson, clientIp, str } = require("./http");
const auth = require("./auth");
const shop = require("./shop");
const mpesa = require("./mpesa");

const DOWNLOADS_DIR = path.join(__dirname, "..", "private", "downloads");
const routes = [];

function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; })}$`);
  routes.push({ method, regex, keys, handler });
}

// ---------- simple rate limit for login/register ----------
const attempts = new Map();
function rateLimit(req, bucket, max = 20, windowMs = 15 * 60e3) {
  const key = `${bucket}:${clientIp(req)}`;
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now - entry.start > windowMs) {
    attempts.set(key, { start: now, count: 1 });
    return;
  }
  entry.count += 1;
  if (entry.count > max) throw new HttpError(429, "Too many attempts. Please wait 15 minutes and try again.");
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (now - v.start > 15 * 60e3) attempts.delete(k);
}, 10 * 60e3).unref();

// ---------- helpers ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INQUIRY_SERVICES = new Set(["Birthday", "Graduation", "Portraits & families", "Brand or event", "Something else"]);
const publicUser = (u) => u && { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role };

function publicProduct(p) {
  return {
    id: p.id, type: p.type, name: p.name, description: p.description, price: p.price,
    deposit: p.type === "package" && p.deposit > 0 && p.deposit < p.price ? p.deposit : null,
    stock: p.stock, image: p.image, dailyCapacity: p.daily_capacity,
  };
}

function adminProduct(p) {
  return { ...publicProduct(p), deposit: p.deposit, fileName: p.file_path, active: Boolean(p.active), sort: p.sort };
}

function intOrNull(value, { min = 0, max = 100_000_000, field }) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${field} must be a whole number between ${min} and ${max}.`);
  return n;
}

function validateProduct(body, existing) {
  const merged = { ...(existing ? adminProduct(existing) : {}), ...body };
  const type = String(merged.type || "");
  if (!["package", "print", "digital", "rental"].includes(type)) throw new HttpError(400, "Choose a product type.");
  const name = str(merged.name, 120);
  if (name.length < 2) throw new HttpError(400, "Give the product a name.");
  const price = intOrNull(merged.price, { field: "Price" });
  if (price === null) throw new HttpError(400, "Enter a price.");
  const deposit = intOrNull(merged.deposit, { field: "Deposit", max: price });
  const stock = intOrNull(merged.stock, { field: "Stock" });
  const dailyCapacity = intOrNull(merged.dailyCapacity, { field: "Bookings per day", min: 1, max: 50 }) || 1;
  const image = str(merged.image, 300);
  if (image && !/^(images\/[\w./-]+|https:\/\/[^\s"'<>]+)$/i.test(image)) {
    throw new HttpError(400, "Image must be a file in the images folder (e.g. images/print.jpg) or an https:// link.");
  }
  const fileName = str(merged.fileName, 120);
  if (fileName && !/^[\w.-]+$/.test(fileName)) throw new HttpError(400, "Download file name can only use letters, numbers, dots, dashes and underscores.");
  const sort = intOrNull(merged.sort, { field: "Sort order", min: -1000, max: 1000 }) || 0;
  return [type, name, str(merged.description, 2000), price, deposit, stock, dailyCapacity, image, fileName,
    merged.active === false || merged.active === "false" ? 0 : 1, sort];
}

// ---------- public ----------

route("GET", "/api/config", () => ({
  paymentMode: mpesa.MODE,
  deliveryFee: shop.DELIVERY_FEE,
  openHour: shop.OPEN_HOUR,
  closeHour: shop.CLOSE_HOUR,
  today: shop.todayStr(),
}));

route("GET", "/api/me", ({ req }) => ({ user: publicUser(auth.getUser(req)) }));

route("POST", "/api/analytics/view", async ({ req }) => {
  rateLimit(req, "page-view", 120);
  const body = await readJson(req, 2_000);
  const page = str(body.page, 120);
  if (!/^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/.test(page)) throw new HttpError(400, "Invalid page.");
  const day = new Date().toISOString().slice(0, 10);
  db.prepare(`INSERT INTO page_views (day, page, views) VALUES (?, ?, 1)
    ON CONFLICT(day, page) DO UPDATE SET views = views + 1`).run(day, page);
  return { ok: true };
});

route("POST", "/api/inquiries", async ({ req }) => {
  rateLimit(req, "inquiry", 5);
  const body = await readJson(req);
  if (str(body.website, 200)) throw new HttpError(400, "Unable to submit inquiry.");
  const name = str(body.name, 80);
  const email = str(body.email, 160).toLowerCase();
  const service = str(body.service, 80);
  const eventDate = str(body.date, 10);
  const message = str(body.message, 3000);
  if (name.length < 2) throw new HttpError(400, "Enter your name.");
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (!INQUIRY_SERVICES.has(service)) throw new HttpError(400, "Choose a service.");
  if (eventDate) {
    const parsedDate = new Date(`${eventDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== eventDate) {
      throw new HttpError(400, "Enter a valid date.");
    }
  }
  if (message.length < 10) throw new HttpError(400, "Tell us a little more about your plans.");
  if (body.consent !== true) throw new HttpError(400, "Please confirm how your inquiry will be used.");
  db.prepare(`INSERT INTO inquiries (name, email, service, event_date, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(name, email, service, eventDate, message, Date.now());
  return { ok: true };
});

route("POST", "/api/reviews", async ({ req }) => {
  rateLimit(req, "review", 3);
  const body = await readJson(req);
  if (str(body.website, 200)) throw new HttpError(400, "Unable to submit review.");
  const name = str(body.name, 80);
  const service = str(body.service, 80);
  const review = str(body.review, 2000);
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "Choose a rating from 1 to 5.");
  if (review.length < 10) throw new HttpError(400, "Please write a little more about your experience.");
  if (body.publishConsent !== undefined && typeof body.publishConsent !== "boolean") {
    throw new HttpError(400, "Invalid publishing permission.");
  }
  db.prepare(`INSERT INTO reviews (name, service, rating, review, publish_consent, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(name, service, rating, review, body.publishConsent === true ? 1 : 0, Date.now());
  return { ok: true };
});

route("GET", "/api/reviews", () => ({
  reviews: db.prepare(`SELECT name, service, rating, review, created_at AS createdAt
    FROM reviews WHERE status = 'approved' AND publish_consent = 1
    ORDER BY created_at DESC LIMIT 12`).all(),
}));

route("POST", "/api/register", async ({ req, res }) => {
  rateLimit(req, "register", 10);
  const body = await readJson(req);
  const name = str(body.name, 80);
  const email = str(body.email, 160).toLowerCase();
  const password = String(body.password || "");
  const phone = body.phone ? shop.normalizePhone(body.phone) : "";
  if (name.length < 2) throw new HttpError(400, "Enter your name.");
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (body.phone && !phone) throw new HttpError(400, "Enter a valid Kenyan phone number, e.g. 0712 345 678.");
  if (password.length < 8 || password.length > 200) throw new HttpError(400, "Use a password of at least 8 characters.");
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
    throw new HttpError(409, "An account with this email already exists. Try logging in.");
  }
  const r = db.prepare("INSERT INTO users (email, name, phone, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(email, name, phone, auth.hashPassword(password), Date.now());
  const user = db.prepare("SELECT id, email, name, phone, role FROM users WHERE id = ?").get(Number(r.lastInsertRowid));
  res.setHeader("Set-Cookie", auth.createSession(user.id));
  return { user: publicUser(user) };
});

route("POST", "/api/login", async ({ req, res }) => {
  rateLimit(req, "login", 20);
  const body = await readJson(req);
  const email = str(body.email, 160).toLowerCase();
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  const ok = auth.verifyPassword(String(body.password || ""), user && user.password_hash);
  if (!user || !ok) throw new HttpError(401, "Email or password is incorrect.");
  res.setHeader("Set-Cookie", auth.createSession(user.id));
  return { user: publicUser(user) };
});

route("POST", "/api/logout", ({ req, res }) => {
  res.setHeader("Set-Cookie", auth.destroySession(req));
  return { ok: true };
});

route("PUT", "/api/me", async ({ req }) => {
  const user = auth.requireUser(req);
  const body = await readJson(req);
  const name = body.name === undefined ? user.name : str(body.name, 80);
  const phone = body.phone === undefined ? user.phone : (body.phone ? shop.normalizePhone(body.phone) : "");
  if (name.length < 2) throw new HttpError(400, "Enter your name.");
  if (body.phone && !phone) throw new HttpError(400, "Enter a valid Kenyan phone number.");
  db.prepare("UPDATE users SET name = ?, phone = ? WHERE id = ?").run(name, phone, user.id);
  return { user: publicUser({ ...user, name, phone }) };
});

route("GET", "/api/products", () => ({
  products: db.prepare("SELECT * FROM products WHERE active = 1 ORDER BY sort, id").all().map(publicProduct),
}));

function bookableProduct(id) {
  const p = db.prepare("SELECT * FROM products WHERE id = ? AND active = 1").get(Number(id));
  if (!p || (p.type !== "package" && p.type !== "rental")) throw new HttpError(404, "That service can't be booked.");
  return p;
}

route("GET", "/api/availability", ({ url }) => {
  const p = bookableProduct(url.searchParams.get("product"));
  const date = url.searchParams.get("date");
  if (date) return shop.dayAvailability(p, date);
  return { days: shop.monthAvailability(p, url.searchParams.get("month") || shop.todayStr().slice(0, 7)) };
});

route("POST", "/api/cart/quote", async ({ req }) => {
  const body = await readJson(req);
  try {
    return { ok: true, quote: shop.priceCart(body.items) };
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) return { ok: false, error: err.message, itemIndex: err.extra.itemIndex ?? null };
    throw err;
  }
});

// ---------- orders (logged in) ----------

route("POST", "/api/orders", async ({ req }) => {
  const user = auth.requireUser(req);
  const body = await readJson(req);
  const orderId = shop.createOrder(user, body);
  const phone = shop.normalizePhone(body.phone);
  if (phone && phone !== user.phone) db.prepare("UPDATE users SET phone = ? WHERE id = ?").run(phone, user.id);
  try {
    return { order: await shop.startPayment(orderId, user) };
  } catch (err) {
    // The order exists; the customer can retry payment from the checkout or account page.
    return { order: shop.publicOrder(shop.getOwnedOrder(orderId, user)), paymentError: err.message };
  }
});

route("GET", "/api/orders", ({ req }) => {
  const user = auth.requireUser(req);
  const rows = db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 100").all(user.id);
  return { orders: rows.map((o) => shop.publicOrder(o)) };
});

route("GET", "/api/orders/:id", async ({ req, params }) => {
  const user = auth.requireUser(req);
  return { order: await shop.checkPayment(params.id, user) };
});

route("POST", "/api/orders/:id/pay", async ({ req, params }) => {
  const user = auth.requireUser(req);
  return { order: await shop.startPayment(params.id, user) };
});

route("GET", "/api/downloads/:itemId", ({ req, res, params }) => {
  const user = auth.requireUser(req);
  const row = db.prepare(`
    SELECT p.file_path, o.user_id, o.status FROM order_items oi
    JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
    WHERE oi.id = ? AND oi.type = 'digital'`).get(Number(params.itemId));
  if (!row || (row.user_id !== user.id && user.role !== "admin")) throw new HttpError(404, "Download not found.");
  if (!shop.PAID_STATUSES.includes(row.status)) throw new HttpError(403, "This download unlocks once payment is confirmed.");
  const fileName = path.basename(row.file_path || "");
  const filePath = path.join(DOWNLOADS_DIR, fileName);
  if (!fileName || !fs.existsSync(filePath)) throw new HttpError(404, "The file isn't available yet. Please contact the studio.");
  res.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${fileName}"`,
    "Content-Length": fs.statSync(filePath).size,
    "Cache-Control": "private, no-store",
  });
  fs.createReadStream(filePath).pipe(res);
  return undefined;
});

// ---------- M-Pesa callback (called by Safaricom) ----------

route("POST", "/api/mpesa/callback/:secret", async ({ req, params }) => {
  if (!mpesa.checkCallbackSecret(params.secret)) throw new HttpError(404, "Not found.");
  const body = await readJson(req, 50_000);
  try { shop.handleCallback(body); } catch (err) { console.error("M-Pesa callback error:", err); }
  return { ResultCode: 0, ResultDesc: "Accepted" };
});

// ---------- admin ----------

route("GET", "/api/admin/products", ({ req }) => {
  auth.requireAdmin(req);
  return { products: db.prepare("SELECT * FROM products ORDER BY sort, id").all().map(adminProduct) };
});

route("POST", "/api/admin/products", async ({ req }) => {
  auth.requireAdmin(req);
  const values = validateProduct(await readJson(req));
  const r = db.prepare(`INSERT INTO products (type, name, description, price, deposit, stock, daily_capacity, image, file_path, active, sort)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
  return { product: adminProduct(db.prepare("SELECT * FROM products WHERE id = ?").get(Number(r.lastInsertRowid))) };
});

route("PUT", "/api/admin/products/:id", async ({ req, params }) => {
  auth.requireAdmin(req);
  const existing = db.prepare("SELECT * FROM products WHERE id = ?").get(Number(params.id));
  if (!existing) throw new HttpError(404, "Product not found.");
  const values = validateProduct(await readJson(req), existing);
  db.prepare(`UPDATE products SET type = ?, name = ?, description = ?, price = ?, deposit = ?, stock = ?, daily_capacity = ?,
    image = ?, file_path = ?, active = ?, sort = ? WHERE id = ?`).run(...values, existing.id);
  return { product: adminProduct(db.prepare("SELECT * FROM products WHERE id = ?").get(existing.id)) };
});

route("GET", "/api/admin/orders", ({ req, url }) => {
  auth.requireAdmin(req);
  const status = url.searchParams.get("status");
  const rows = status
    ? db.prepare("SELECT o.*, u.name AS customer_name, u.email AS customer_email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.status = ? ORDER BY o.id DESC LIMIT 300").all(status)
    : db.prepare("SELECT o.*, u.name AS customer_name, u.email AS customer_email FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 300").all();
  return {
    orders: rows.map((o) => ({ ...shop.publicOrder(o, { admin: true }), customer: { name: o.customer_name, email: o.customer_email } })),
  };
});

route("PUT", "/api/admin/orders/:id", async ({ req, params }) => {
  auth.requireAdmin(req);
  const o = shop.adminUpdateOrder(params.id, await readJson(req));
  return { order: shop.publicOrder(o, { admin: true }) };
});

route("GET", "/api/admin/bookings", ({ req, url }) => {
  auth.requireAdmin(req);
  const from = url.searchParams.get("from") || shop.todayStr();
  const rows = db.prepare(`
    SELECT oi.booking_date AS date, oi.start_hour AS startHour, oi.hours, oi.name, oi.type,
           o.id AS orderId, o.status, o.phone, o.total, o.amount_due AS amountDue, u.name AS customer, u.email
    FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN users u ON u.id = o.user_id
    WHERE oi.booking_date >= ? AND o.status <> 'cancelled'
    ORDER BY oi.booking_date, oi.start_hour LIMIT 500`).all(from);
  return { bookings: rows.map((r) => ({ ...r, ref: shop.orderRef(r.orderId) })) };
});

route("GET", "/api/admin/feedback", ({ req }) => {
  auth.requireAdmin(req);
  return {
    inquiries: db.prepare(`SELECT id, name, email, service, event_date AS eventDate, message, created_at AS createdAt
      FROM inquiries ORDER BY created_at DESC LIMIT 200`).all(),
    reviews: db.prepare(`SELECT id, name, service, rating, review, publish_consent AS publishConsent,
      status, created_at AS createdAt FROM reviews ORDER BY created_at DESC LIMIT 200`).all()
      .map((review) => ({ ...review, publishConsent: Boolean(review.publishConsent) })),
    views: db.prepare(`SELECT day, page, views FROM page_views
      WHERE day >= date('now', '-29 days') ORDER BY day DESC, page LIMIT 500`).all(),
  };
});

route("PUT", "/api/admin/reviews/:id", async ({ req, params }) => {
  auth.requireAdmin(req);
  const body = await readJson(req, 2_000);
  const status = str(body.status, 20);
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, "Review not found.");
  if (!["pending", "approved", "rejected"].includes(status)) throw new HttpError(400, "Choose a valid review status.");
  const review = db.prepare("SELECT publish_consent FROM reviews WHERE id = ?").get(id);
  if (!review) throw new HttpError(404, "Review not found.");
  if (status === "approved" && !review.publish_consent) {
    throw new HttpError(400, "This client did not give permission to publish the review.");
  }
  db.prepare("UPDATE reviews SET status = ? WHERE id = ?").run(status, id);
  return { ok: true };
});

route("DELETE", "/api/admin/reviews/:id", ({ req, params }) => {
  auth.requireAdmin(req);
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, "Review not found.");
  const result = db.prepare("DELETE FROM reviews WHERE id = ?").run(id);
  if (!result.changes) throw new HttpError(404, "Review not found.");
  return { ok: true };
});

route("DELETE", "/api/admin/inquiries/:id", ({ req, params }) => {
  auth.requireAdmin(req);
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, "Inquiry not found.");
  const result = db.prepare("DELETE FROM inquiries WHERE id = ?").run(id);
  if (!result.changes) throw new HttpError(404, "Inquiry not found.");
  return { ok: true };
});

// ---------- dispatcher ----------

async function handleApi(req, res, url) {
  try {
    const route = routes.find((r) => r.method === req.method && r.regex.test(url.pathname));
    if (!route) {
      const pathExists = routes.some((r) => r.regex.test(url.pathname));
      throw new HttpError(pathExists ? 405 : 404, pathExists ? "Method not allowed." : "Not found.");
    }
    // Block cross-site form posts: browsers send Origin on cross-site POST/PUT.
    if (req.method !== "GET" && !url.pathname.startsWith("/api/mpesa/callback/")) {
      const origin = req.headers.origin;
      if (origin) {
        let host = "";
        try { host = new URL(origin).host; } catch { /* invalid origin */ }
        if (host !== req.headers.host) throw new HttpError(403, "Cross-site request blocked.");
      }
    }
    const match = url.pathname.match(route.regex);
    const params = {};
    route.keys.forEach((k, i) => { params[k] = decodeURIComponent(match[i + 1]); });
    const result = await route.handler({ req, res, url, params });
    if (result !== undefined && !res.headersSent) sendJson(res, 200, result);
  } catch (err) {
    if (res.headersSent) { res.destroy(); return; }
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message, ...err.extra });
    } else {
      console.error(err);
      sendJson(res, 500, { error: "Something went wrong on our side. Please try again." });
    }
  }
}

module.exports = { handleApi };
