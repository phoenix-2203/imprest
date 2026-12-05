import type { DatabaseSync } from "node:sqlite";
import type { Business } from "./db.js";
import { currency, money } from "./currencies.js";

/**
 * Payout receipts and the full record, for the owner (every member) and for each member (their own).
 * A key is either the owner's token or a member's invite token; nothing else opens these.
 */
export type Viewer = { business: Business; staffId: number | null; owner: boolean };

export function viewerFor(db: DatabaseSync, key: string): Viewer | null {
  const b = db.prepare("SELECT * FROM businesses WHERE owner_token = ?").get(key) as Business | undefined;
  if (b) return { business: b, staffId: null, owner: true };
  const s = db.prepare("SELECT id, business_id FROM staff WHERE invite_token = ?").get(key) as { id: number; business_id: number } | undefined;
  if (!s) return null;
  const sb = db.prepare("SELECT * FROM businesses WHERE id = ?").get(s.business_id) as Business;
  return { business: sb, staffId: s.id, owner: false };
}

export type RecordRow = {
  id: number;
  created_at: number;
  paid_at: number | null;
  retired_at: number | null;
  member: string;
  member_wallet: string;
  purpose: string;
  category: string;
  currency: string | null;
  amount: number;
  usd_cost: number | null;
  status: string;
  receipt_amount: number | null;
  receipt_ref: string | null;
  receipt_reading: string | null;
  receipt_path: string | null;
  pay_tx: string | null;
  convert_tx: string | null;
  retire_tx: string | null;
  note: string | null;
  settle: string | null;
  settle_amount: number | null;
  receipt_claimed: number | null;
  pays_back: number | null;
  paid_back_by: number | null;
  rejections: number | null;
};

export function records(db: DatabaseSync, v: Viewer, id?: number): RecordRow[] {
  const where = ["r.business_id = ?", ...(v.staffId != null ? ["r.staff_id = ?"] : []), ...(id != null ? ["r.id = ?"] : [])].join(" AND ");
  const args = [v.business.id, ...(v.staffId != null ? [v.staffId] : []), ...(id != null ? [id] : [])];
  return db
    .prepare(
      `SELECT r.id, r.created_at, r.paid_at, r.retired_at, s.name AS member, s.wallet AS member_wallet, r.purpose, r.category, r.currency, r.amount, r.usd_cost,
              r.status, r.receipt_amount, r.receipt_ref, r.receipt_reading, r.receipt_path, r.pay_tx, r.convert_tx, r.retire_tx, r.note,
              r.settle, r.settle_amount, r.receipt_claimed, r.pays_back, r.paid_back_by, r.rejections
       FROM requests r JOIN staff s ON s.id = r.staff_id WHERE ${where} ORDER BY r.created_at`,
    )
    .all(...args) as RecordRow[];
}

const cur = (r: RecordRow) => r.currency ?? "cNGN"; // rows from before group rules are naira
/** "3 Dec 2026, 09:45" (UTC) for people; the CSV keeps ISO times. */
const day = (t: number | null) =>
  t ? new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "";
