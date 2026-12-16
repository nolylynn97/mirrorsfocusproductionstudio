"use strict";
const crypto = require("node:crypto");
const { db } = require("./db");
const { HttpError, parseCookies } = require("./http");

const COOKIE = "mf_sid";
const SESSION_DAYS = 30;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString("hex"));

function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored || DUMMY_HASH).split("$");
  if (alg !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

function cookieHeader(token, maxAgeSeconds) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = Date.now() + SESSION_DAYS * 864e5;
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), userId, expires);
  return cookieHeader(token, SESSION_DAYS * 86400);
}

function destroySession(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  return cookieHeader("", 0);
}

const sessionUserStmt = db.prepare(`
  SELECT u.id, u.email, u.name, u.phone, u.role
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ? AND s.expires_at > ?`);

function getUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  return sessionUserStmt.get(sha256(token), Date.now()) || null;
}

function requireUser(req) {
  const user = getUser(req);
  if (!user) throw new HttpError(401, "Please log in first.");
  return user;
}

function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== "admin") throw new HttpError(403, "Admins only.");
  return user;
}

function purgeExpiredSessions() {
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
}

/** Create or promote the admin account from ADMIN_EMAIL / ADMIN_PASSWORD. */
function ensureAdmin() {
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "";
  if (!email || !password) {
    console.warn("! No ADMIN_EMAIL / ADMIN_PASSWORD in .env: no admin account was set up.");
    return;
  }
  if (password.length < 10 || password === "change-this-to-a-long-password") {
    console.warn("! ADMIN_PASSWORD is too weak. Set a long, unique password in .env.");
    return;
  }
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existing.id);
  } else {
    db.prepare("INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)")
      .run(email, process.env.ADMIN_NAME || "Studio Admin", hashPassword(password), Date.now());
    console.log(`Admin account created for ${email}`);
  }
}

module.exports = {
  hashPassword, verifyPassword, createSession, destroySession,
  getUser, requireUser, requireAdmin, purgeExpiredSessions, ensureAdmin,
};
