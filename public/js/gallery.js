(() => {
  "use strict";

  const photos = Array.from(document.querySelectorAll(
    ".contact-sheet img, .portfolio-grid .work-image img, .birthday-grid img",
  ));
  const viewer = document.getElementById("photo-viewer");
  const image = document.getElementById("photo-viewer-image");
  const caption = document.getElementById("photo-viewer-caption");
  const count = document.getElementById("photo-viewer-count");
  const previous = document.getElementById("photo-viewer-previous");
  const next = document.getElementById("photo-viewer-next");
  const close = document.getElementById("photo-viewer-close");
  if (!photos.length || !viewer || !image || !caption || !count || !previous || !next || !close) return;

  let currentIndex = 0;
  let returnFocus = null;

  function showPhoto(index) {
    currentIndex = (index + photos.length) % photos.length;
    const photo = photos[currentIndex];
    image.src = photo.currentSrc || photo.src;
    image.alt = photo.alt;
    caption.textContent = photo.alt;
    count.textContent = `${currentIndex + 1} / ${photos.length}`;
  }

  function openPhoto(photo) {
    returnFocus = photo;
    showPhoto(photos.indexOf(photo));
    viewer.showModal();
    close.focus();
  }

  photos.forEach((photo) => {
    photo.tabIndex = 0;
    photo.setAttribute("role", "button");
    photo.setAttribute("aria-haspopup", "dialog");
    photo.setAttribute("aria-label", `View photo: ${photo.alt || "studio photo"}`);
    photo.addEventListener("click", () => openPhoto(photo));
    photo.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openPhoto(photo);
      }
    });
  });

  previous.addEventListener("click", () => showPhoto(currentIndex - 1));
  next.addEventListener("click", () => showPhoto(currentIndex + 1));
  close.addEventListener("click", () => viewer.close());
  viewer.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      showPhoto(currentIndex - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      showPhoto(currentIndex + 1);
    }
  });
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
  viewer.addEventListener("close", () => {
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
    returnFocus = null;
  });
})();
