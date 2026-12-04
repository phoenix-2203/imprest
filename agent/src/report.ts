import type { DatabaseSync } from "node:sqlite";
import type { Business } from "./db.js";
import { money } from "./currencies.js";
import { settledText } from "./slip.js";

export type BookLine = {
  id: number;
  paid_at: number;
  staff: string;
  category: string;
  purpose: string;
  amount: number;
  currency: string | null; // the advance's own currency (null: naira, v1)
  usd_cost: number | null; // what it cost the float in USD₮ (v2)
  status: string;
  receipt_amount: number | null;
  retired_at: number | null;
  pay_tx: string | null;
  retire_tx: string | null;
  settle: string | null;
  settle_amount: number | null;
  receipt_claimed: number | null;
  pays_back: number | null;
  paid_back_by: number | null;
  rejections: number | null;
};

export type Book = {
  business: string;
  /** v2 teams total in USD₮ (each advance's cost); v1 stores in naira. */
  usd: boolean;
  month: string;
  lines: BookLine[];
  totals: { advanced: number; spent: number; changeDue: number; forgiven: number; owedToMembers: number; unretired: number; unretiredCount: number };
  byCategory: Record<string, number>;
  byStaff: Record<string, number>;
};

/** The month's spending book: every advance, what the proofs support, and what's still open. */
export function buildBook(db: DatabaseSync, b: Business, month: string): Book {
  const start = Date.parse(`${month}-01T00:00:00Z`) / 1000;
  const end = new Date(start * 1000);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lines = db
    .prepare(
      `SELECT r.id, r.paid_at, s.name AS staff, r.category, r.purpose, r.amount, r.currency, r.usd_cost, r.status, r.receipt_amount, r.retired_at, r.pay_tx, r.retire_tx,
              r.settle, r.settle_amount, r.receipt_claimed, r.pays_back, r.paid_back_by, r.rejections
       FROM requests r JOIN staff s ON s.id = r.staff_id
       WHERE r.business_id = ? AND r.paid_at >= ? AND r.paid_at < ? AND r.status IN ('paid','retired') AND r.currency IS ${b.version === 2 ? "NOT NULL" : "NULL"}
       ORDER BY r.paid_at`,
    )
    .all(b.id, start, end.getTime() / 1000) as BookLine[];
  const totals = { advanced: 0, spent: 0, changeDue: 0, forgiven: 0, owedToMembers: 0, unretired: 0, unretiredCount: 0 };
  const byCategory: Record<string, number> = {};
  const byStaff: Record<string, number> = {};
  const usd = b.version === 2;
  // In a team's book every total is in dollars: an advance's share of its USD₮ cost.
  const val = (l: BookLine, n: number) => (usd ? ((l.usd_cost ?? 0) * n) / (l.amount || 1) : n);
  for (const l of lines) {
    totals.advanced += val(l, l.amount);
    if (l.status === "retired") {
      const spent = val(l, l.receipt_amount ?? 0);
      totals.spent += spent;
      // Change the owner forgave isn't due back; it's shown on its own so nothing disappears from the book.
      const left = val(l, l.amount) - spent;
      if (l.settle === "forgiven") totals.forgiven += left;
      else totals.changeDue += left;
      if (l.settle === "owed_to_member" && !l.paid_back_by) totals.owedToMembers += val(l, l.settle_amount ?? 0);
      byCategory[l.category] = (byCategory[l.category] ?? 0) + spent;
      byStaff[l.staff] = (byStaff[l.staff] ?? 0) + spent;
    } else {
      totals.unretired += val(l, l.amount);
      totals.unretiredCount += 1;
    }
  }
  return { business: b.name, usd, month, lines, totals, byCategory, byStaff };
}

