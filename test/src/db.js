"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const dbPath = process.env.DB_PATH || path.join(__dirname, "..", "data", "shop.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('package', 'print', 'digital', 'rental')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price >= 0),
  deposit INTEGER CHECK (deposit IS NULL OR deposit >= 0),
  stock INTEGER CHECK (stock IS NULL OR stock >= 0),
  daily_capacity INTEGER NOT NULL DEFAULT 1 CHECK (daily_capacity >= 1),
  image TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'paid', 'processing', 'shipped', 'completed', 'cancelled')),
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  amount_due INTEGER NOT NULL,
  phone TEXT NOT NULL,
  delivery_address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT '',
  stock_released INTEGER NOT NULL DEFAULT 0,
  mpesa_checkout_id TEXT,
  mpesa_receipt TEXT,
  payment_error TEXT NOT NULL DEFAULT '',
  last_query_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);

CREATE TABLE IF NOT EXISTS payment_attempts (
  checkout_id TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  unit_price INTEGER NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  line_total INTEGER NOT NULL,
  due_now INTEGER NOT NULL,
  booking_date TEXT,
  start_hour INTEGER,
  hours INTEGER
);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_items_booking ON order_items(product_id, booking_date);

CREATE TABLE IF NOT EXISTS inquiries (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  service TEXT NOT NULL,
  event_date TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inquiries_created ON inquiries(created_at DESC);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  review TEXT NOT NULL,
  publish_consent INTEGER NOT NULL DEFAULT 0 CHECK (publish_consent IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_status_created ON reviews(status, created_at DESC);

CREATE TABLE IF NOT EXISTS page_views (
  day TEXT NOT NULL,
  page TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
  PRIMARY KEY (day, page)
);
`);

/** Run fn inside a write transaction; rolls back if it throws. */
function tx(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Starter products. Prices are examples: change them in the admin page.
function seedProducts() {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM products").get();
  if (n > 0) return;
  const insert = db.prepare(`INSERT INTO products
    (type, name, description, price, deposit, stock, daily_capacity, image, file_path, sort)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = [
    ["package", "Wedding — full day", "Photo and film coverage from preparations to the last dance. Includes an online gallery and a highlight film.", 150000, 50000, null, 1, "", "", 1],
    ["package", "Portrait & family session", "A relaxed 90-minute session at home, outdoors or in the studio, with 30 edited photos.", 15000, 5000, null, 3, "", "", 2],
    ["package", "Brand or event — half day", "Up to 4 hours of coverage for launches, corporate events and product shoots.", 40000, 15000, null, 1, "", "", 3],
    ["print", "Fine-art print — A4", "Museum-grade matte paper, printed from your gallery or our portfolio.", 2500, null, 50, 1, "", "", 10],
    ["print", "Fine-art print — A3", "Large-format print on heavyweight matte paper.", 4000, null, 30, 1, "", "", 11],
    ["print", "Lay-flat photo album", "A 30-page hardcover lay-flat album of your favourite moments.", 25000, null, 10, 1, "", "", 12],
    ["digital", "Lightroom preset pack", "Our signature warm, film-inspired editing presets. Instant download after payment.", 1500, null, null, 1, "", "presets.zip", 20],
    ["rental", "Studio hire (per hour)", "Our studio with backdrops and natural light. Book by the hour.", 2000, null, null, 1, "", "", 30],
  ];
  tx(() => rows.forEach((r) => insert.run(...r)));
}
seedProducts();

module.exports = { db, tx };
