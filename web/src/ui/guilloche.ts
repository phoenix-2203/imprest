/**
 * The banknote security pattern: a few hypotrochoids drawn as one SVG and used as a faint background.
 * Generated once, in the page's ink colour, and handed to CSS as --guilloche.
 */
export function guilloche(): string {
  const W = 520, cx = W / 2, cy = W / 2;
  const paths: string[] = [];
  const curves = [
    { R: 190, r: 57, d: 120 },
    { R: 170, r: 51, d: 96 },
    { R: 214, r: 79, d: 70 },
  ];
  for (const { R, r, d } of curves) {
    let s = "";
    for (let i = 0; i <= 1400; i++) {
      const t = (i / 1400) * Math.PI * 2 * (r / gcd(R, r));
      const x = cx + (R - r) * Math.cos(t) + d * Math.cos(((R - r) / r) * t);
      const y = cy + (R - r) * Math.sin(t) - d * Math.sin(((R - r) / r) * t);
      s += `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    paths.push(`<path d="${s}"/>`);
  }
  const ink = getComputedStyle(document.documentElement).getPropertyValue("--guilloche-ink").trim() || "14 90 65";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}" fill="none" stroke="rgb(${ink})" stroke-width=".6">${paths.join("")}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}
export function applyGuilloche() {
  document.documentElement.style.setProperty("--guilloche", guilloche());
}
