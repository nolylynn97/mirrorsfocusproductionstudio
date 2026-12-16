"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");

const root = path.join(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mirrors-focus-feedback-"));
const dbPath = path.join(tempDir, "test.db");
const port = 30_000 + Math.floor(Math.random() * 10_000);
const baseUrl = `http://127.0.0.1:${port}`;
const adminEmail = "feedback-test@example.test";
const adminPassword = "test-only-password-123456";
let server;
let adminCookie;

async function request(url, { method = "GET", body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  return fetch(`${baseUrl}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

before(async () => {
  server = spawn(process.execPath, ["server.js"], {
    cwd: root,
    stdio: "ignore",
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: dbPath,
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
      ADMIN_NAME: "Feedback Test",
      MPESA_ENV: "mock",
    },
  });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error(`Test server exited with ${server.exitCode}`);
    try {
      const response = await request("/api/reviews");
      if (response.ok) break;
    } catch { /* Wait for the local test server to start. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const response = await request("/api/login", {
    method: "POST",
    body: { email: adminEmail, password: adminPassword },
  });
  assert.equal(response.status, 200);
  adminCookie = response.headers.get("set-cookie").split(";")[0];
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
  }
  for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });
  fs.rmdirSync(tempDir);
});

test("stores consented inquiries and exposes them only to admins", async () => {
  const denied = await request("/api/admin/feedback");
  assert.equal(denied.status, 401);

  const missingConsent = await request("/api/inquiries", {
    method: "POST",
    body: { name: "Test Client", email: "client@example.test", service: "Birthday", message: "A birthday session." },
  });
  assert.equal(missingConsent.status, 400);

  const saved = await request("/api/inquiries", {
    method: "POST",
    body: {
      name: "Test Client", email: "client@example.test", service: "Birthday",
      date: "2027-01-20", message: "A birthday session with family.", consent: true,
    },
  });
  assert.equal(saved.status, 200);

  const feedback = await request("/api/admin/feedback", { cookie: adminCookie });
  assert.equal(feedback.status, 200);
  const data = await feedback.json();
  assert.equal(data.inquiries.length, 1);
  assert.equal(data.inquiries[0].email, "client@example.test");
});

test("counts anonymous page views and only publishes approved, opted-in reviews", async () => {
  for (let count = 0; count < 2; count++) {
    const response = await request("/api/analytics/view", { method: "POST", body: { page: "/" } });
    assert.equal(response.status, 200);
  }

  const privateReview = await request("/api/reviews", {
    method: "POST",
    body: { name: "Client", rating: 5, review: "The session felt relaxed and special.", publishConsent: false },
  });
  assert.equal(privateReview.status, 200);
  assert.deepEqual((await (await request("/api/reviews")).json()).reviews, []);

  const optedInReview = await request("/api/reviews", {
    method: "POST",
    body: { name: "Client", rating: 5, review: "A lovely and thoughtful experience.", publishConsent: true },
  });
  assert.equal(optedInReview.status, 200);
  const feedback = await (await request("/api/admin/feedback", { cookie: adminCookie })).json();
  const viewRow = feedback.views.find((row) => row.page === "/");
  assert.equal(viewRow.views, 2);

  const review = feedback.reviews.find((item) => item.publishConsent);
  const approval = await request(`/api/admin/reviews/${review.id}`, {
    method: "PUT", cookie: adminCookie, body: { status: "approved" },
  });
  assert.equal(approval.status, 200);
  const published = await (await request("/api/reviews")).json();
  assert.equal(published.reviews.length, 1);
  assert.equal(published.reviews[0].review, "A lovely and thoughtful experience.");
});
