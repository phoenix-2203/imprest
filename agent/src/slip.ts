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
};

export function records(db: DatabaseSync, v: Viewer, id?: number): RecordRow[] {
  const where = ["r.business_id = ?", ...(v.staffId != null ? ["r.staff_id = ?"] : []), ...(id != null ? ["r.id = ?"] : [])].join(" AND ");
  const args = [v.business.id, ...(v.staffId != null ? [v.staffId] : []), ...(id != null ? [id] : [])];
  return db
    .prepare(
      `SELECT r.id, r.created_at, r.paid_at, r.retired_at, s.name AS member, s.wallet AS member_wallet, r.purpose, r.category, r.currency, r.amount, r.usd_cost,
              r.status, r.receipt_amount, r.receipt_ref, r.receipt_reading, r.receipt_path, r.pay_tx, r.convert_tx, r.retire_tx, r.note
       FROM requests r JOIN staff s ON s.id = r.staff_id WHERE ${where} ORDER BY r.created_at`,
    )
    .all(...args) as RecordRow[];
}

const cur = (r: RecordRow) => r.currency ?? "cNGN"; // rows from before team rules are naira
const iso = (t: number | null) => (t ? new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "");
const proofTx = (r: RecordRow) => (r.receipt_ref?.startsWith("tx:") ? r.receipt_ref.slice(3) : null);
const change = (r: RecordRow) => (r.status === "retired" && r.receipt_amount != null ? Math.round((r.amount - r.receipt_amount) * 100) / 100 : null);
const STATUS: Record<string, string> = {
  paid: "Paid · waiting for proof",
  retired: "Closed with proof",
  pending_approval: "Waiting for the owner",
  approved: "Approved",
  review: "Proof under review",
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
    "status", "proof_amount", "change_owed", "closed_utc", "payment_tx", "retirement_tx", "proof_tx", "receipt_url",
  ];
  const body = rows.map((r) => [
    r.id, iso(r.created_at), iso(r.paid_at), r.member, r.member_wallet, r.purpose, r.category, currency(cur(r)).name, r.amount,
    r.usd_cost ?? "", STATUS[r.status] ?? r.status, r.receipt_amount ?? "", change(r) ?? "", iso(r.retired_at),
    r.pay_tx ?? "", r.retire_tx ?? "", proofTx(r) ?? "", `${publicUrl}/slip/${key}/${r.id}`,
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
  const rate = r.usd_cost && c !== "USDT" ? `$1 ≈ ${money(c, Math.round((r.amount / r.usd_cost) * 100) / 100)}` : "";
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
    ? `Paid the vendor on Celo: ${tx(proofTx(r), short(proofTx(r)!))}${reading?.payee ? ` · to ${esc(short(reading.payee))}` : ""}`
    : r.receipt_path
      ? `Receipt photo${reading?.payee ? ` · ${esc(reading.payee)}` : ""}${reading?.date ? ` · dated ${esc(reading.date)}` : ""}${v.owner ? ` · <a href="/receipt/${esc(key)}/${r.id}">see the photo</a>` : ""}`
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
<div class=top><div><small>Payout receipt · #${r.id}</small><h1>${esc(b.name)}</h1></div><span class="st${r.status === "retired" ? "" : " open"}">${esc(STATUS[r.status] ?? r.status)}</span></div>
<p class=amt>${m(r.amount)}</p>
<p class=usd>${esc(currency(c).name)}${r.usd_cost != null && c !== "USDT" ? ` · cost the float ${money("USDT", r.usd_cost)} USD₮${rate ? ` · ${rate}` : ""}` : ""}</p>
<table>
${row("To", `${esc(r.member)} · <span style="font-family:'Geist Mono',monospace">${esc(short(r.member_wallet))}</span>`)}
${row("For", `${esc(r.purpose)} <span style="color:#4a5a53">(${esc(r.category)})</span>`)}
${row("Asked", iso(r.created_at))}
${row("Paid", r.paid_at ? `${iso(r.paid_at)} · ${tx(r.pay_tx, "payment on Celo")}${r.convert_tx ? ` · ${tx(r.convert_tx, "conversion")}` : ""}` : "")}
${row("Proof of spend", r.receipt_amount != null ? `${m(r.receipt_amount)}${proof ? `<br>${proof}` : ""}` : r.status === "paid" ? "Not yet" : "")}
${row("Change owed", ch != null ? (ch > 0 ? m(ch) : "None") : "")}
${row("Closed", r.retired_at ? `${iso(r.retired_at)} · ${tx(r.retire_tx, "retirement on Celo", true)}` : "")}
${row("Note", r.note ? esc(r.note) : "")}
${row("Rules contract", b.policy ? `<a href="https://celoscan.io/address/${esc(b.policy)}">${esc(short(b.policy))}</a>` : "")}
</table>
<button class=btn onclick="print()">Print or save as PDF</button>
<p class=foot>Limits, the payment and its closing are enforced and recorded on Celo by the team's rules contract. Kept by Imprest.</p>
</div></body></html>`;
}