const day = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : "");
const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function bookCsv(book: Book): string {
  const head = book.usd
    ? ["date", "member", "category", "purpose", "currency", "advanced", "receipt", "change", "status", "retired_on", "payment_tx", "retirement_tx", "cost_usdt", "settled"]
    : ["date", "staff", "category", "purpose", "advanced_ngn", "receipt_ngn", "change_ngn", "status", "retired_on", "payment_tx", "retirement_tx", "settled"];
  const rows = book.lines.map((l) => [
    day(l.paid_at),
    l.staff,
    l.category,
    l.purpose,
    ...(book.usd ? [l.currency ?? ""] : []),
    l.amount,
    l.receipt_claimed ?? l.receipt_amount ?? "",
    l.status === "retired" ? (l.settle === "forgiven" ? 0 : l.amount - (l.receipt_amount ?? 0)) : "",
    l.status === "retired" ? "retired" : "open",
    day(l.retired_at),
    l.pay_tx ?? "",
    l.retire_tx ?? "",
    ...(book.usd ? [l.usd_cost ?? ""] : []),
    settledText(l),
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const link = (h: string | null, label: string) => (h ? `<a href="https://celoscan.io/tx/${esc(h)}">${label}</a>` : "");

export function bookHtml(book: Book, csvHref: string): string {
  const t = book.totals;
  const total = (n: number) => money(book.usd ? "USDT" : "cNGN", Math.round(n * 100) / 100);
  const own = (l: BookLine, n: number) => money(l.currency ?? "cNGN", n);
  const rows = book.lines
    .map(
      (l) => `<tr><td>${day(l.paid_at)}</td><td>${esc(l.staff)}</td><td>${esc(l.category)}</td><td>${esc(l.purpose)}</td>
      <td class=n>${own(l, l.amount)}${book.usd && l.currency !== "USDT" && l.usd_cost != null ? `<br><small style="color:#4a5a53">${total(l.usd_cost)}</small>` : ""}</td><td class=n>${l.receipt_amount != null ? own(l, l.receipt_claimed ?? l.receipt_amount) : ""}</td>
      <td>${l.status === "retired" ? "Retired" : "<b>Open</b>"}${settledText(l) ? `<br><small style="color:#4a5a53">${esc(settledText(l))}</small>` : ""}</td><td>${link(l.pay_tx, "paid")} ${link(l.retire_tx, "retired")}</td></tr>`,
    )
    .join("");
  const list = (o: Record<string, number>) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<li>${esc(k)}: ${total(v)}</li>`)
      .join("") || "<li>None yet</li>";
  return `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>${esc(book.business)} · spending book ${esc(book.month)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossorigin>
<style>@font-face{font-family:Geist;src:url(/fonts/geist.woff2) format("woff2");font-weight:100 900}
@font-face{font-family:"Geist Mono";src:url(/fonts/geist-mono.woff2) format("woff2")}
*{box-sizing:border-box}body{font:15px/1.5 Geist,system-ui,sans-serif;max-width:1000px;margin:0 auto;padding:2rem 1.25rem 4rem;color:#0b1f17;background:#fbfcfa}
.lh{display:flex;justify-content:space-between;align-items:flex-end;gap:1rem;flex-wrap:wrap;padding-bottom:1rem;border-bottom:3px double #0b1f17}
.lh small{display:block;color:#4a5a53;font:600 12px "Geist Mono",monospace;letter-spacing:.08em;text-transform:uppercase}
h1{font-size:2rem;letter-spacing:-.045em;margin:.2rem 0 0}h3{letter-spacing:-.02em;margin:.2rem 0 .4rem}
.k{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.75rem;margin:1.25rem 0}
.k div{background:#fff;border:1px solid #e3e9e5;border-radius:16px;padding:.8rem 1rem;color:#4a5a53;font-size:13px}
.k div:first-child{background:linear-gradient(135deg,#ff8a4c,#ff5e3a 45%,#c2337a);color:#fff;border:0}
.k b{display:block;font-size:1.5rem;letter-spacing:-.04em;color:inherit}.k div:not(:first-child) b{color:#0b1f17}
table{border-collapse:collapse;width:100%;font-size:14px;background:#fff;border:1px solid #e3e9e5;border-radius:16px;overflow:hidden}
td,th{border-bottom:1px solid #e3e9e5;padding:.55rem .7rem;text-align:left;font-variant-numeric:tabular-nums}
th{font:600 11px "Geist Mono",monospace;letter-spacing:.06em;text-transform:uppercase;color:#4a5a53}
.n{text-align:right}a{color:#0a6b57}.cols{display:flex;gap:2.5rem;flex-wrap:wrap;margin-bottom:1rem}.cols ul{padding-left:1.1rem;margin:0}
.btn{display:inline-block;background:#0b1f17;color:#fff;border-radius:999px;padding:.45rem .9rem;text-decoration:none;font-weight:600;font-size:13px}
@media print{@page{size:A4;margin:14mm}body{background:#fff;padding:0;max-width:none;font-size:11px}.btn{display:none}a{color:inherit;text-decoration:none}
.k div:first-child{background:#fff;color:#0b1f17;border:1px solid #0b1f17}table{border-radius:0}tr{break-inside:avoid}}</style></head><body>
<div class=lh><div><small>Spending book · ${esc(book.month)}</small><h1>${esc(book.business)}</h1></div><div><a class=btn href="${esc(csvHref)}">Download CSV</a> <button type=button class=btn onclick="print()" style="border:0;cursor:pointer;font:inherit;font-weight:600;font-size:13px">Print</button></div></div>
<p style="color:#4a5a53">Every payment and retirement is on Celo and linked below. Kept by Imprest.</p>
<div class=k><div>Advanced<b>${total(t.advanced)}</b></div><div>Backed by proof<b>${total(t.spent)}</b></div>
<div>Change due back<b>${total(t.changeDue)}</b>${t.forgiven > 0 ? `${total(t.forgiven)} forgiven by the owner` : ""}</div>${t.owedToMembers > 0 ? `<div>Owed to members<b>${total(t.owedToMembers)}</b>over-spends to pay back</div>` : ""}<div>Still open<b>${total(t.unretired)}</b>${t.unretiredCount} advance(s)</div></div>
<div class=cols><div><h3>By category</h3><ul>${list(book.byCategory)}</ul></div><div><h3>By ${book.usd ? "member" : "staff"}</h3><ul>${list(book.byStaff)}</ul></div></div>
<table><thead><tr><th>Date</th><th>${book.usd ? "Member" : "Staff"}</th><th>Category</th><th>Purpose</th><th class=n>Advanced</th><th class=n>Receipt</th><th>Status</th><th>Onchain</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`;
}
