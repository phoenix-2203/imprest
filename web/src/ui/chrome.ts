import { icon } from "./icons";
import { applyGuilloche } from "./guilloche";

const MARK = `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="imp-mark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2EE59D"/><stop offset=".55" stop-color="#00B39B"/><stop offset="1" stop-color="#0A6B57"/></linearGradient></defs><rect class="imp-mark__tile" x="4" y="4" width="56" height="56" rx="18" fill="#0B1F17"/><circle cx="32" cy="19" r="6.5" fill="url(#imp-mark)"/><rect x="26" y="29" width="12" height="22" rx="6" fill="url(#imp-mark)"/></svg>`;

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t === "dark"; // light is the default; dark only when chosen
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
  applyGuilloche();

  if (opts.footer !== false) {
    const footer = document.createElement("footer");
    footer.className = "imp-footer";
    footer.innerHTML = `<div class="imp-wrap imp-footer__row">
      <p style="margin:0">Imprest · one dollar float, every member paid in their own money · built on Celo</p>
      <nav aria-label="Footer">
        <a href="/proof.html">Every transaction</a>
        <a href="https://github.com/phoenix-2203/imprest" target="_blank" rel="noopener">GitHub</a>
        <a href="https://github.com/phoenix-2203/imprest/blob/main/LICENSE" target="_blank" rel="noopener">MIT licence</a>
      </nav>
    </div>`;
    document.body.append(footer);
  }
}
