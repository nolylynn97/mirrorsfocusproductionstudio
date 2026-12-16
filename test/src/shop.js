"use strict";
const { db, tx } = require("./db");
const { HttpError, str } = require("./http");
const mpesa = require("./mpesa");

const OPEN_HOUR = intEnv("STUDIO_OPEN_HOUR", 8);
const CLOSE_HOUR = intEnv("STUDIO_CLOSE_HOUR", 20);
const DELIVERY_FEE = intEnv("DELIVERY_FEE", 500);
const PENDING_MINUTES = 30;
const MAX_DAYS_AHEAD = 730;
const PAID_STATUSES = ["paid", "processing", "shipped", "completed"];

function intEnv(name, fallback) {
  const n = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(n) ? n : fallback;
}

// ---------- dates (Nairobi time, UTC+3) ----------
const nairobiNow = () => new Date(Date.now() + 3 * 3600e3);
const todayStr = () => nairobiNow().toISOString().slice(0, 10);
const currentHour = () => nairobiNow().getUTCHours();
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function isValidDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const fmtHour = (h) => `${String(h).padStart(2, "0")}:00`;
const orderRef = (id) => `MF${String(id).padStart(5, "0")}`;

/** 0712345678 / +254712345678 / 712345678 -> 254712345678, or "" if invalid. */
function normalizePhone(input) {
  let d = String(input || "").replace(/\D/g, "");
  if (d.startsWith("0") && d.length === 10) d = `254${d.slice(1)}`;
  else if (d.length === 9 && /^[71]/.test(d)) d = `254${d}`;
  return /^254[71]\d{8}$/.test(d) ? d : "";
}

// ---------- statements ----------
const q = {
  product: db.prepare("SELECT * FROM products WHERE id = ?"),
  packageCount: db.prepare(`
    SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.product_id = ? AND oi.booking_date = ? AND o.status <> 'cancelled'`),
  rentalSlots: db.prepare(`
    SELECT oi.start_hour AS start, oi.hours FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.product_id = ? AND oi.booking_date = ? AND o.status <> 'cancelled'`),
  monthBookings: db.prepare(`
    SELECT oi.booking_date AS date, COUNT(*) AS n, COALESCE(SUM(oi.hours), 0) AS hours
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.product_id = ? AND oi.booking_date LIKE ? AND o.status <> 'cancelled'
    GROUP BY oi.booking_date`),
  order: db.prepare("SELECT * FROM orders WHERE id = ?"),
  items: db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id"),
  insertOrder: db.prepare(`INSERT INTO orders
    (user_id, subtotal, delivery_fee, total, amount_due, phone, delivery_address, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  insertItem: db.prepare(`INSERT INTO order_items
    (order_id, product_id, type, name, unit_price, qty, line_total, due_now, booking_date, start_hour, hours)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  takeStock: db.prepare("UPDATE products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL"),
  giveStock: db.prepare("UPDATE products SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL"),
};

function bookedHours(productId, date) {
  const hours = new Set();
  for (const r of q.rentalSlots.all(productId, date)) {
    for (let h = r.start; h < r.start + r.hours; h++) hours.add(h);
  }
  return hours;
}

// ---------- availability ----------

function monthAvailability(product, month) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, "Month must look like 2026-12.");
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const booked = new Map(q.monthBookings.all(product.id, `${month}-%`).map((r) => [r.date, r]));
  const today = todayStr();
  const firstDay = product.type === "package" ? addDays(today, 1) : today;
  const lastDay = addDays(today, MAX_DAYS_AHEAD);
  const openHours = CLOSE_HOUR - OPEN_HOUR;
  const result = {};
  for (let d = 1; d <= days; d++) {
    const date = `${month}-${String(d).padStart(2, "0")}`;
    const b = booked.get(date);
    let state = "available";
    if (date < firstDay || date > lastDay) state = "unavailable";
    else if (product.type === "package" && b && b.n >= product.daily_capacity) state = "full";
    else if (product.type === "rental") {
      const used = b ? b.hours : 0;
      const pastHours = date === today ? Math.max(0, currentHour() + 1 - OPEN_HOUR) : 0;
      if (used + pastHours >= openHours) state = "full";
    }
    result[date] = state;
  }
  return result;
}

function dayAvailability(product, date) {
  if (!isValidDate(date)) throw new HttpError(400, "Invalid date.");
  const taken = bookedHours(product.id, date);
  const today = todayStr();
  const free = [];
  for (let h = OPEN_HOUR; h < CLOSE_HOUR; h++) {
    if (taken.has(h)) continue;
    if (date < today || (date === today && h <= currentHour())) continue;
    free.push(h);
  }
  return { open: OPEN_HOUR, close: CLOSE_HOUR, free };
}

