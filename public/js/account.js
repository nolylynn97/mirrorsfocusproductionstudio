(() => {
  "use strict";
  const { h, kes } = MF;
  const root = document.getElementById("account-root");

  // Only allow redirects to pages on this site.
  const nextParam = new URLSearchParams(location.search).get("next") || "";
  const next = /^\/[a-z0-9/_-]*$/i.test(nextParam) && !nextParam.startsWith("//") ? nextParam : "";

  function field(id, label, attrs) {
    return h("div", { class: "field" }, h("label", { for: id, text: label }), h("input", { id, name: id, ...attrs }));
  }

  function authForm({ title, fields, submitText, endpoint, intro }) {
    const status = h("p", { class: "notice error", hidden: true, role: "alert" });
    const button = h("button", { class: "button", type: "submit", text: submitText });
    const form = h("form", { class: "stack" }, ...fields, status, button);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      status.hidden = true;
      if (!form.reportValidity()) return;
      button.disabled = true;
      const body = Object.fromEntries(new FormData(form));
      try {
        await MF.api(endpoint, { method: "POST", body });
        await MF.me(true);
        if (next) location.href = next;
        else start();
      } catch (err) {
        status.textContent = err.message;
        status.hidden = false;
      } finally {
        button.disabled = false;
      }
    });
    return h("section", { class: "card" }, h("h2", { text: title }), intro ? h("p", { class: "small-muted", text: intro }) : null, form);
  }

  function renderLoggedOut() {
    root.replaceChildren(
      h("div", { class: "page-hero", style: "padding-top:0" },
        h("p", { class: "eyebrow", text: "Your account" }),
        h("h1", {}, "Welcome ", h("em", { text: "back." })),
        h("p", { class: "lead", text: next === "/cart" ? "Log in or create an account to finish checking out." : "See your bookings, receipts and downloads in one place." })),
      h("div", { class: "auth-grid" },
        authForm({
          title: "Log in", submitText: "Log in", endpoint: "/api/login",
          fields: [
            field("login-email", "Email", { name: "email", type: "email", autocomplete: "email", required: true }),
            field("login-password", "Password", { name: "password", type: "password", autocomplete: "current-password", required: true }),
          ],
        }),
        authForm({
          title: "Create an account", submitText: "Create account", endpoint: "/api/register",
          intro: "It takes a minute, and keeps your orders and downloads safe.",
          fields: [
            field("reg-name", "Your name", { name: "name", autocomplete: "name", required: true, minlength: "2" }),
            field("reg-email", "Email", { name: "email", type: "email", autocomplete: "email", required: true }),
            field("reg-phone", "M-Pesa phone (optional)", { name: "phone", type: "tel", autocomplete: "tel", placeholder: "0712 345 678" }),
            field("reg-password", "Password (8+ characters)", { name: "password", type: "password", autocomplete: "new-password", required: true, minlength: "8" }),
          ],
        })));
  }

  function orderCard(order, reload) {
    const items = h("ul", { class: "order-items" }, order.items.map((it) => h("li", {},
      h("span", {}, it.name, h("span", { class: "meta", text: [MF.typeLabel[it.type], MF.itemDetail(it)].filter(Boolean).join(" · ") }),
        it.download ? h("a", { href: it.download, text: "Download", style: "font-size:.85rem" }) : null),
      h("span", { text: kes(it.lineTotal) }))));

    const foot = h("div", { class: "order-foot" });
    const money = h("div", {},
      "Total ", h("strong", { text: kes(order.total) }),
      order.status !== "pending_payment" && order.status !== "cancelled"
        ? h("span", { text: ` · Paid ${kes(order.amountDue)}${order.balance > 0 ? ` · Balance ${kes(order.balance)} due before the shoot` : ""}` })
        : h("span", { text: ` · ${kes(order.amountDue)} to pay now` }));
    foot.append(money);

    if (order.status === "pending_payment") {
      const msg = h("p", { class: "small-muted", style: "margin:0", text: order.paymentError || `Reserved until ${new Date(order.expiresAt).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" })}.` });
      const pay = h("button", {
        class: "button small", type: "button", text: `Pay ${kes(order.amountDue)} with M-Pesa`,
        onclick: async () => {
          pay.disabled = true;
          pay.textContent = "Check your phone…";
          try {
            await MF.api(`/api/orders/${order.id}/pay`, { method: "POST", body: {} });
            const updated = await MF.waitForPayment(order.id);
            if (updated.status === "pending_payment") MF.toast(updated.paymentError || "Payment not received yet.");
            else MF.toast("Payment received. Thank you!");
          } catch (err) {
            MF.toast(err.message);
          }
          reload();
        },
      });
      foot.append(h("div", { class: "stack", style: "justify-items:end;gap:.4rem" }, pay, msg));
    } else if (order.receipt) {
      foot.append(h("span", { text: `M-Pesa receipt ${order.receipt}` }));
    }

    return h("article", { class: "card" },
      h("div", { class: "order-head" },
        h("div", {}, h("span", { class: "order-ref", text: order.ref }), " ",
          h("span", { class: "small-muted", text: MF.dateTime(order.createdAt) })),
        h("span", { class: `badge ${order.status}`, text: MF.statusLabel[order.status] || order.status })),
      items,
      order.deliveryAddress ? h("p", { class: "small-muted", text: `Delivery to: ${order.deliveryAddress}` }) : null,
      foot);
  }

  async function renderLoggedIn(user) {
    const ordersBox = h("div", { class: "stack" }, h("p", { class: "small-muted", text: "Loading your orders…" }));
    const logout = h("button", {
      class: "button secondary small", type: "button", text: "Log out",
      onclick: async () => {
        await MF.api("/api/logout", { method: "POST", body: {} }).catch(() => {});
        await MF.me(true);
        start();
      },
    });

    // Profile
    const status = h("p", { class: "small-muted", role: "status", style: "margin:0" });
    const name = h("input", { id: "p-name", value: user.name, required: true, autocomplete: "name" });
    const phone = h("input", { id: "p-phone", type: "tel", value: user.phone ? `0${user.phone.slice(3)}` : "", placeholder: "0712 345 678", autocomplete: "tel" });
    const profile = h("form", { class: "card stack" },
      h("h2", { text: "Your details", style: "font-size:1.6rem;margin:0" }),
      h("p", { class: "small-muted", style: "margin:0", text: user.email }),
      h("div", { class: "field" }, h("label", { for: "p-name", text: "Name" }), name),
      h("div", { class: "field" }, h("label", { for: "p-phone", text: "M-Pesa phone" }), phone),
      h("button", { class: "button small", type: "submit", text: "Save" }), status);
    profile.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await MF.api("/api/me", { method: "PUT", body: { name: name.value, phone: phone.value } });
        await MF.me(true);
        status.textContent = "Saved.";
      } catch (err) { status.textContent = err.message; }
    });

    root.replaceChildren(
      h("div", { class: "account-head" },
        h("div", {}, h("p", { class: "eyebrow", text: "Your account" }),
          h("h1", { style: "margin:0;font-size:clamp(2.4rem,5vw,3.8rem);line-height:1" }, "Hello, ", h("em", { text: user.name.split(" ")[0] }))),
        h("div", { class: "hero-actions" },
          user.role === "admin" ? h("a", { class: "button small", href: "/admin", text: "Studio admin" }) : null,
          logout)),
      h("div", { class: "cart-layout" },
        h("section", { "aria-labelledby": "orders-title" }, h("h2", { id: "orders-title", style: "font-size:2rem;margin-bottom:1rem", text: "Orders & bookings" }), ordersBox),
        h("aside", {}, profile)));

    const load = async () => {
      try {
        const { orders } = await MF.api("/api/orders");
        ordersBox.replaceChildren(...(orders.length
          ? orders.map((o) => orderCard(o, load))
          : [h("div", { class: "empty-state" }, h("p", { text: "No orders yet." }), h("a", { class: "button", href: "/shop", text: "Visit the shop" }))]));
      } catch (err) {
        ordersBox.replaceChildren(h("p", { class: "notice error", text: err.message }));
      }
    };
    load();
  }

  async function start() {
    const user = await MF.me();
    if (user) renderLoggedIn(user);
    else renderLoggedOut();
  }

  MF.showModeBanner();
  start();
})();
