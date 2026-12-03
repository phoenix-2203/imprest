import { icon } from "./icons";

/** ₦8,000 (kobo only when there are some). */
export const naira = (n: number) => `₦${n.toLocaleString("en-NG", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
/** 12.40 USD₮ */
export const usdt = (n: number, dp = 2) => `${n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })} USD₮`;
/** 0x7e8D…25FC */
export const short = (a: string, head = 6, tail = 4) => (a && a.length > head + tail ? `${a.slice(0, head)}…${a.slice(-tail)}` : a ?? "");
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const scan = {
  tx: (h: string) => `https://celoscan.io/tx/${h}`,
  addr: (a: string) => `https://celoscan.io/address/${a}`,
};
/** A Celoscan link with the short hash as its text. */
/** A Celoscan link to a transaction; `logs` opens its Logs tab, where events like Retired are (nothing moves in those). */
export const txA = (h?: string | null, label?: string, logs = false) =>
  h ? `<a class="imp-mono" href="${scan.tx(h)}${logs ? "#eventlog" : ""}" target="_blank" rel="noopener">${esc(label ?? short(h))}<span class="imp-sr"> (opens Celoscan)</span></a>` : "";
export const addrA = (a?: string | null, label?: string) =>
  a ? `<a class="imp-mono" href="${scan.addr(a)}" target="_blank" rel="noopener">${esc(label ?? short(a))}<span class="imp-sr"> (opens Celoscan)</span></a>` : "";

/** A copy button; wire them all with bindCopy(). */
export const copyBtn = (text: string, label = "Copy") =>
  `<button type="button" class="imp-copy" data-copy="${esc(text)}">${icon("copy")}<span>${esc(label)}</span></button>`;

export function bindCopy(root: ParentNode = document) {
  root.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) => {
    if (b.dataset.bound) return;
    b.dataset.bound = "1";
    b.addEventListener("click", async () => {
      const span = b.querySelector("span");
      const was = span?.textContent ?? b.textContent;
      try {
        await navigator.clipboard.writeText(b.dataset.copy!);
        b.dataset.done = "";
        if (span) span.textContent = "Copied";
        else b.textContent = "Copied";
      } catch {
        if (span) span.textContent = "Press and hold to copy";
      }
      setTimeout(() => {
        delete b.dataset.done;
        if (span) span.textContent = was;
        else b.textContent = was;
      }, 1600);
    });
  });
}

export const day = (unix?: number | null) =>
  unix ? new Date(unix * 1000).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "";
export const dayTime = (unix?: number | null) =>
  unix ? new Date(unix * 1000).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
export const daysSince = (unix?: number | null) => (unix ? Math.max(0, Math.floor((Date.now() / 1000 - unix) / 86400)) : 0);

/** A ledger detail starts with its amount in any payout currency: "₦8000 …", "R$120 …", "$40 …", "Rp250,000 …". */
export const AMOUNT_RE = /^(COL\$|AR\$|MX\$|R\$|Rp|\$|₦)\s?([\d,.]+)/;
export const amountIn = (detail: string | null): { prefix: string; n: number } | null => {
  const m = (detail ?? "").match(AMOUNT_RE);
  return m ? { prefix: m[1], n: Number(m[2].replace(/,/g, "")) } : null;
};
/** Totals per currency, biggest first: "₦12,000 · R$120 · $40". */
export const sumsByCurrency = (details: (string | null)[]) => {
  const sums = new Map<string, number>();
  for (const d of details) {
    const a = amountIn(d);
    if (a) sums.set(a.prefix, (sums.get(a.prefix) ?? 0) + a.n);
  }
  return [...sums].map(([p, n]) => `${p}${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`).join(" · ") || "0";
};