// ---------- pricing ----------

/** Validate cart items against the database and price them. Throws HttpError on problems. */
function priceCart(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) throw new HttpError(400, "Your cart is empty.");
  if (rawItems.length > 25) throw new HttpError(400, "Too many items in one order.");

  const today = todayStr();
  const maxDate = addDays(today, MAX_DAYS_AHEAD);
  const stockUsed = new Map();
  const packageUsed = new Map();
  const rentalUsed = new Map();
  const digitalSeen = new Set();
  const lines = [];
  let needsDelivery = false;

  rawItems.forEach((raw, index) => {
    const fail = (msg) => { throw new HttpError(400, msg, { itemIndex: index }); };
    const id = Number(raw && raw.productId);
    const p = Number.isInteger(id) ? q.product.get(id) : null;
    if (!p || !p.active) fail("One of the items in your cart is no longer available. Please remove it.");

    const line = {
      productId: p.id, type: p.type, name: p.name, unitPrice: p.price, qty: 1,
      lineTotal: 0, dueNow: 0, bookingDate: null, startHour: null, hours: null,
    };

    if (p.type === "package") {
      const date = raw.date;
      if (!isValidDate(date)) fail(`Choose a date for ${p.name}.`);
      if (date <= today) fail(`${p.name}: please choose a date from tomorrow onwards.`);
      if (date > maxDate) fail(`${p.name}: bookings open up to two years ahead.`);
      const key = `${p.id}|${date}`;
      const inCart = (packageUsed.get(key) || 0) + 1;
      packageUsed.set(key, inCart);
      if (q.packageCount.get(p.id, date).n + inCart > p.daily_capacity) {
        fail(`${p.name} is fully booked on ${date}. Please choose another date.`);
      }
      line.bookingDate = date;
      line.lineTotal = p.price;
      line.dueNow = p.deposit !== null && p.deposit > 0 && p.deposit < p.price ? p.deposit : p.price;
    } else if (p.type === "rental") {
      const date = raw.date;
      const start = Number(raw.startHour);
      const hours = Number(raw.hours);
      if (!isValidDate(date)) fail(`Choose a date for ${p.name}.`);
      if (date < today || date > maxDate) fail(`${p.name}: please choose a date between today and two years ahead.`);
      if (!Number.isInteger(start) || !Number.isInteger(hours) || hours < 1 || start < OPEN_HOUR || start + hours > CLOSE_HOUR) {
        fail(`${p.name}: choose a time between ${fmtHour(OPEN_HOUR)} and ${fmtHour(CLOSE_HOUR)}.`);
      }
      if (date === today && start <= currentHour()) fail(`${p.name}: that time has already passed today.`);
      const taken = bookedHours(p.id, date);
      const key = `${p.id}|${date}`;
      const cartTaken = rentalUsed.get(key) || new Set();
      for (let h = start; h < start + hours; h++) {
        if (taken.has(h) || cartTaken.has(h)) fail(`${p.name} is already booked at ${fmtHour(h)} on ${date}.`);
        cartTaken.add(h);
      }
      rentalUsed.set(key, cartTaken);
      Object.assign(line, { bookingDate: date, startHour: start, hours, qty: hours });
      line.lineTotal = p.price * hours;
      line.dueNow = line.lineTotal;
    } else if (p.type === "print") {
      const qty = Number(raw.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 50) fail(`${p.name}: quantity must be between 1 and 50.`);
      const used = (stockUsed.get(p.id) || 0) + qty;
      stockUsed.set(p.id, used);
      if (p.stock !== null && used > p.stock) {
        fail(p.stock === 0 ? `${p.name} is sold out.` : `Only ${p.stock} × ${p.name} left in stock.`);
      }
      line.qty = qty;
      line.lineTotal = p.price * qty;
      line.dueNow = line.lineTotal;
      needsDelivery = true;
    } else {
      if (digitalSeen.has(p.id)) fail(`${p.name} is already in your cart.`);
      digitalSeen.add(p.id);
      line.lineTotal = p.price;
      line.dueNow = p.price;
    }
    lines.push(line);
  });

  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  const deliveryFee = needsDelivery ? DELIVERY_FEE : 0;
  const total = subtotal + deliveryFee;
  const amountDue = lines.reduce((s, l) => s + l.dueNow, 0) + deliveryFee;
  return { lines, subtotal, deliveryFee, total, amountDue, balance: total - amountDue, needsDelivery };
}

// ---------- stock helpers (call inside a transaction) ----------

function releaseStock(order) {
  if (order.stock_released) return;
  for (const it of q.items.all(order.id)) if (it.type === "print") q.giveStock.run(it.qty, it.product_id);
  db.prepare("UPDATE orders SET stock_released = 1 WHERE id = ?").run(order.id);
}

