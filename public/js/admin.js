(() => {
  "use strict";
  const { h, kes } = MF;
  const root = document.getElementById("admin-root");
  const tabs = document.querySelectorAll("[data-tab]");
  const STATUSES = ["pending_payment", "paid", "processing", "shipped", "completed", "cancelled"];
  let current = "orders";
  let orderFilter = "";

  const table = (headers, rows) => h("div", { class: "admin-table-wrap" },
    h("table", { class: "admin-table" },
      h("thead", {}, h("tr", {}, headers.map((t) => h("th", { scope: "col", text: t })))),
      h("tbody", {}, rows)));

  const empty = (text) => h("div", { class: "empty-state" }, h("p", { text }));

  // ---------- orders ----------
  async function renderOrders() {
    const filter = h("select", { "aria-label": "Filter by status", onchange: (e) => { orderFilter = e.target.value; renderOrders(); } },
      h("option", { value: "", text: "All orders" }),
      STATUSES.map((s) => h("option", { value: s, text: MF.statusLabel[s], selected: s === orderFilter })));
    filter.className = "qty-input";
    filter.style.width = "auto";
    const toolbar = h("div", { class: "admin-toolbar" }, filter, h("button", { class: "button secondary small", type: "button", text: "Refresh", onclick: renderOrders }));
    root.replaceChildren(toolbar, h("p", { class: "small-muted", text: "Loading orders…" }));

    const { orders } = await MF.api(`/api/admin/orders${orderFilter ? `?status=${orderFilter}` : ""}`);
    if (!orders.length) { root.replaceChildren(toolbar, empty("No orders yet.")); return; }

    const rows = orders.map((o) => {
      const status = h("select", { "aria-label": `Status of ${o.ref}` }, STATUSES.map((s) => h("option", { value: s, text: MF.statusLabel[s], selected: s === o.status })));
      const note = h("textarea", { "aria-label": `Private note for ${o.ref}`, placeholder: "Private note", text: o.adminNote || "" });
      const msg = h("span", { class: "small-muted", role: "status" });
      const save = h("button", {
        class: "button small", type: "button", text: "Save",
        onclick: async () => {
          if (status.value === "paid" && o.status === "pending_payment" && !confirm(`Mark ${o.ref} as paid? Only do this if you received ${kes(o.amountDue)}.`)) return;
          save.disabled = true;
          try {
            await MF.api(`/api/admin/orders/${o.id}`, { method: "PUT", body: { status: status.value, adminNote: note.value } });
            msg.textContent = "Saved";
            o.status = status.value;
          } catch (err) { msg.textContent = err.message; }
          save.disabled = false;
        },
      });
      return h("tr", {},
        h("td", {}, h("strong", { text: o.ref }), h("div", { class: "small-muted", text: MF.dateTime(o.createdAt) }),
          h("span", { class: `badge ${o.status}`, text: MF.statusLabel[o.status] })),
        h("td", {}, o.customer.name, h("div", { class: "small-muted", text: o.customer.email }), h("div", { class: "small-muted", text: `+${o.phone}` })),
        h("td", {}, o.items.map((it) => h("div", { style: "margin-bottom:.35rem" }, it.name,
          h("div", { class: "small-muted", text: MF.itemDetail(it) }))),
          o.deliveryAddress ? h("div", { class: "small-muted", text: `Deliver to: ${o.deliveryAddress}` }) : null,
          o.notes ? h("div", { class: "small-muted", text: `Customer note: ${o.notes}` }) : null),
        h("td", {}, h("div", { text: `Total ${kes(o.total)}` }),
          h("div", { class: "small-muted", text: `Pay now ${kes(o.amountDue)}` }),
          o.balance > 0 ? h("div", { class: "small-muted", text: `Balance ${kes(o.balance)}` }) : null,
          o.receipt ? h("div", { class: "small-muted", text: `Receipt ${o.receipt}` }) : null,
          o.paymentError && o.status === "pending_payment" ? h("div", { class: "small-muted", text: o.paymentError }) : null),
        h("td", { style: "min-width:200px" }, h("div", { class: "stack", style: "gap:.5rem" }, status, note, h("div", {}, save, " ", msg))));
    });
    root.replaceChildren(toolbar, table(["Order", "Customer", "Items", "Money", "Manage"], rows));
  }

  // ---------- bookings ----------
  async function renderBookings() {
    root.replaceChildren(h("p", { class: "small-muted", text: "Loading bookings…" }));
    const { bookings } = await MF.api("/api/admin/bookings");
    if (!bookings.length) { root.replaceChildren(empty("No upcoming bookings.")); return; }
    const rows = bookings.map((b) => h("tr", {},
      h("td", {}, h("strong", { text: MF.date(b.date) })),
      h("td", { text: b.startHour !== null ? `${MF.hour(b.startHour)}–${MF.hour(b.startHour + b.hours)}` : "Full booking" }),
      h("td", { text: b.name }),
      h("td", {}, b.customer, h("div", { class: "small-muted", text: b.email }), h("div", { class: "small-muted", text: `+${b.phone}` })),
      h("td", {}, h("strong", { text: b.ref }), " ", h("span", { class: `badge ${b.status}`, text: MF.statusLabel[b.status] }))));
    root.replaceChildren(
      h("p", { class: "small-muted", text: "Unpaid bookings hold their slot for 30 minutes, then are released automatically." }),
      table(["Date", "Time", "Service", "Customer", "Order"], rows));
  }

  // ---------- inquiries, reviews and aggregate visits ----------
  async function renderFeedback() {
    const toolbar = h("div", { class: "admin-toolbar" },
      h("p", { class: "small-muted", style: "margin:0", text: "Visits are grouped by page and day; no visitor identity, age or gender is collected." }),
      h("button", { class: "button secondary small", type: "button", text: "Refresh", onclick: renderFeedback }));
    root.replaceChildren(toolbar, h("p", { class: "small-muted", text: "Loading inquiries, reviews and visits…" }));
    const { inquiries, reviews, views } = await MF.api("/api/admin/feedback");
    const totalViews = views.reduce((sum, row) => sum + row.views, 0);

    const viewRows = views.map((row) => h("tr", {},
      h("td", { text: row.day }),
      h("td", { text: row.page }),
      h("td", { text: String(row.views) })));
    const viewSection = h("section", { class: "admin-feedback-section" },
      h("h2", { text: `Aggregate visits — last 30 days (${totalViews})` }),
      views.length ? table(["Day (UTC)", "Page", "Views"], viewRows) : empty("No visits recorded yet."));

    const inquiryRows = inquiries.map((inquiry) => {
      const remove = h("button", {
        class: "button secondary small", type: "button", text: "Delete",
        onclick: async () => {
          if (!confirm(`Delete the inquiry from ${inquiry.name}? This cannot be undone.`)) return;
          remove.disabled = true;
          try {
            await MF.api(`/api/admin/inquiries/${inquiry.id}`, { method: "DELETE" });
            await renderFeedback();
          } catch (error) {
            remove.disabled = false;
            MF.toast(error.message);
          }
        },
      });
      return h("tr", {},
        h("td", {}, h("strong", { text: inquiry.name }), h("div", { class: "small-muted", text: MF.dateTime(inquiry.createdAt) }),
          h("div", { class: "small-muted", text: inquiry.email })),
        h("td", {}, h("strong", { text: inquiry.service }),
          h("div", { class: "small-muted", text: inquiry.eventDate ? `Date: ${inquiry.eventDate}` : "" }),
          h("p", { style: "white-space:pre-wrap;max-width:34rem", text: inquiry.message })),
        h("td", {}, remove));
    });
    const inquirySection = h("section", { class: "admin-feedback-section" },
      h("h2", { text: `Saved inquiries (${inquiries.length})` }),
      inquiries.length ? table(["Client", "Request", "Manage"], inquiryRows) : empty("No inquiries yet."));

    const reviewRows = reviews.map((review) => {
      const status = h("span", { class: "badge", text: review.status });
      const manage = h("div", { class: "stack", style: "gap:.5rem" });
      if (review.publishConsent) {
        const publish = h("button", {
          class: "button small", type: "button",
          text: review.status === "approved" ? "Unpublish" : "Approve",
          onclick: async () => {
            publish.disabled = true;
            try {
              await MF.api(`/api/admin/reviews/${review.id}`, {
                method: "PUT", body: { status: review.status === "approved" ? "pending" : "approved" },
              });
              await renderFeedback();
            } catch (error) {
              publish.disabled = false;
              MF.toast(error.message);
            }
          },
        });
        manage.append(publish);
      } else {
        manage.append(h("span", { class: "small-muted", text: "No publishing permission" }));
      }
      if (review.status !== "rejected") {
        manage.append(h("button", {
          class: "button secondary small", type: "button", text: "Reject",
          onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              await MF.api(`/api/admin/reviews/${review.id}`, { method: "PUT", body: { status: "rejected" } });
              await renderFeedback();
            } catch (error) {
              button.disabled = false;
              MF.toast(error.message);
            }
          },
        }));
      }
      manage.append(h("button", {
        class: "button secondary small", type: "button", text: "Delete",
        onclick: async (event) => {
          if (!confirm("Delete this review permanently?")) return;
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await MF.api(`/api/admin/reviews/${review.id}`, { method: "DELETE" });
            await renderFeedback();
          } catch (error) {
            button.disabled = false;
            MF.toast(error.message);
          }
        },
      }));
      return h("tr", {},
        h("td", {}, h("strong", { text: review.name || "Anonymous" }),
          h("div", { class: "small-muted", text: `${review.rating}/5${review.service ? ` · ${review.service}` : ""}` }),
          h("div", { class: "small-muted", text: MF.dateTime(review.createdAt) })),
        h("td", {}, h("p", { style: "white-space:pre-wrap;max-width:34rem", text: review.review }),
          status,
          review.publishConsent ? h("span", { class: "small-muted", text: " · publication allowed" }) : null),
        h("td", {}, manage));
    });
    const reviewSection = h("section", { class: "admin-feedback-section" },
      h("h2", { text: `Client reviews (${reviews.length})` }),
      reviews.length ? table(["Client", "Review", "Moderation"], reviewRows) : empty("No reviews yet."));

    root.replaceChildren(toolbar, viewSection, inquirySection, reviewSection);
  }

  // ---------- products ----------
  const dialog = document.getElementById("product-dialog");
  const form = document.getElementById("product-form");
  const formError = document.getElementById("pf-error");
  let editing = null;

  function syncTypeFields() {
    const type = form.elements.type.value;
    form.querySelectorAll("[data-for]").forEach((el) => { el.hidden = el.dataset.for !== type; });
    document.getElementById("pf-price-label").textContent = type === "rental" ? "Price per hour (KES)" : "Price (KES)";
  }
  form.elements.type.addEventListener("change", syncTypeFields);

  function openProduct(p) {
    editing = p;
    document.getElementById("product-title").textContent = p ? `Edit: ${p.name}` : "New product";
    const v = p || { type: "package", name: "", description: "", price: "", deposit: null, stock: null, dailyCapacity: 1, fileName: "", image: "", sort: 0, active: true };
    form.elements.type.value = v.type;
    form.elements.name.value = v.name;
    form.elements.description.value = v.description;
    form.elements.price.value = v.price;
    form.elements.deposit.value = v.deposit ?? "";
    form.elements.stock.value = v.stock ?? "";
    form.elements.dailyCapacity.value = v.dailyCapacity ?? 1;
    form.elements.fileName.value = v.fileName || "";
    form.elements.image.value = v.image || "";
    form.elements.sort.value = v.sort ?? 0;
    form.elements.active.checked = v.active !== false;
    formError.hidden = true;
    syncTypeFields();
    dialog.showModal();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const els = form.elements;
    const type = els.type.value;
    const body = {
      type,
      name: els.name.value,
      description: els.description.value,
      price: els.price.value,
      deposit: type === "package" ? els.deposit.value : "",
      stock: type === "print" ? els.stock.value : "",
      dailyCapacity: type === "package" ? els.dailyCapacity.value : 1,
      fileName: type === "digital" ? els.fileName.value : "",
      image: els.image.value,
      sort: els.sort.value,
      active: els.active.checked,
    };
    try {
      if (editing) await MF.api(`/api/admin/products/${editing.id}`, { method: "PUT", body });
      else await MF.api("/api/admin/products", { method: "POST", body });
      dialog.close();
      MF.toast("Product saved");
      renderProducts();
    } catch (err) {
      formError.textContent = err.message;
      formError.hidden = false;
    }
  });

  async function renderProducts() {
    const add = h("button", { class: "button small", type: "button", text: "Add product", onclick: () => openProduct(null) });
    root.replaceChildren(h("div", { class: "admin-toolbar" }, h("p", { class: "small-muted", style: "margin:0", text: "Prices are in KES. Hidden products stay on past orders." }), add));
    const { products } = await MF.api("/api/admin/products");
    const rows = products.map((p) => h("tr", {},
      h("td", {}, h("strong", { text: p.name }), h("div", { class: "small-muted", text: MF.typeLabel[p.type] })),
      h("td", { text: `${kes(p.price)}${p.type === "rental" ? " / hour" : ""}` }),
      h("td", { text: p.type === "package" ? (p.deposit ? kes(p.deposit) : "Full payment") : "—" }),
      h("td", { text: p.type === "print" ? (p.stock === null ? "Unlimited" : String(p.stock)) : p.type === "package" ? `${p.dailyCapacity} per day` : "—" }),
      h("td", {}, h("span", { class: `badge ${p.active ? "paid" : "cancelled"}`, text: p.active ? "In shop" : "Hidden" })),
      h("td", {}, h("button", { class: "button secondary small", type: "button", text: "Edit", onclick: () => openProduct(p) }))));
    root.append(table(["Product", "Price", "Deposit", "Stock / capacity", "Status", ""], rows));
  }

  // ---------- tabs ----------
  async function show(tab) {
    current = tab;
    tabs.forEach((t) => {
      t.setAttribute("aria-selected", String(t.dataset.tab === tab));
      t.setAttribute("aria-pressed", String(t.dataset.tab === tab));
    });
    try {
      if (tab === "orders") await renderOrders();
      else if (tab === "bookings") await renderBookings();
      else if (tab === "feedback") await renderFeedback();
      else await renderProducts();
    } catch (err) {
      if (err.status === 401) location.href = "/account?next=/admin";
      else root.replaceChildren(h("p", { class: "notice error", text: err.message }));
    }
  }
  tabs.forEach((t) => t.addEventListener("click", () => show(t.dataset.tab)));

  (async () => {
    const user = await MF.me();
    if (!user) { location.href = "/account?next=/admin"; return; }
    if (user.role !== "admin") {
      root.replaceChildren(h("p", { class: "notice error", text: "This page is for studio admins only." }));
      return;
    }
    MF.showModeBanner();
    show(current);
  })();
})();