const iso = (t: number | null) => (t ? new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "");
const proofTx = (r: RecordRow) => (r.receipt_ref?.startsWith("tx:") ? r.receipt_ref.slice(3) : null);
/** Change the member owes on this advance (none if the owner forgave it). */
const change = (r: RecordRow) => (r.status === "retired" && r.receipt_amount != null ? (r.settle === "forgiven" ? 0 : Math.round((r.amount - r.receipt_amount) * 100) / 100) : null);
/** How the owner settled it, in words (also a CSV column). */
export function settledText(r: { settle?: string | null; settle_amount?: number | null; paid_back_by?: number | null; pays_back?: number | null; rejections?: number | null; currency?: string | null }): string {
  const m = (n: number | null | undefined) => money(r.currency ?? "cNGN", n ?? 0);
  const parts = [
    r.pays_back ? `pays back the over-spend on advance #${r.pays_back}` : "",
    r.settle === "forgiven" ? `${m(r.settle_amount)} left over, forgiven by the owner` : "",
    r.settle === "owed" ? `${m(r.settle_amount)} left over, owed back by the member (owner's decision)` : "",
    r.settle === "owed_to_member" ? `receipt over the advance, accepted by the owner: ${m(r.settle_amount)} ${r.paid_back_by ? `paid back to the member (#${r.paid_back_by})` : "owed to the member"}` : "",
    r.rejections ? `${r.rejections} receipt${r.rejections > 1 ? "s" : ""} rejected by the owner first` : "",
  ];
  return parts.filter(Boolean).join("; ");
}
const STATUS: Record<string, string> = {
  paid: "Paid · receipt due",
  retired: "Paid · receipt in",
  pending_approval: "Waiting for the owner",
  approved: "Approved",
  review: "Receipt being checked",
  declined: "Declined",
  failed: "Not paid",
};

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Every request so far, one row each, with its transactions on Celo. */
export function recordsCsv(rows: RecordRow[], publicUrl: string, key: string): string {
  const head = [
    "id", "requested_utc", "paid_utc", "member", "member_wallet", "purpose", "category", "currency", "amount", "cost_usdt",
    "status", "proof_amount", "change_owed", "closed_utc", "payment_tx", "retirement_tx", "proof_tx", "receipt_url", "settled",
  ];
  const body = rows.map((r) => [
    r.id, iso(r.created_at), iso(r.paid_at), r.member, r.member_wallet, r.purpose, r.category, currency(cur(r)).name, r.amount,
    r.usd_cost ?? "", STATUS[r.status] ?? r.status, r.receipt_claimed ?? r.receipt_amount ?? "", change(r) ?? "", iso(r.retired_at),
    r.pay_tx ?? "", r.retire_tx ?? "", proofTx(r) ?? "", `${publicUrl}/slip/${key}/${r.id}`, settledText(r),
  ]);
  return [head, ...body].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const tx = (h: string | null, label: string, logs = false) => (h ? `<a href="https://celoscan.io/tx/${esc(h)}${logs ? "#eventlog" : ""}">${esc(label)}</a>` : "");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** One payout's receipt: printable, every claim linked to Celo. */
export function slipHtml(r: RecordRow, v: Viewer, key: string): string {
  const b = v.business;
  const c = cur(r);
  const m = (n: number) => money(c, n);
  const rate = r.usd_cost && c !== "USDT" ? `$1 = ${money(c, Math.round((r.amount / r.usd_cost) * 100) / 100)}` : "";
  const reading = (() => {
    try {
      return r.receipt_reading ? (JSON.parse(r.receipt_reading) as { payee?: string; date?: string; kind?: string }) : null;
    } catch {
      return null;
    }
  })();
  const ch = change(r);
  const row = (k: string, val: string) => (val ? `<tr><th>${k}</th><td>${val}</td></tr>` : "");
  const proof = proofTx(r)
    ? `Paid straight to the seller from ${esc(r.member)}'s wallet · ${tx(proofTx(r), "see the payment")}`
    : r.receipt_path
      ? `Receipt${reading?.payee ? ` from ${esc(reading.payee)}` : ""}${reading?.date ? `, dated ${esc(reading.date)}` : ""}${v.owner ? ` · <a href="/receipt/${esc(key)}/${r.id}">see the photo</a>` : ""}`
      : "";
  return `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Receipt #${r.id} · ${esc(b.name)} · Imprest</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>@font-face{font-family:Geist;src:url(/fonts/geist.woff2) format("woff2");font-weight:100 900}
@font-face{font-family:"Geist Mono";src:url(/fonts/geist-mono.woff2) format("woff2")}
*{box-sizing:border-box}body{font:15px/1.5 Geist,system-ui,sans-serif;color:#0b1f17;background:#f3f6f4;margin:0;padding:2rem 1rem}
.slip{max-width:560px;margin:0 auto;background:#fff;border:1px solid #e3e9e5;border-radius:20px;padding:1.6rem 1.6rem 1.2rem;box-shadow:0 10px 30px rgba(11,31,23,.06)}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;border-bottom:3px double #0b1f17;padding-bottom:.9rem}
small{color:#4a5a53;font:600 11px "Geist Mono",monospace;letter-spacing:.08em;text-transform:uppercase}
h1{margin:.15rem 0 0;font-size:1.35rem;letter-spacing:-.03em}.amt{font-size:2.3rem;font-weight:700;letter-spacing:-.05em;margin:1rem 0 0}
.usd{color:#4a5a53;margin:.1rem 0 1rem}.st{display:inline-block;border:2px solid #0a6b57;color:#0a6b57;border-radius:8px;padding:.15rem .55rem;font:700 12px "Geist Mono",monospace;letter-spacing:.08em;text-transform:uppercase;transform:rotate(-3deg)}
.st.open{border-color:#b45309;color:#b45309}table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:.45rem 0;border-bottom:1px dashed #e3e9e5;vertical-align:top}
th{color:#4a5a53;font-weight:500;width:38%}a{color:#0a6b57}.foot{color:#4a5a53;font-size:12px;margin-top:1rem}
.btn{display:inline-block;background:#0b1f17;color:#fff;border:0;border-radius:999px;padding:.5rem 1rem;font:600 13px Geist,system-ui;cursor:pointer;margin-top:1rem}
@media print{body{background:#fff;padding:0}.slip{box-shadow:none;border:0}.btn{display:none}a{color:inherit}}</style></head><body>
<div class=slip>
<div class=top><div><small>Receipt · #${r.id}</small><h1>${esc(b.name)}</h1></div><span class="st${r.status === "retired" ? "" : " open"}">${esc(STATUS[r.status] ?? r.status)}</span></div>
<p class=amt>${m(r.amount)}</p>
<p class=usd>${r.usd_cost != null && c !== "USDT" ? `Cost the group ${money("USDT", r.usd_cost)}${rate ? ` (rate: ${rate})` : ""}` : c === "USDT" ? "US dollars" : ""}</p>
<table>
${row("To", `${esc(r.member)} · <span style="font-family:'Geist Mono',monospace">${esc(short(r.member_wallet))}</span>`)}
${row("For", `${esc(r.purpose)} <span style="color:#4a5a53">(${esc(r.category)})</span>`)}
${row("Requested", day(r.created_at))}
${row("Paid", r.paid_at ? `${day(r.paid_at)} · ${tx(r.pay_tx, "see the payment")}` : "")}
${reading?.kind === "returned"
  ? row("Spent", `Nothing: not needed after all. ${esc(r.member)} sent the whole ${m(r.amount)} back to the group wallet${r.receipt_ref?.startsWith("tx:") ? ` · ${tx(r.receipt_ref.slice(3), "see the return")}` : ""}`)
  : r.pays_back
    ? row("Spent", `Already spent: this pays back what ${esc(r.member)} paid out of pocket over advance #${r.pays_back}. Paid and closed in the same transaction.`)
    : row("Spent", r.receipt_amount != null ? `${m(r.receipt_claimed ?? r.receipt_amount)}${r.receipt_claimed != null ? ` (the advance covered ${m(r.receipt_amount)})` : ""}${proof ? `<br>${proof}` : ""}` : r.status === "paid" ? "Waiting for the receipt" : r.status === "review" ? "Receipt with the owner" : "")}
${row("Money to give back", reading?.kind === "returned" ? "None: returned in full" : r.settle === "forgiven" ? `None: ${m(r.settle_amount ?? 0)} left over, forgiven by the owner` : r.settle === "owed_to_member" ? `None. The group owes ${esc(r.member)} ${m(r.settle_amount ?? 0)}${r.paid_back_by ? `, paid back (#${r.paid_back_by})` : ""}` : ch != null ? (ch > 0 ? `${m(ch)}${r.settle === "owed" ? " (the owner's decision)" : ""}` : "None") : "")}
${row("Owner's decisions", r.rejections ? `${r.rejections} receipt${r.rejections > 1 ? "s" : ""} rejected before this one was accepted` : r.settle ? "Receipt checked and accepted by the owner" : "")}
${row("Closed", r.retired_at ? `${day(r.retired_at)} · ${tx(r.retire_tx, "see the record", true)}` : "")}
${row("Note", r.note ? esc(r.note) : "")}
</table>
<button class=btn onclick="print()">Print or save as PDF</button>
<p class=foot>Every payment on this receipt is recorded publicly and can't be changed. Issued by Imprest for ${esc(b.name)}.</p>
</div></body></html>`;
}

/** All payouts so far as one printable statement (save as PDF from the print dialog). */
export function statementHtml(rows: RecordRow[], v: Viewer, key: string): string {
  const b = v.business;
  const who = v.owner ? "All members" : rows[0]?.member ?? "";
  const paid = rows.filter((r) => r.paid_at);
  const usd = paid.reduce((n, r) => n + (r.currency ? (r.usd_cost ?? 0) : 0), 0);
  const open = paid.filter((r) => r.status === "paid").length;
  const short2 = (t: number | null) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
  const lines = rows
    .map(
      (r) => `<tr><td>${short2(r.paid_at ?? r.created_at)}</td>${v.owner ? `<td>${esc(r.member)}</td>` : ""}<td>${esc(r.purpose)}</td>
      <td class=n>${money(cur(r), r.amount)}</td><td class=n>${r.currency && r.usd_cost != null ? money("USDT", r.usd_cost) : ""}</td>
      <td>${esc(STATUS[r.status] ?? r.status)}</td><td>${r.pay_tx ? `<a href="/slip/${esc(key)}/${r.id}">receipt</a>` : ""}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Payouts · ${esc(b.name)} · Imprest</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>@font-face{font-family:Geist;src:url(/fonts/geist.woff2) format("woff2");font-weight:100 900}
*{box-sizing:border-box}body{font:14px/1.5 Geist,system-ui,sans-serif;color:#0b1f17;background:#f3f6f4;margin:0;padding:2rem 1rem}
.doc{max-width:900px;margin:0 auto;background:#fff;border:1px solid #e3e9e5;border-radius:20px;padding:1.6rem}
.top{display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap;border-bottom:3px double #0b1f17;padding-bottom:.9rem}
small{color:#4a5a53;font-size:12px;letter-spacing:.06em;text-transform:uppercase;font-weight:600}h1{margin:.15rem 0 0;font-size:1.5rem;letter-spacing:-.03em}
.k{display:flex;gap:2rem;flex-wrap:wrap;margin:1rem 0}.k b{display:block;font-size:1.35rem;letter-spacing:-.03em}.k span{color:#4a5a53;font-size:12px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.5rem .4rem;border-bottom:1px solid #e3e9e5;vertical-align:top}
th{color:#4a5a53;font-size:12px;font-weight:600}.n{text-align:right;white-space:nowrap}a{color:#0a6b57}
.btn{display:inline-block;background:#0b1f17;color:#fff;border:0;border-radius:999px;padding:.5rem 1rem;font:600 13px Geist,system-ui;cursor:pointer;text-decoration:none}
.foot{color:#4a5a53;font-size:12px;margin-top:1rem}@media print{body{background:#fff;padding:0}.doc{border:0}.btn{display:none}a{color:inherit;text-decoration:none}}</style></head><body>
<div class=doc>
<div class=top><div><small>Payout statement · ${esc(who)}</small><h1>${esc(b.name)}</h1></div>
<div><button class=btn onclick="print()">Print or save as PDF</button> <a class=btn href="/records/${esc(key)}.csv" download>Spreadsheet (CSV)</a></div></div>
<div class=k><div><b>${paid.length}</b><span>payouts</span></div>${usd > 0 ? `<div><b>${money("USDT", Math.round(usd * 100) / 100)}</b><span>cost to the group</span></div>` : ""}<div><b>${open}</b><span>receipts still due</span></div></div>
<table><thead><tr><th>Date</th>${v.owner ? "<th>Member</th>" : ""}<th>For</th><th class=n>Amount</th><th class=n>Cost</th><th>Status</th><th></th></tr></thead><tbody>${lines || `<tr><td colspan=7>No payouts yet.</td></tr>`}</tbody></table>
<p class=foot>Printed ${short2(Math.floor(Date.now() / 1000))}. Every payment listed here is recorded publicly and can't be changed. Issued by Imprest for ${esc(b.name)}.</p>
</div></body></html>`;
}
