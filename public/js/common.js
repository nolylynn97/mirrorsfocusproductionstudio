// Shared helpers for every page: header, mobile menu, cart storage, API calls.
(() => {
  "use strict";
  const MF = (window.MF = {});
  const CART_KEY = "mf_cart_v1";

  document.documentElement.classList.add("js");

  // ---------- formatting ----------
  MF.kes = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;
  MF.hour = (h) => `${String(h).padStart(2, "0")}:00`;
  MF.date = (iso) => {
    const d = new Date(`${iso}T12:00:00`);
    return d.toLocaleDateString("en-KE", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  };
  MF.dateTime = (ms) => new Date(ms).toLocaleString("en-KE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  MF.typeLabel = { package: "Shoot package", print: "Print", digital: "Digital download", rental: "Studio hire" };
  MF.statusLabel = {
    pending_payment: "Awaiting payment", paid: "Paid", processing: "In progress",
    shipped: "Shipped", completed: "Completed", cancelled: "Cancelled",
  };

  /** Describe a cart or order item's booking, e.g. "Sat 12 Dec 2026 · 10:00–13:00". */
  MF.itemDetail = (it) => {
    const parts = [];
    const date = it.bookingDate || it.date;
    if (date) parts.push(MF.date(date));
    const start = it.startHour ?? null;
    if (start !== null && start !== undefined && it.hours) parts.push(`${MF.hour(start)}–${MF.hour(Number(start) + Number(it.hours))} (${it.hours} h)`);
    if (it.type === "print") parts.push(`Qty ${it.qty}`);
    return parts.join(" · ");
  };

  // ---------- safe DOM builder ----------
  MF.h = (tag, props = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== "string") el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  };

  // ---------- API ----------
  MF.api = async (path, { method = "GET", body } = {}) => {
    const opts = { method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch {
      throw new Error("Can't reach the server. Check your internet connection.");
    }
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  };

  const viewKey = `mf_viewed:${location.pathname}`;
  let shouldCountView = true;
  try {
    shouldCountView = !sessionStorage.getItem(viewKey);
    if (shouldCountView) sessionStorage.setItem(viewKey, "1");
  } catch { /* Count this page load if session storage is unavailable. */ }
  if (shouldCountView) {
    MF.api("/api/analytics/view", { method: "POST", body: { page: location.pathname } })
      .catch((error) => console.warn("Could not record aggregate page view:", error));
  }

  let mePromise = null;
  MF.me = (refresh = false) => {
    if (!mePromise || refresh) mePromise = MF.api("/api/me").then((d) => d.user).catch(() => null);
    return mePromise;
  };

  // ---------- cart (stored in this browser) ----------
  MF.cart = {
    get() {
      try {
        const items = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
        return Array.isArray(items) ? items : [];
      } catch { return []; }
    },
    set(items) {
      localStorage.setItem(CART_KEY, JSON.stringify(items));
      MF.updateCartCount();
    },
    add(item) {
      const items = this.get();
      if (item.type === "print") {
        const existing = items.find((i) => i.productId === item.productId);
        if (existing) {
          existing.qty = Math.min(50, existing.qty + item.qty);
          this.set(items);
          return;
        }
      }
      if (item.type === "digital" && items.some((i) => i.productId === item.productId)) return;
      item.key = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      items.push(item);
      this.set(items);
    },
    update(key, changes) {
      this.set(this.get().map((i) => (i.key === key ? { ...i, ...changes } : i)));
    },
    remove(key) { this.set(this.get().filter((i) => i.key !== key)); },
    clear() { this.set([]); },
    count() { return this.get().reduce((s, i) => s + (i.type === "print" ? i.qty : 1), 0); },
  };

  MF.updateCartCount = () => {
    const n = MF.cart.count();
    document.querySelectorAll("[data-cart-count]").forEach((el) => {
      el.textContent = n;
      el.hidden = n === 0;
    });
  };
  window.addEventListener("storage", (e) => { if (e.key === CART_KEY) MF.updateCartCount(); });

  // ---------- toast ----------
  MF.toast = (message) => {
    let box = document.getElementById("mf-toast");
    if (!box) {
      box = MF.h("div", { id: "mf-toast", role: "status", "aria-live": "polite" });
      Object.assign(box.style, {
        position: "fixed", zIndex: 60, left: "50%", bottom: "1.5rem", transform: "translateX(-50%)",
        maxWidth: "calc(100% - 2rem)", padding: ".8rem 1.2rem", borderRadius: "100px",
        background: "var(--gold)", color: "#17130b", fontWeight: 600, fontSize: ".88rem",
        boxShadow: "0 10px 30px rgb(0 0 0 / .45)", transition: "opacity .3s ease", opacity: 0,
      });
      document.body.append(box);
    }
    box.textContent = message;
    box.style.opacity = 1;
    clearTimeout(box._t);
    box._t = setTimeout(() => { box.style.opacity = 0; }, 2800);
  };

  // ---------- payment polling ----------
  /** Poll an order until it is paid, the prompt fails, or ~2.5 minutes pass. */
  MF.waitForPayment = async (orderId, onUpdate) => {
    const started = Date.now();
    while (Date.now() - started < 150000) {
      await new Promise((r) => setTimeout(r, 4000));
      let order;
      try {
        order = (await MF.api(`/api/orders/${orderId}`)).order;
      } catch (err) {
        if (err.status === 401 || err.status === 404) throw err;
        continue;
      }
      if (onUpdate) onUpdate(order);
      if (order.status !== "pending_payment") return order;
      if (!order.awaitingPhone) return order; // prompt failed or was cancelled
    }
    return (await MF.api(`/api/orders/${orderId}`)).order;
  };

  // ---------- header ----------
  function initHeader() {
    const header = document.getElementById("site-header");
    if (header && !header.classList.contains("solid")) {
      const onScroll = () => header.classList.toggle("scrolled", window.scrollY > 20);
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
    }
    const nav = document.getElementById("main-nav");
    const toggle = document.getElementById("nav-toggle");
    if (nav && toggle) {
      const setMenu = (open) => {
        nav.classList.toggle("open", open);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      };
      toggle.addEventListener("click", () => setMenu(!nav.classList.contains("open")));
      nav.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenu(false)));
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });
    }
    const here = location.pathname.replace(/\.html$/, "").replace(/\/$/, "") || "/";
    document.querySelectorAll(".main-nav a").forEach((a) => {
      const target = a.getAttribute("href").replace(/\.html$/, "");
      if (target === here) a.setAttribute("aria-current", "page");
    });
    MF.updateCartCount();
    const year = document.getElementById("year");
    if (year) year.textContent = new Date().getFullYear();
  }

  /** Show a small "test payments" banner when M-Pesa isn't live (shop pages only). */
  MF.showModeBanner = async () => {
    try {
      const cfg = await MF.api("/api/config");
      MF.config = cfg;
      if (cfg.paymentMode !== "production") {
        const text = cfg.paymentMode === "mock"
          ? "Test mode: payments are simulated, no money is taken."
          : "M-Pesa sandbox: test payments only.";
        document.body.append(MF.h("div", { class: "mode-banner", text }));
      }
      return cfg;
    } catch { return null; }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initHeader);
  else initHeader();
})();
