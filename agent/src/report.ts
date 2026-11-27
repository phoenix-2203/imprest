import type { DatabaseSync } from "node:sqlite";
import type { Business } from "./db.js";

export type BookLine = {
  id: number;
  paid_at: number;
  staff: string;
  category: string;
  purpose: string;
  amount: number;
  status: string;
  receipt_amount: number | null;
  retired_at: number | null;
  pay_tx: string | null;
  retire_tx: string | null;
};

export type Book = {
  business: string;
  month: string;
  lines: BookLine[];
  totals: { advanced: number; spent: number; changeDue: number; unretired: number; unretiredCount: number };
  byCategory: Record<string, number>;
  byStaff: Record<string, number>;
};

/** The month's petty cash book: every advance, what the receipts support, and what's still open. */
export function buildBook(db: DatabaseSync, b: Business, month: string): Book {
  const start = Date.parse(`${month}-01T00:00:00Z`) / 1000;
  const end = new Date(start * 1000);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lines = db
    .prepare(
      `SELECT r.id, r.paid_at, s.name AS staff, r.category, r.purpose, r.amount, r.status, r.receipt_amount, r.retired_at, r.pay_tx, r.retire_tx
       FROM requests r JOIN staff s ON s.id = r.staff_id
       WHERE r.business_id = ? AND r.paid_at >= ? AND r.paid_at < ? AND r.status IN ('paid','retired')
       ORDER BY r.paid_at`,
    )
    .all(b.id, start, end.getTime() / 1000) as BookLine[];
  const totals = { advanced: 0, spent: 0, changeDue: 0, unretired: 0, unretiredCount: 0 };
  const byCategory: Record<string, number> = {};
  const byStaff: Record<string, number> = {};
  for (const l of lines) {
    totals.advanced += l.amount;
    if (l.status === "retired") {
      const spent = l.receipt_amount ?? 0;
      totals.spent += spent;
      totals.changeDue += l.amount - spent;
      byCategory[l.category] = (byCategory[l.category] ?? 0) + spent;
      byStaff[l.staff] = (byStaff[l.staff] ?? 0) + spent;
    } else {
      totals.unretired += l.amount;
      totals.unretiredCount += 1;
    }
  }
  return { business: b.name, month, lines, totals, byCategory, byStaff };
}

const day = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : "");
const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function bookCsv(book: Book): string {
  const head = ["date", "staff", "category", "purpose", "advanced_ngn", "receipt_ngn", "change_ngn", "status", "retired_on", "payment_tx", "retirement_tx"];
  const rows = book.lines.map((l) => [
    day(l.paid_at),
    l.staff,
    l.category,
    l.purpose,
    l.amount,
    l.receipt_amount ?? "",
    l.status === "retired" ? l.amount - (l.receipt_amount ?? 0) : "",
    l.status === "retired" ? "retired" : "open",
    day(l.retired_at),
    l.pay_tx ?? "",
    l.retire_tx ?? "",
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const link = (h: string | null, label: string) => (h ? `<a href="https://celoscan.io/tx/${esc(h)}">${label}</a>` : "");

export function bookHtml(book: Book, csvHref: string): string {
  const t = book.totals;
  const rows = book.lines
    .map(
      (l) => `<tr><td>${day(l.paid_at)}</td><td>${esc(l.staff)}</td><td>${esc(l.category)}</td><td>${esc(l.purpose)}</td>
      <td class=n>${naira(l.amount)}</td><td class=n>${l.receipt_amount != null ? naira(l.receipt_amount) : ""}</td>
      <td>${l.status === "retired" ? "Retired" : "<b>Open</b>"}</td><td>${link(l.pay_tx, "paid")} ${link(l.retire_tx, "retired")}</td></tr>`,
    )
    .join("");
  const list = (o: Record<string, number>) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<li>${esc(k)}: ${naira(v)}</li>`)
      .join("") || "<li>None yet</li>";
  return `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>${esc(book.business)} · petty cash book ${esc(book.month)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}h1{font-size:1.4rem;margin:0}
.k{display:flex;gap:1rem;flex-wrap:wrap;margin:1.2rem 0}.k div{border:1px solid #ddd;border-radius:8px;padding:.6rem .9rem}.k b{display:block;font-size:1.2rem}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid #eee;padding:.4rem;text-align:left}.n{text-align:right}a{color:#0a6}
.cols{display:flex;gap:2rem;flex-wrap:wrap}@media print{a{color:inherit}}</style></head><body>
<h1>${esc(book.business)}: petty cash book</h1><p>${esc(book.month)} · every payment and retirement is on Celo and linked below · <a href="${esc(csvHref)}">Download CSV</a></p>
<div class=k><div>Advanced<b>${naira(t.advanced)}</b></div><div>Backed by receipts<b>${naira(t.spent)}</b></div>
<div>Change due back<b>${naira(t.changeDue)}</b></div><div>Still open<b>${naira(t.unretired)}</b>${t.unretiredCount} advance(s)</div></div>
<div class=cols><div><h3>By category</h3><ul>${list(book.byCategory)}</ul></div><div><h3>By staff</h3><ul>${list(book.byStaff)}</ul></div></div>
<table><thead><tr><th>Date</th><th>Staff</th><th>Category</th><th>Purpose</th><th class=n>Advanced</th><th class=n>Receipt</th><th>Status</th><th>Onchain</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`;
}
