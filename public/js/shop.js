(() => {
  "use strict";
  const { h, kes, hour } = MF;
  const sectionsEl = document.getElementById("shop-sections");
  const errorEl = document.getElementById("shop-error");

  const SECTIONS = [
    { id: "packages", types: ["package"], title: "Shoot packages", intro: "Pick your date and secure it with a deposit. The balance is paid before your shoot." },
    { id: "rentals", types: ["rental"], title: "Studio hire", intro: "Book the studio by the hour, with backdrops and natural light." },
    { id: "prints", types: ["print"], title: "Prints & albums", intro: "Printed on museum-grade paper and delivered to your door." },
    { id: "digital", types: ["digital"], title: "Digital", intro: "Instant downloads, available in your account as soon as payment is confirmed." },
  ];

  let config = { openHour: 8, closeHour: 20, deliveryFee: 500 };

  function media(p) {
    return h("div", { class: "product-media" },
      p.image
        ? h("img", { src: p.image, alt: p.name, loading: "lazy" })
        : h("div", { class: "product-placeholder", "aria-hidden": "true", text: "MF" }),
      h("span", { class: "product-badge", text: MF.typeLabel[p.type] }));
  }

  function priceBlock(p) {
    if (p.type === "package") {
      return h("div", { class: "price" }, kes(p.price),
        p.deposit ? h("small", { text: `Book now with a ${kes(p.deposit)} deposit` }) : null);
    }
    if (p.type === "rental") return h("div", { class: "price" }, `${kes(p.price)} `, h("small", { text: "per hour" }));
    return h("div", { class: "price", text: kes(p.price) });
  }

  function card(p) {
    const actions = h("div", { class: "product-actions" });
    if (p.type === "package" || p.type === "rental") {
      actions.append(h("button", {
        class: "button", type: "button",
        text: p.type === "package" ? "Choose a date" : "Book a time",
        onclick: () => openBooking(p),
      }));
    } else if (p.type === "print") {
      const soldOut = p.stock !== null && p.stock <= 0;
      const qty = h("input", { class: "qty-input", type: "number", min: "1", max: String(Math.min(50, p.stock ?? 50)), value: "1", "aria-label": `Quantity of ${p.name}` });
      actions.append(
        qty,
        h("button", {
          class: "button", type: "button", disabled: soldOut, text: soldOut ? "Sold out" : "Add to cart",
          onclick: () => {
            const n = Math.max(1, Math.min(50, Number.parseInt(qty.value, 10) || 1));
            MF.cart.add({ productId: p.id, type: p.type, name: p.name, price: p.price, qty: n });
            MF.toast(`Added ${n} × ${p.name} to your cart`);
          },
        }));
      if (p.stock !== null && p.stock > 0 && p.stock <= 5) actions.append(h("span", { class: "stock-note", text: `Only ${p.stock} left` }));
    } else {
      const inCart = () => MF.cart.get().some((i) => i.productId === p.id);
      const btn = h("button", {
        class: "button", type: "button", text: inCart() ? "In your cart" : "Add to cart", disabled: inCart(),
        onclick: () => {
          MF.cart.add({ productId: p.id, type: p.type, name: p.name, price: p.price, qty: 1 });
          btn.textContent = "In your cart";
          btn.disabled = true;
          MF.toast(`Added ${p.name} to your cart`);
        },
      });
      actions.append(btn);
    }
    return h("article", { class: "product-card" },
      media(p),
      h("div", { class: "product-body" },
        h("h3", { text: p.name }),
        h("p", { text: p.description }),
        priceBlock(p),
        actions));
  }

  function render(products) {
    sectionsEl.replaceChildren();
    for (const s of SECTIONS) {
      const list = products.filter((p) => s.types.includes(p.type));
      if (!list.length) continue;
      sectionsEl.append(h("section", { class: "shop-section", id: s.id, "aria-labelledby": `${s.id}-title` },
        h("h2", { id: `${s.id}-title`, text: s.title }),
        h("p", { class: "section-intro", text: s.intro }),
        h("div", { class: "product-grid" }, list.map(card))));
    }
    if (!sectionsEl.children.length) sectionsEl.append(h("p", { class: "empty-state", text: "Nothing is for sale right now. Please check back soon." }));
    if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
  }

  // ---------- booking dialog ----------
  const dialog = document.getElementById("booking-dialog");
  const calGrid = document.getElementById("cal-grid");
  const calTitle = document.getElementById("cal-title");
  const prevBtn = document.getElementById("cal-prev");
  const nextBtn = document.getElementById("cal-next");
  const timeRow = document.getElementById("time-row");
  const startSel = document.getElementById("start-hour");
  const hoursSel = document.getElementById("hours");
  const summary = document.getElementById("booking-summary");
  const addBtn = document.getElementById("booking-add");
  const state = { product: null, month: "", date: "", free: [] };

  const monthName = (m) => new Date(`${m}-01T12:00:00`).toLocaleDateString("en-KE", { month: "long", year: "numeric" });
  const shiftMonth = (m, n) => {
    const [y, mo] = m.split("-").map(Number);
    const d = new Date(Date.UTC(y, mo - 1 + n, 1));
    return d.toISOString().slice(0, 7);
  };
  const todayMonth = () => (config.today || new Date().toISOString().slice(0, 10)).slice(0, 7);

  function openBooking(p) {
    Object.assign(state, { product: p, month: todayMonth(), date: "", free: [] });
    document.getElementById("booking-title").textContent = p.name;
    document.getElementById("booking-sub").textContent = p.type === "package"
      ? `${kes(p.price)}${p.deposit ? ` · ${kes(p.deposit)} deposit to book` : ""}`
      : `${kes(p.price)} per hour · open ${hour(config.openHour)}–${hour(config.closeHour)}`;
    timeRow.hidden = true;
    summary.hidden = true;
    addBtn.disabled = true;
    dialog.showModal();
    loadMonth();
  }

  /** Hours of this rental already in the cart for a date. */
  function cartHours(productId, date) {
    const taken = new Set();
    for (const i of MF.cart.get()) {
      if (i.productId === productId && i.date === date && i.startHour !== undefined) {
        for (let x = i.startHour; x < i.startHour + i.hours; x++) taken.add(x);
      }
    }
    return taken;
  }

  async function loadMonth() {
    const { product, month } = state;
    calTitle.textContent = monthName(month);
    prevBtn.disabled = month <= todayMonth();
    nextBtn.disabled = month >= shiftMonth(todayMonth(), 23);
    calGrid.replaceChildren(...["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => h("div", { class: "cal-dow", text: d })));
    let days;
    try {
      days = (await MF.api(`/api/availability?product=${product.id}&month=${month}`)).days;
    } catch (err) {
      calGrid.append(h("p", { class: "small-muted", style: "grid-column:1/-1", text: err.message }));
      return;
    }
    if (state.month !== month || state.product !== product) return; // user moved on
    const first = new Date(`${month}-01T12:00:00`).getDay(); // 0 = Sunday
    const offset = (first + 6) % 7;
    for (let i = 0; i < offset; i++) calGrid.append(h("div"));
    const cartDates = product.type === "package"
      ? MF.cart.get().filter((i) => i.productId === product.id).map((i) => i.date) : [];
    for (const [date, status] of Object.entries(days)) {
      const blocked = status !== "available" || (product.type === "package" && product.dailyCapacity <= cartDates.filter((d) => d === date).length);
      calGrid.append(h("button", {
        class: `cal-day${status === "full" ? " full" : ""}`, type: "button", text: String(Number(date.slice(8))),
        disabled: blocked, "aria-pressed": String(date === state.date),
        "aria-label": `${MF.date(date)}${status === "full" ? ", fully booked" : blocked ? ", unavailable" : ""}`,
        onclick: () => selectDate(date),
      }));
    }
  }

  prevBtn.addEventListener("click", () => { state.month = shiftMonth(state.month, -1); loadMonth(); });
  nextBtn.addEventListener("click", () => { state.month = shiftMonth(state.month, 1); loadMonth(); });

  async function selectDate(date) {
    state.date = date;
    calGrid.querySelectorAll(".cal-day").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.textContent) === Number(date.slice(8)))));
    const p = state.product;
    if (p.type === "package") {
      showSummary(`${MF.date(date)} · ${p.deposit ? `${kes(p.deposit)} deposit now, ${kes(p.price - p.deposit)} later` : kes(p.price)}`);
      addBtn.disabled = false;
      return;
    }
    addBtn.disabled = true;
    timeRow.hidden = false;
    startSel.replaceChildren(h("option", { text: "Loading…" }));
    hoursSel.replaceChildren();
    try {
      const day = await MF.api(`/api/availability?product=${p.id}&date=${date}`);
      const inCart = cartHours(p.id, date);
      state.free = day.free.filter((x) => !inCart.has(x));
    } catch (err) {
      showSummary(err.message);
      return;
    }
    if (!state.free.length) {
      startSel.replaceChildren(h("option", { text: "No free times" }));
      showSummary("This day is fully booked. Please choose another date.");
      return;
    }
    startSel.replaceChildren(...state.free.map((x) => h("option", { value: String(x), text: hour(x) })));
    fillHours();
  }

  function fillHours() {
    const start = Number(startSel.value);
    let max = 0;
    while (state.free.includes(start + max)) max++;
    hoursSel.replaceChildren(...Array.from({ length: max }, (_, i) => h("option", { value: String(i + 1), text: `${i + 1} hour${i ? "s" : ""}` })));
    updateRentalSummary();
  }

  function updateRentalSummary() {
    const start = Number(startSel.value);
    const hrs = Number(hoursSel.value);
    if (!hrs) return;
    showSummary(`${MF.date(state.date)} · ${hour(start)}–${hour(start + hrs)} · ${kes(state.product.price * hrs)}`);
    addBtn.disabled = false;
  }

  startSel.addEventListener("change", fillHours);
  hoursSel.addEventListener("change", updateRentalSummary);

  function showSummary(text) {
    summary.textContent = text;
    summary.hidden = false;
  }

  addBtn.addEventListener("click", () => {
    const p = state.product;
    const item = { productId: p.id, type: p.type, name: p.name, price: p.price, deposit: p.deposit, qty: 1, date: state.date };
    if (p.type === "rental") {
      item.startHour = Number(startSel.value);
      item.hours = Number(hoursSel.value);
    }
    MF.cart.add(item);
    dialog.close();
    MF.toast(`${p.name} added to your cart`);
  });

  // ---------- start ----------
  (async () => {
    config = (await MF.showModeBanner()) || config;
    try {
      const { products } = await MF.api("/api/products");
      render(products);
    } catch (err) {
      sectionsEl.replaceChildren();
      errorEl.textContent = err.status ? err.message : "The shop needs the server running. Start it with \"npm start\" and open http://localhost:3000/shop.";
      errorEl.hidden = false;
    }
  })();
})();
