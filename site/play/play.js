// Shared by the playground pages: after three quiet minutes, go back to the playground's home page, so the
// gala kiosk resets itself for the next visitor. Navi's own clicks, typing and scrolling count as
// activity (they fire the same events). Add ?stay to a page's address to turn this off.
(() => {
  // Long enough for a visitor reading Navi's reply or typing in its panel, which the page doesn't see.
  const QUIET_MS = 180_000;
  const home = document.body.dataset.home;
  if (!home || new URLSearchParams(location.search).has("stay")) return;
  let timer = 0;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => location.assign(home), QUIET_MS);
  };
  for (const type of ["pointerdown", "keydown", "input", "click", "scroll", "focusin"]) {
    addEventListener(type, reset, { capture: true, passive: true });
  }
  reset();
})();

/** A short message at the bottom of the page ("Message sent"), read out by screen readers too. */
function toast(text) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  el.textContent = text;
  el.dataset.shown = "true";
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.dataset.shown = "false"), 3200);
}
