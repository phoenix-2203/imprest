let region: HTMLElement | null = null;

/** A short message announced to screen readers; it disappears after a few seconds. */
export function toast(text: string, bad = false) {
  if (!region) {
    region = document.createElement("div");
    region.className = "imp-toasts";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    document.body.append(region);
  }
  const t = document.createElement("div");
  t.className = `imp-toast${bad ? " imp-toast--bad" : ""}`;
  t.textContent = text;
  region.append(t);
  setTimeout(() => t.remove(), bad ? 6000 : 3500);
}
