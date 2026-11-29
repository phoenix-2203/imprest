export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Numbers tick up to their value: <span data-count="8000" data-fmt="naira">. */
export function countUp(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => {
    const end = Number(el.dataset.count);
    const fmt = (n: number) => (el.dataset.fmt === "naira" ? `₦${Math.round(n).toLocaleString("en-NG")}` : Math.round(n).toLocaleString("en-NG"));
    if (reduced() || !Number.isFinite(end) || end === 0) return void (el.textContent = fmt(end || 0));
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 650);
      el.textContent = fmt(end * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/** Runs fn once when el scrolls into view (straight away without IntersectionObserver). */
export function whenSeen(el: Element, fn: () => void) {
  if (!("IntersectionObserver" in window)) return fn();
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) {
      io.disconnect();
      fn();
    }
  }, { rootMargin: "0px 0px -15% 0px" });
  io.observe(el);
}
