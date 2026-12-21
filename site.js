
    document.documentElement.classList.add("js");
WHATSAPP_NUMBER = "254757714989";

    // HEADER: add a background once the page is scrolled.
    const header = document.getElementById("site-header");
    const onScroll = () => header.classList.toggle("scrolled", window.scrollY > 20);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });

    // MOBILE MENU
    const nav = document.getElementById("main-nav");
    const navToggle = document.getElementById("nav-toggle");
    const setMenu = (open) => {
      nav.classList.toggle("open", open);
      navToggle.setAttribute("aria-expanded", String(open));
      navToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    };
    navToggle.addEventListener("click", () => setMenu(!nav.classList.contains("open")));
    nav.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => setMenu(false)));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });

    // SCROLL REVEAL
    const revealItems = document.querySelectorAll(".reveal");
    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
      revealItems.forEach((el) => observer.observe(el));
    } else {
      revealItems.forEach((el) => el.classList.add("is-visible"));
    }

    // PORTFOLIO FILTERS
    const filterButtons = document.querySelectorAll(".filter");
    const workCards = document.querySelectorAll(".work-card");
    const filterStatus = document.getElementById("filter-status");
    filterButtons.forEach((button) => {
      button.addEventListener("click", () => {
        const category = button.dataset.filter;
        filterButtons.forEach((f) => f.setAttribute("aria-pressed", String(f === button)));
        let shown = 0;
        workCards.forEach((card) => {
          const hide = category !== "all" && card.dataset.category !== category;
          card.hidden = hide;
          if (!hide) shown++;
        });
        filterStatus.textContent = `Showing ${shown} ${shown === 1 ? "project" : "projects"}`;
      });
    });

    // FILMS: each play button starts its own video; starting one pauses the others.
    const filmVideos = document.querySelectorAll(".film-feature .video-frame video");
    document.querySelectorAll(".film-feature .video-frame").forEach((frame) => {
      const video = frame.querySelector("video");
      const button = frame.querySelector(".play-button");
      if (!video || !button) return;
      const loadingMessage = frame.querySelector(".video-loading");
      button.addEventListener("click", () => {
        frame.classList.remove("has-error");
        frame.classList.add("is-loading");
        if (loadingMessage) loadingMessage.textContent = "Loading film…";
        video.controls = true;
        video.currentTime = 0;
        video.play().catch(() => {
          frame.classList.remove("is-loading");
          frame.classList.add("has-error");
          if (loadingMessage) loadingMessage.textContent = "Video couldn't load. Press play to try again.";
          video.controls = false;
        });
      });
      video.addEventListener("playing", () => {
        frame.classList.remove("is-loading", "has-error");
        frame.classList.add("is-playing");
      });
      video.addEventListener("error", () => {
        frame.classList.remove("is-loading", "is-playing");
        frame.classList.add("has-error");
        if (loadingMessage) loadingMessage.textContent = "Video couldn't load. Press play to try again.";
        video.controls = false;
      });
      video.addEventListener("play", () => {
        filmVideos.forEach((other) => { if (other !== video) other.pause(); });
      });
    });

    // INQUIRY FORM: validates, then opens WhatsApp with the details filled in.
    document.getElementById("inquiry-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const status = document.getElementById("form-status");
      if (!form.checkValidity()) {
        form.reportValidity();
        status.textContent = "Please fill in the highlighted fields.";
        return;
      }
      const data = new FormData(form);
      const get = (key) => (data.get(key) || "").toString().trim();
      const lines = [
        "Hello Mirrors Focus Studio,",
        "",
        `Name: ${get("name")}`,
        `Email: ${get("email")}`,
        `Service: ${get("service")}`,
        get("date") ? `Date: ${get("date")}` : "",
        "",
        get("message"),
      ].filter((line, i, arr) => !(line === "" && arr[i - 1] === ""));
      const url = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(lines.join("\n"))}`;
      window.open(url, "_blank", "noopener");
      status.textContent = `Thanks, ${get("name")}! WhatsApp is opening with your message. Just press send.`;
      form.reset();
    });

    document.getElementById("year").textContent = new Date().getFullYear();
  