function retakeStock(order) {
  if (!order.stock_released) return;
  for (const it of q.items.all(order.id)) if (it.type === "print") q.takeStock.run(it.qty, it.product_id);
  db.prepare("UPDATE orders SET stock_released = 0 WHERE id = ?").run(order.id);
}

// ---------- orders ----------

function createOrder(user, body) {
  const phone = normalizePhone(body.phone);
  if (!phone) throw new HttpError(400, "Enter a valid M-Pesa phone number, e.g. 0712 345 678.");
  const address = str(body.address, 400);
  const notes = str(body.notes, 1000);

  return tx(() => {
    const quote = priceCart(body.items);
    if (quote.needsDelivery && address.length < 5) throw new HttpError(400, "Enter a delivery address for your prints.");
    if (quote.amountDue < 1) throw new HttpError(400, "There is nothing to pay for this order.");
    const r = q.insertOrder.run(user.id, quote.subtotal, quote.deliveryFee, quote.total, quote.amountDue,
      phone, quote.needsDelivery ? address : "", notes, Date.now());
    const orderId = Number(r.lastInsertRowid);
    for (const l of quote.lines) {
      q.insertItem.run(orderId, l.productId, l.type, l.name, l.unitPrice, l.qty, l.lineTotal, l.dueNow,
        l.bookingDate, l.startHour, l.hours);
      if (l.type === "print") q.takeStock.run(l.qty, l.productId);
    }
    return orderId;
  });
}

function getOwnedOrder(orderId, user) {
  const o = q.order.get(Number(orderId));
  if (!o || (o.user_id !== user.id && user.role !== "admin")) throw new HttpError(404, "Order not found.");
  return o;
}

function isExpired(o) {
  return o.status === "pending_payment" && Date.now() - o.created_at > PENDING_MINUTES * 60e3;
}

function expireOrder(id) {
  tx(() => {
    const o = q.order.get(id);
    if (!o || o.status !== "pending_payment") return;
    db.prepare("UPDATE orders SET status = 'cancelled', payment_error = ? WHERE id = ?")
      .run(`Not paid within ${PENDING_MINUTES} minutes, so the order was released.`, id);
    releaseStock(o);
  });
}

function expireStaleOrders() {
  const cutoff = Date.now() - PENDING_MINUTES * 60e3;
  const rows = db.prepare("SELECT id FROM orders WHERE status = 'pending_payment' AND created_at < ?").all(cutoff);
  for (const r of rows) expireOrder(r.id);
}

async function startPayment(orderId, user) {
  const o = getOwnedOrder(orderId, user);
  if (o.status !== "pending_payment") throw new HttpError(400, "This order is not waiting for payment.");
  if (isExpired(o)) {
    expireOrder(o.id);
    throw new HttpError(400, "This order expired. Please place it again from your cart.");
  }
  try {
    const { checkoutId } = await mpesa.stkPush({
      amount: o.amount_due, phone: o.phone, reference: orderRef(o.id), description: "MirrorsFocus",
    });
    tx(() => {
      db.prepare("INSERT OR IGNORE INTO payment_attempts (checkout_id, order_id, created_at) VALUES (?, ?, ?)")
        .run(checkoutId, o.id, Date.now());
      db.prepare("UPDATE orders SET mpesa_checkout_id = ?, payment_error = '', last_query_at = ? WHERE id = ?")
        .run(checkoutId, Date.now(), o.id);
    });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    db.prepare("UPDATE orders SET payment_error = ? WHERE id = ?").run(String(err.message).slice(0, 300), o.id);
    throw new HttpError(502, `M-Pesa could not start the payment: ${err.message}`);
  }
  return publicOrder(q.order.get(o.id));
}

function markPaid(orderId, receipt) {
  tx(() => {
    const o = q.order.get(orderId);
    if (!o) return;
    if (PAID_STATUSES.includes(o.status)) {
      if (receipt && !o.mpesa_receipt) db.prepare("UPDATE orders SET mpesa_receipt = ? WHERE id = ?").run(receipt, o.id);
      return;
    }
    let note = o.admin_note;
    if (o.status === "cancelled") {
      retakeStock(o);
      note = `${note ? `${note}\n` : ""}Payment arrived after the order had expired: check stock and booking dates.`;
    }
    db.prepare(`UPDATE orders SET status = 'paid', mpesa_receipt = COALESCE(?, mpesa_receipt), paid_at = ?,
      payment_error = '', admin_note = ? WHERE id = ?`).run(receipt, Date.now(), note, o.id);
  });
}

