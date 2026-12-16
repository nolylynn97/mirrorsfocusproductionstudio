(() => {
  "use strict";
  const { h, kes } = MF;
  const root = document.getElementById("cart-root");
  let user = null;
  let quote = null;
  let quoteError = null;
  let busy = false;

  const toServer = (items) => items.map((i) => ({
    productId: i.productId, qty: i.qty, date: i.date, startHour: i.startHour, hours: i.hours,
  }));

  async function refresh() {
    const items = MF.cart.get();
    if (!items.length) {
      root.replaceChildren(h("div", { class: "empty-state" },
        h("p", { text: "Your cart is empty." }),
        h("a", { class: "button", href: "/shop", text: "Browse the shop" })));
      return;
    }
    try {
      const res = await MF.api("/api/cart/quote", { method: "POST", body: { items: toServer(items) } });
      quote = res.ok ? res.quote : null;
      quoteError = res.ok ? null : res;
    } catch (err) {
      quote = null;
      quoteError = { error: err.message, itemIndex: null };
    }
    render(items);
  }

  function itemRow(item, index) {
    const line = quote ? quote.lines[index] : null;
    const hasError = quoteError && quoteError.itemIndex === index;
    const actions = h("div", { class: "item-actions" });
    if (item.type === "print") {
      const qty = h("input", {
        class: "qty-input", type: "number", min: "1", max: "50", value: String(item.qty), "aria-label": `Quantity of ${item.name}`,
        onchange: () => {
          const n = Math.max(1, Math.min(50, Number.parseInt(qty.value, 10) || 1));
          MF.cart.update(item.key, { qty: n });
          refresh();
        },
      });
      actions.append(qty);
    }
    actions.append(h("button", {
      class: "link-button", type: "button", text: "Remove",
      onclick: () => { MF.cart.remove(item.key); refresh(); },
    }));
    if (item.type === "package" || item.type === "rental") {
      actions.append(h("a", { class: "link-button", href: "/shop", text: "Change date" }));
    }
    const total = line ? line.lineTotal : item.price * (item.type === "rental" ? item.hours : item.qty);
    return h("article", { class: `cart-item${hasError ? " has-error" : ""}` },
      h("div", {},
        h("span", { class: "small-muted", text: MF.typeLabel[item.type] }),
        h("h3", { text: item.name }),
        h("div", { class: "meta", text: MF.itemDetail(item) || " " })),
      h("div", { class: "line-price" }, kes(total),
        line && line.dueNow < line.lineTotal ? h("div", { class: "small-muted", text: `${kes(line.dueNow)} deposit now` }) : null),
      hasError ? h("p", { class: "item-error", text: quoteError.error }) : null,
      actions);
  }

  function render(items) {
    const list = h("div", { class: "cart-list" }, items.map(itemRow));
    if (quoteError && quoteError.itemIndex === null) list.prepend(h("p", { class: "notice error", text: quoteError.error }));
    root.replaceChildren(h("div", { class: "cart-layout" }, list, summaryPanel()));
  }

  function summaryPanel() {
    const panel = h("aside", { class: "summary", "aria-labelledby": "summary-title" }, h("h2", { id: "summary-title", text: "Summary" }));
    if (!quote) {
      panel.append(h("p", { class: "small-muted", text: "Fix the highlighted item to continue." }));
      return panel;
    }
    const row = (label, value, cls = "") => h("div", { class: `summary-row ${cls}` }, h("span", { text: label }), h("strong", { text: value }));
    panel.append(row("Subtotal", kes(quote.subtotal)));
    if (quote.deliveryFee) panel.append(row("Delivery", kes(quote.deliveryFee)));
    panel.append(row("Total", kes(quote.total), "total"));
    if (quote.balance > 0) panel.append(row("Balance due before your shoot", kes(quote.balance)));
    panel.append(row("Pay now", kes(quote.amountDue), "due"));
    panel.append(checkoutForm());
    return panel;
  }

  function checkoutForm() {
    if (!user) {
      return h("div", { class: "stack" },
        h("p", { class: "notice", text: "Log in or create a free account to check out. Your bookings, receipts and downloads are saved there." }),
        h("a", { class: "button", href: "/account?next=/cart", text: "Log in or sign up" }));
    }
    const form = h("form", { class: "stack", novalidate: true });
    const phone = h("input", { id: "pay-phone", name: "phone", type: "tel", inputmode: "tel", autocomplete: "tel", required: true, placeholder: "0712 345 678", value: user.phone ? `0${user.phone.slice(3)}` : "" });
    form.append(h("div", { class: "field" }, h("label", { for: "pay-phone", text: "M-Pesa phone number" }), phone));
    let address = null;
    if (quote.needsDelivery) {
      address = h("textarea", { id: "pay-address", name: "address", required: true, placeholder: "Building, street, area, town", style: "min-height:90px" });
      form.append(h("div", { class: "field" }, h("label", { for: "pay-address", text: "Delivery address" }), address));
    }
    const notes = h("textarea", { id: "pay-notes", name: "notes", placeholder: "Venue, ideas, anything we should know", style: "min-height:90px" });
    form.append(h("div", { class: "field" }, h("label", { for: "pay-notes", text: "Notes (optional)" }), notes));
    const status = h("p", { class: "notice error", hidden: true, role: "alert" });
    const submit = h("button", { class: "button", type: "submit", text: `Pay ${kes(quote.amountDue)} with M-Pesa` });
    form.append(status, submit, h("p", { class: "small-muted", text: "You'll get an M-Pesa prompt on your phone. Enter your PIN to confirm." }));

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      status.hidden = true;
      if (!phone.value.trim()) { status.textContent = "Enter your M-Pesa phone number."; status.hidden = false; phone.focus(); return; }
      if (address && address.value.trim().length < 5) { status.textContent = "Enter a delivery address."; status.hidden = false; address.focus(); return; }
      busy = true;
      submit.disabled = true;
      submit.textContent = "Sending M-Pesa prompt…";
      try {
        const res = await MF.api("/api/orders", {
          method: "POST",
          body: { items: toServer(MF.cart.get()), phone: phone.value, address: address ? address.value : "", notes: notes.value },
        });
        MF.cart.clear(); // items are now reserved in the order
        showPayment(res.order, res.paymentError);
      } catch (err) {
        status.textContent = err.message;
        status.hidden = false;
        submit.disabled = false;
        submit.textContent = `Pay ${kes(quote.amountDue)} with M-Pesa`;
        if (err.data && err.data.itemIndex !== undefined) refresh();
      } finally {
        busy = false;
      }
    });
    return form;
  }

  // ---------- payment screen ----------
  function showPayment(order, startError) {
    const panel = h("div", { class: "card pay-panel", style: "max-width:560px;margin-inline:auto" });
    root.replaceChildren(panel);

    const showWaiting = () => {
      panel.replaceChildren(
        h("div", { class: "spinner", "aria-hidden": "true" }),
        h("h3", { text: "Check your phone" }),
        h("p", { text: `Enter your M-Pesa PIN to pay ${kes(order.amountDue)} for order ${order.ref}.` }),
        h("p", { class: "small-muted", text: "This page updates by itself once the payment goes through." }));
    };

    const showProblem = (message) => {
      const retry = h("button", {
        class: "button", type: "button", text: "Send the prompt again",
        onclick: async () => {
          retry.disabled = true;
          try {
            const res = await MF.api(`/api/orders/${order.id}/pay`, { method: "POST", body: {} });
            order = res.order;
            await wait();
          } catch (err) {
            showProblem(err.message);
          }
        },
      });
      panel.replaceChildren(
        h("h3", { text: "Payment not completed" }),
        h("p", { class: "notice error", text: message }),
        h("p", { text: `Your order ${order.ref} is reserved for 30 minutes. You can also pay later from your account.` }),
        h("div", { class: "hero-actions", style: "justify-content:center" }, retry, h("a", { class: "button secondary", href: "/account", text: "My account" })));
    };

    const showPaid = () => {
      const hasDownload = order.items.some((i) => i.type === "digital");
      panel.replaceChildren(
        h("h3", { text: "Payment received. Thank you!" }),
        h("p", { class: "notice success", text: `Order ${order.ref} is confirmed${order.receipt ? ` (M-Pesa receipt ${order.receipt})` : ""}.` }),
        order.balance > 0 ? h("p", { text: `Balance of ${kes(order.balance)} is due before your shoot. We'll be in touch to plan the details.` }) : null,
        hasDownload ? h("p", { text: "Your downloads are ready in your account." }) : null,
        h("div", { class: "hero-actions", style: "justify-content:center" },
          h("a", { class: "button", href: "/account", text: "View my orders" }),
          h("a", { class: "button secondary", href: "/shop", text: "Keep browsing" })));
    };

    async function wait() {
      showWaiting();
      try {
        order = await MF.waitForPayment(order.id, (o) => { order = o; });
      } catch (err) {
        showProblem(err.message);
        return;
      }
      if (order.status === "pending_payment") {
        showProblem(order.paymentError || "We didn't receive the payment yet. If you paid, it will show in your account shortly.");
      } else if (order.status === "cancelled") {
        panel.replaceChildren(h("h3", { text: "Order expired" }), h("p", { class: "notice error", text: order.paymentError || "This order was cancelled." }), h("a", { class: "button", href: "/shop", text: "Back to the shop" }));
      } else {
        showPaid();
      }
    }

    if (startError) showProblem(startError);
    else wait();
  }

  (async () => {
    MF.showModeBanner();
    user = await MF.me();
    refresh();
  })();
})();
