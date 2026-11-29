import { icon } from "./icons";
import { applyGuilloche } from "./guilloche";

const MARK = `<svg viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="imp-mark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1A7A53"/><stop offset="1" stop-color="#0E5A41"/></linearGradient></defs><rect x="1" y="1" width="30" height="30" rx="8" fill="url(#imp-mark)"/><path d="M9 6h14v19.5l-1.75-1.4-1.75 1.4-1.75-1.4-1.75 1.4-1.75-1.4-1.75 1.4-1.75-1.4L9 25.5z" fill="#FFFDF8"/><path d="M11.5 10h9M11.5 13h9M11.5 16h5.5" stroke="#0E5A41" stroke-width="1.3" stroke-linecap="round"/><rect x="15.2" y="17.9" width="6" height="2.6" rx="1" fill="#F3EA6A"/><path d="M11.5 21.6h9.5M11.5 23h9.5" stroke="#0E5A41" stroke-width=".8"/></svg>`;

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};

function paintToggle(btn: HTMLButtonElement) {
  const dark = isDark();
  btn.innerHTML = icon(dark ? "sun" : "moon");
  btn.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
  btn.title = btn.getAttribute("aria-label")!;
}

/** Site header with the logo, nav and theme toggle. `active` is the current path. */
export function chrome(active: string, opts: { nav?: boolean; footer?: boolean } = {}) {
  const links: [string, string, boolean][] = [
    ["/#fiddle", "Try to fiddle it", true],
    ["/owner.html", "For owners", false],
    ["/proof.html", "Proof", false],
  ];
  const header = document.createElement("header");
  header.className = "imp-header";
  header.innerHTML = `<a class="imp-skip" href="#main">Skip to content</a>
  <div class="imp-wrap imp-header__row">
    <a class="imp-logo" href="/" aria-label="Imprest home">${MARK}<span>Imprest</span></a>
    ${opts.nav === false ? '<span style="margin-left:auto"></span>' : `<nav class="imp-nav" aria-label="Main">${links
      .map(([h, l, opt]) => `<a href="${h}"${opt ? ' class="imp-nav__opt"' : ""}${active === h ? ' aria-current="page"' : ""}>${l}</a>`)
      .join("")}</nav>`}
    <button type="button" class="imp-theme"></button>
  </div>`;
  document.body.prepend(header);
  const btn = header.querySelector<HTMLButtonElement>(".imp-theme")!;
  paintToggle(btn);
  btn.addEventListener("click", () => {
    const next = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("imprest.theme", next);
    } catch {}
    paintToggle(btn);
    applyGuilloche();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    paintToggle(btn);
    applyGuilloche();
  });
  applyGuilloche();

  if (opts.footer !== false) {
    const footer = document.createElement("footer");
    footer.className = "imp-footer";
    footer.innerHTML = `<div class="imp-wrap imp-footer__row">
      <p style="margin:0">Imprest · petty cash that keeps its own books · built on Celo</p>
      <nav aria-label="Footer">
        <a href="/proof.html">Every transaction</a>
        <a href="https://github.com/phoenix-2203/imprest" target="_blank" rel="noopener">GitHub</a>
        <a href="https://github.com/phoenix-2203/imprest/blob/main/LICENSE" target="_blank" rel="noopener">MIT licence</a>
      </nav>
    </div>`;
    document.body.append(footer);
  }
}