function recordPaymentFailure(orderId, checkoutId, message) {
  db.prepare(`UPDATE orders SET payment_error = ?, mpesa_checkout_id = NULL
    WHERE id = ? AND status = 'pending_payment' AND mpesa_checkout_id = ?`).run(message, orderId, checkoutId);
}

async function checkPayment(orderId, user) {
  const o = getOwnedOrder(orderId, user);
  if (o.status === "pending_payment" && o.mpesa_checkout_id && Date.now() - o.last_query_at > 4000) {
    db.prepare("UPDATE orders SET last_query_at = ? WHERE id = ?").run(Date.now(), o.id);
    try {
      const result = await mpesa.stkQuery(o.mpesa_checkout_id);
      if (result.state === "paid") markPaid(o.id, result.receipt || null);
      else if (result.state === "failed") recordPaymentFailure(o.id, o.mpesa_checkout_id, result.message);
    } catch (err) {
      console.warn(`M-Pesa status check failed for ${orderRef(o.id)}: ${err.message}`);
    }
  }
  if (isExpired(q.order.get(o.id))) expireOrder(o.id);
  return publicOrder(q.order.get(o.id));
}

function handleCallback(body) {
  const cb = mpesa.parseCallback(body);
  if (!cb) return;
  const attempt = db.prepare("SELECT order_id FROM payment_attempts WHERE checkout_id = ?").get(cb.checkoutId);
  if (!attempt) return;
  const o = q.order.get(attempt.order_id);
  if (!o) return;
  if (cb.paid) {
    if (cb.amount && cb.amount < o.amount_due) {
      db.prepare("UPDATE orders SET admin_note = ? WHERE id = ?")
        .run(`${o.admin_note}\nM-Pesa reported KES ${cb.amount}, less than the KES ${o.amount_due} due (receipt ${cb.receipt}).`.trim(), o.id);
      return;
    }
    markPaid(o.id, cb.receipt);
  } else {
    recordPaymentFailure(o.id, cb.checkoutId, cb.message);
  }
}

const ADMIN_STATUSES = ["pending_payment", "paid", "processing", "shipped", "completed", "cancelled"];

function adminUpdateOrder(orderId, body) {
  return tx(() => {
    const o = q.order.get(Number(orderId));
    if (!o) throw new HttpError(404, "Order not found.");
    const status = body.status === undefined ? o.status : String(body.status);
    if (!ADMIN_STATUSES.includes(status)) throw new HttpError(400, "Unknown status.");
    const note = body.adminNote === undefined ? o.admin_note : str(body.adminNote, 2000);
    if (status === "cancelled" && o.status !== "cancelled") releaseStock(o);
    if (status !== "cancelled" && o.status === "cancelled") retakeStock(o);
    const paidAt = PAID_STATUSES.includes(status) && !o.paid_at ? Date.now() : o.paid_at;
    db.prepare("UPDATE orders SET status = ?, admin_note = ?, paid_at = ? WHERE id = ?").run(status, note, paidAt, o.id);
    return q.order.get(o.id);
  });
}

function publicOrder(o, { admin = false } = {}) {
  const paid = PAID_STATUSES.includes(o.status);
  const out = {
    id: o.id,
    ref: orderRef(o.id),
    status: o.status,
    subtotal: o.subtotal,
    deliveryFee: o.delivery_fee,
    total: o.total,
    amountDue: o.amount_due,
    balance: o.total - o.amount_due,
    phone: o.phone,
    deliveryAddress: o.delivery_address,
    notes: o.notes,
    paymentError: o.payment_error,
    awaitingPhone: o.status === "pending_payment" && Boolean(o.mpesa_checkout_id),
    receipt: o.mpesa_receipt,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    expiresAt: o.status === "pending_payment" ? o.created_at + PENDING_MINUTES * 60e3 : null,
    items: q.items.all(o.id).map((it) => ({
      id: it.id,
      productId: it.product_id,
      type: it.type,
      name: it.name,
      unitPrice: it.unit_price,
      qty: it.qty,
      lineTotal: it.line_total,
      dueNow: it.due_now,
      bookingDate: it.booking_date,
      startHour: it.start_hour,
      hours: it.hours,
      download: it.type === "digital" && paid ? `/api/downloads/${it.id}` : null,
    })),
  };
  if (admin) out.adminNote = o.admin_note;
  return out;
}

module.exports = {
  OPEN_HOUR, CLOSE_HOUR, DELIVERY_FEE, PENDING_MINUTES, PAID_STATUSES,
  todayStr, normalizePhone, orderRef,
  monthAvailability, dayAvailability, priceCart,
  createOrder, startPayment, checkPayment, handleCallback, expireStaleOrders,
  adminUpdateOrder, publicOrder, getOwnedOrder,
};
