"use strict";
// M-Pesa STK push (Lipa na M-Pesa Online) via Safaricom Daraja.
// MPESA_ENV: "mock" (fake payments for local testing), "sandbox", or "production".

const crypto = require("node:crypto");

const MODE = (process.env.MPESA_ENV || "mock").toLowerCase();
const BASE = MODE === "production" ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";
// Safaricom's published sandbox test credentials (not secret).
const SANDBOX_SHORTCODE = "174379";
const SANDBOX_PASSKEY = "bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

function config() {
  const sandbox = MODE === "sandbox";
  const shortcode = process.env.MPESA_SHORTCODE || (sandbox ? SANDBOX_SHORTCODE : "");
  return {
    key: process.env.MPESA_CONSUMER_KEY || "",
    secret: process.env.MPESA_CONSUMER_SECRET || "",
    shortcode,
    passkey: process.env.MPESA_PASSKEY || (sandbox ? SANDBOX_PASSKEY : ""),
    type: process.env.MPESA_TRANSACTION_TYPE || "CustomerPayBillOnline",
    partyB: process.env.MPESA_PARTY_B || shortcode,
  };
}

function callbackSecret() {
  return process.env.MPESA_CALLBACK_SECRET || "";
}

function callbackUrl() {
  const base = (process.env.PUBLIC_URL || "").replace(/\/+$/, "");
  const secret = callbackSecret();
  if (base.startsWith("https://") && secret) return `${base}/api/mpesa/callback/${encodeURIComponent(secret)}`;
  // Daraja requires a valid HTTPS URL. Without one, payments are confirmed by polling instead.
  return "https://example.com/mpesa-callback-not-configured";
}

/** YYYYMMDDHHmmss in Nairobi time (UTC+3, no daylight saving). */
function timestamp() {
  return new Date(Date.now() + 3 * 3600e3).toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

let tokenCache = { token: "", expires: 0 };

async function getToken(c) {
  if (tokenCache.token && Date.now() < tokenCache.expires) return tokenCache.token;
  const auth = Buffer.from(`${c.key}:${c.secret}`).toString("base64");
  const res = await fetch(`${BASE}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`M-Pesa login failed (${res.status}). Check your consumer key and secret.`);
  const data = await res.json();
  tokenCache = { token: data.access_token, expires: Date.now() + (Number(data.expires_in || 3599) - 60) * 1000 };
  return tokenCache.token;
}

async function darajaPost(c, pathname, body) {
  const token = await getToken(c);
  const res = await fetch(BASE + pathname, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (res.status === 401) tokenCache = { token: "", expires: 0 };
  return { ok: res.ok, status: res.status, data };
}

function friendlyResult(code, desc) {
  const messages = {
    1: "Your M-Pesa balance is too low for this payment.",
    1032: "The M-Pesa prompt was cancelled.",
    1037: "The M-Pesa prompt timed out before you entered your PIN.",
    2001: "The M-Pesa PIN entered was incorrect.",
    1019: "The M-Pesa prompt expired.",
    1001: "Another M-Pesa transaction is in progress on your phone. Wait a moment and try again.",
  };
  return messages[code] || desc || "The M-Pesa payment did not go through.";
}

// ---------- mock mode (local testing only) ----------
const mockPayments = new Map();

function mockPush(phone) {
  const id = `MOCK-${crypto.randomBytes(8).toString("hex")}`;
  // Numbers ending in 000 simulate a cancelled prompt so you can test failures.
  mockPayments.set(id, { at: Date.now(), fail: phone.endsWith("000") });
  return { checkoutId: id };
}

function mockQuery(id) {
  const p = mockPayments.get(id);
  if (!p) return { state: "failed", message: "Unknown test payment." };
  if (Date.now() - p.at < 6000) return { state: "pending" };
  if (p.fail) return { state: "failed", message: friendlyResult(1032) };
  return { state: "paid", receipt: `TEST${id.slice(5, 13).toUpperCase()}` };
}

// ---------- public API ----------

async function stkPush({ amount, phone, reference, description }) {
  if (MODE === "mock") return mockPush(phone);
  const c = config();
  if (!c.key || !c.secret || !c.shortcode || !c.passkey) {
    throw new Error("M-Pesa is not set up on the server yet.");
  }
  const ts = timestamp();
  const { ok, data } = await darajaPost(c, "/mpesa/stkpush/v1/processrequest", {
    BusinessShortCode: c.shortcode,
    Password: Buffer.from(c.shortcode + c.passkey + ts).toString("base64"),
    Timestamp: ts,
    TransactionType: c.type,
    Amount: Math.ceil(amount),
    PartyA: phone,
    PartyB: c.partyB,
    PhoneNumber: phone,
    CallBackURL: callbackUrl(),
    AccountReference: String(reference).slice(0, 12),
    TransactionDesc: String(description).slice(0, 13),
  });
  if (!ok || String(data.ResponseCode) !== "0" || !data.CheckoutRequestID) {
    throw new Error(data.errorMessage || data.ResponseDescription || data.CustomerMessage || "M-Pesa could not start the payment.");
  }
  return { checkoutId: data.CheckoutRequestID };
}

/** Returns { state: "pending" | "paid" | "failed", receipt?, message? } */
async function stkQuery(checkoutId) {
  if (MODE === "mock") return mockQuery(checkoutId);
  const c = config();
  const ts = timestamp();
  const { data } = await darajaPost(c, "/mpesa/stkpushquery/v1/query", {
    BusinessShortCode: c.shortcode,
    Password: Buffer.from(c.shortcode + c.passkey + ts).toString("base64"),
    Timestamp: ts,
    CheckoutRequestID: checkoutId,
  });
  if (data.ResultCode === undefined || data.ResultCode === null) return { state: "pending" };
  const code = Number(data.ResultCode);
  if (code === 0) return { state: "paid" };
  return { state: "failed", message: friendlyResult(code, data.ResultDesc) };
}

/** Parse Safaricom's callback body. */
function parseCallback(body) {
  const cb = body && body.Body && body.Body.stkCallback;
  if (!cb || !cb.CheckoutRequestID) return null;
  const meta = {};
  for (const item of (cb.CallbackMetadata && cb.CallbackMetadata.Item) || []) meta[item.Name] = item.Value;
  const code = Number(cb.ResultCode);
  return {
    checkoutId: String(cb.CheckoutRequestID),
    paid: code === 0,
    message: code === 0 ? "" : friendlyResult(code, cb.ResultDesc),
    amount: Number(meta.Amount || 0),
    receipt: meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber) : null,
  };
}

function checkCallbackSecret(given) {
  const secret = callbackSecret();
  if (!secret || !given) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { MODE, stkPush, stkQuery, parseCallback, checkCallbackSecret };
