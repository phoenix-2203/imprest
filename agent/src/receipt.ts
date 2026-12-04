import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readPhoto, type PhotoReading } from "./ai.js";

const run = promisify(execFile);

export type ReceiptKind = "receipt" | "transfer" | "other";

export type Reading = {
  amount: number | null; // total paid, in the receipt's own currency
  date: string | null; // YYYY-MM-DD
  payee: string | null; // shop or recipient
  kind: ReceiptKind;
  source: "llm" | "ocr"; // who produced the amount
};

export type Verdict =
  | { action: "retire"; spent: number; note: string }
  | { action: "reject"; message: string }
  | { action: "review"; reason: string; spent: number | null };

// ---------------------------------------------------------------- OCR (on this machine, free)

let worker: any;
async function localOcr(bytes: Uint8Array): Promise<string> {
  if (!worker) {
    const { createWorker } = await import("tesseract.js");
    worker = await createWorker("eng");
  }
  const { data } = await worker.recognize(Buffer.from(bytes));
  return String(data.text ?? "");
}

/** Agent402's Image OCR, paid per call ($0.006) over x402 from Imprest's buy wallet. */
export async function paidOcr(bytes: Uint8Array): Promise<string> {
  const body = JSON.stringify({ image: Buffer.from(bytes).toString("base64") });
  const { stdout } = await run(
    "buy",
    ["curl", "--token", process.env.OCR_TOKEN || "USDC", "--max-amount", "0.01", "-X", "POST", "https://agent402.tools/api/image-ocr", "-H", "content-type: application/json", "-d", body],
    { timeout: 120_000, maxBuffer: 5_000_000 },
  );
  const json = JSON.parse(stdout.slice(stdout.indexOf("{")));
  if (typeof json?.text !== "string") throw new Error(`OCR reply without text: ${stdout.slice(0, 200)}`);
  return json.text;
}

/** Local OCR by default; OCR_PROVIDER=agent402 uses the paid Agent402 OCR (USDC) first, falling back to local. */
export async function ocr(bytes: Uint8Array): Promise<string> {
  if ((process.env.OCR_PROVIDER ?? "local") === "agent402") {
    try {
      const text = await paidOcr(bytes);
      console.log(`[receipt] read by Agent402 OCR (paid $0.006 over x402), ${text.length} chars`);
      return text;
    } catch (e: any) {
      // Never log e.message here: it holds the full command line, image included.
      const why = String(e?.stdout || e?.stderr || "").split("\n").find((l: string) => l.includes("error")) ?? "buy curl failed";
      console.error("[receipt] paid OCR failed, reading locally:", why.slice(0, 200));
    }
  }
  const text = await localOcr(bytes);
  console.log(`[receipt] read by local OCR, ${text.length} chars`);
  return text;
}

// ---------------------------------------------------------------- amounts straight from the text

const MONEY = /(?:₦|#|\bN(?:GN)?\s?|COL\$|AR\$|MX\$|R\$|US\$|\$|\bRp\.?\s?)?\s?(\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/g;
const toNum = (raw: string) => Number(raw.replace(/[,\s]/g, ""));
const sane = (n: number) => n >= 10 && n < 100_000_000;

/**
 * OCR often reads the ₦ sign as a digit ("₦27,300" -> "827,300" or "427,300"). When the text has
 * no ₦ at all and a grouped number starts with 8 or 4 and is still validly grouped without it,
 * the shorter number is what was printed.
 */
export function nairaSignFix(raw: string, text: string): number | null {
  if (text.includes("₦")) return null;
  const m = raw.match(/^([84])(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?)$/);
  return m ? toNum(m[2]) : null;
}

/** Every money-looking number in the text, e.g. "₦27,300.00", "N 1,500", "NGN2000", plus ₦-misread fixes. */
export function amountsIn(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(MONEY)) {
    const n = toNum(m[1]);
    if (sane(n)) out.add(n);
    const fixed = nairaSignFix(m[1], text);
    if (fixed != null && sane(fixed)) out.add(fixed);
  }
  return [...out];
}

/** The amount printed next to a money marker or "total"/"amount", as a fallback when the model can't be reached. */
export function likelyTotal(text: string): number | null {
  const keyed = text.split(/\n/).filter((l) => /total|amount|paid|sent|₦|NGN|\$|\bRp|#\s?\d|\bN\s?\d/i.test(l));
  const nums: number[] = [];
  for (const line of keyed) {
    for (const m of line.matchAll(MONEY)) {
      const fixed = nairaSignFix(m[1], text);
      const n = fixed ?? toNum(m[1]);
      if (sane(n)) nums.push(n);
    }
  }
  if (nums.length) return Math.max(...nums);
  // Last resort: a money-formatted figure like 2,000.00 anywhere in the text.
  const money = [...text.matchAll(/\b(\d{1,3}(?:,\d{3})+\.\d{2})\b/g)].map((m) => toNum(m[1])).filter(sane);
  if (money.length) return Math.max(...money);
  // Transfer-success screens often print the amount bare, e.g. "1500.00" (the staff member confirms it next).
  const bare = [...text.matchAll(/(?<![\d.,])(\d{2,7}\.\d{2})(?![\d,])/g)].map((m) => toNum(m[1])).filter(sane);
  return bare.length ? Math.max(...bare) : null;
}

// ---------------------------------------------------------------- the receipt's own reference

/**
 * The transaction reference printed on a receipt: a NIBSS session ID (30 digits), or a line
 * labelled reference / transaction ID / session ID / RRN / STAN. Used to stop one receipt
 * retiring two advances. Falls back to a fingerprint of the text itself.
 */
export function referenceIn(text: string): string | null {
  const session = text.replace(/\s+/g, " ").match(/\b\d{30}\b/) ?? text.match(/\b(\d{15})\s+(\d{15})\b/);
  if (session) return `nibss:${session.length > 2 ? session[1] + session[2] : session[0]}`;
  const labelled = text.match(/(?:session\s*id|transaction\s*(?:id|ref(?:erence)?|no\.?)|reference|ref\.?\s*no\.?|rrn|stan)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/]{5,40})/i);
  if (labelled) return `ref:${labelled[1].toUpperCase()}`;
  return null;
}

export function fingerprint(text: string): string | null {
  const norm = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (norm.length < 20) return null;
  let h = 2166136261;
  for (let i = 0; i < norm.length; i++) h = Math.imul(h ^ norm.charCodeAt(i), 16777619) >>> 0;
  return `text:${h.toString(16)}:${norm.length}`;
}

// ---------------------------------------------------------------- type and date straight from the text

export function kindFromText(text: string): ReceiptKind {
  if (/session\s*id|transfer|you sent|money moved|successful|beneficiary|recipient/i.test(text)) return "transfer";
  if (/total|receipt|invoice|pos\b|vat|qty|cashier|subtotal|thank you|litre|pms/i.test(text)) return "receipt";
  return "other";
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y: number, m: number, d: number) =>
  y > 2000 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;

/** First date on the receipt: "Dec 3rd, 2026", "Nov 23,2026", "28 Nov 2026", "23/11/2026" (day first, as in Nigeria), "2026-11-23". */
export function dateFromText(text: string): string | null {
  let m = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})\b/i);
  if (m) return iso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s*(\d{4})\b/i);
  if (m) return iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  m = text.match(/\b(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})\b/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  return null;
}

// ---------------------------------------------------------------- reading the text (paid per call over x402 via buy)

const CENCORI = "https://gateway.usebuy.ai/cencori/v1/chat/completions";

/** One chat completion on Cencori through the buy CLI, paid in USD₮ from Imprest's buy wallet. */
export async function buyCompletion(prompt: string): Promise<string> {
  const model = process.env.RECEIPT_MODEL || "maximo-atlas-1.3";
  const body = JSON.stringify({ model, max_tokens: 256, temperature: 0, messages: [{ role: "user", content: prompt }] });
  const { stdout } = await run(
    "buy",
    ["curl", "--token", "USDT", "--max-amount", "0.02", "-X", "POST", CENCORI, "-H", "content-type: application/json", "-d", body],
    { timeout: 200_000, maxBuffer: 1_000_000 },
  );
  const json = JSON.parse(stdout.slice(stdout.indexOf("{")));
  if (json?.error) throw new Error(`model ${model}: ${json.error.message ?? JSON.stringify(json.error)}`);
  return String(json?.choices?.[0]?.message?.content ?? "");
}

export function readingPrompt(text: string): string {
  return `You read Nigerian receipts. Below is OCR text from a photo. Reply with ONLY a JSON object:
{"amount": number|null, "date": "YYYY-MM-DD"|null, "payee": string|null, "kind": "receipt"|"transfer"|"other"}
amount = the total paid, as a plain number in the receipt's own currency (no commas, no currency sign). kind = "transfer" for a bank/app transfer confirmation, "receipt" for a shop/POS/fuel receipt or invoice, "other" if it is not proof of a payment.

OCR text:
"""
${text.slice(0, 3000)}
"""`;
}

/** Turns the model's reply into a Reading, and only trusts an amount that is really in the OCR text. */
export function parseReading(reply: string, text: string): Reading {
  const found = amountsIn(text);
  let j: any = {};
  try {
    j = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1));
  } catch {}
  const llmAmount = typeof j.amount === "number" && j.amount > 0 ? j.amount : null;
  const amount = llmAmount != null && found.some((n) => Math.abs(n - llmAmount) < 0.5) ? llmAmount : likelyTotal(text);
  return {
    amount,
    date: typeof j.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.date) ? j.date : dateFromText(text),
    payee: typeof j.payee === "string" ? j.payee.slice(0, 80) : (text.match(/\b[Tt]o\s+([A-Z][A-Z .'-]{3,60})/)?.[1]?.trim() ?? null),
    kind: ["receipt", "transfer"].includes(j.kind) ? j.kind : kindFromText(text),
    source: amount === llmAmount && llmAmount != null ? "llm" : "ocr",
  };
}

/** PNG, WebP or (default) JPEG, from the file's first bytes. */
const mimeOf = (b: Uint8Array) => (b[0] === 0x89 && b[1] === 0x50 ? "image/png" : b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 ? "image/webp" : "image/jpeg");

/**
 * Reads a receipt photo. With a Groq key, a vision model looks at the image itself first (it tells a total from an
 * invoice number); the text is still read on this machine, for the receipt's reference and the duplicate check.
 * Without one (or if it fails), the text is read and a model picks the total from it, paid per call over x402.
 * Either way the reading is a hint: only a receipt for exactly the advance closes it without the owner.
 */
export async function readReceipt(bytes: Uint8Array, complete = buyCompletion, photo: (b: Uint8Array, mime: string) => Promise<PhotoReading | null> = (b, m) => readPhoto(b, m)): Promise<Reading & { text: string }> {
  const [text, seen] = await Promise.all([ocr(bytes), photo(bytes, mimeOf(bytes)).catch(() => null)]);
  if (seen?.amount != null) {
    console.log(`[receipt] read by Groq vision: ${seen.amount} ${seen.currency ?? ""}`);
    return { amount: seen.amount, date: seen.date ?? dateFromText(text), payee: seen.payee, kind: seen.kind, source: "llm", text };
  }
  let reply = "";
  try {
    if (process.env.RECEIPT_MODEL !== "off") reply = await complete(readingPrompt(text));
  } catch (e: any) {
    console.error("receipt model call failed:", e?.message ?? e);
  }
  return { ...parseReading(reply, text), text };
}

// ---------------------------------------------------------------- the rules

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/**
 * Decides what a receipt is worth against the advance it should close.
 * The staff member's typed amount (if any) must agree with the receipt; the receipt
 * can't be for more than the advance; anything unreadable or odd goes to the owner.
 */
/**
 * Does the text look like proof of a payment, beyond just containing the number?
 * A real receipt or transfer slip has words around the amount: a shop or recipient, a date,
 * a reference, words like total/paid/sent. A photo of "1800" on paper has none of that.
 */
export function evidenceScore(text: string, reading: Reading): number {
  const words = (text.match(/[a-z]{3,}/gi) ?? []).length;
  let score = 0;
  if (words >= 6) score++;
  if (reading.payee) score++;
  if (reading.date || /\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(text)) score++;
  if (referenceIn(text)) score++;
  if (/total|amount|paid|sent|subtotal|vat|cash|pos|transfer|successful|receipt|invoice/i.test(text)) score++;
  return score;
}

export function judge(reading: Reading, advance: { amount: number; paidAt: number }, claimed: number | null, text = "", fmt: (n: number) => string = naira): Verdict {
  const r = reading.amount;
  // What the member says they spent wins over our reading for the owner's question; our reading is a hint.
  const said = claimed ?? r;
  const hint = r != null ? ` I read ${fmt(r)} on it${claimed != null && Math.abs(claimed - r) > Math.max(0.01, r * 0.01) ? `; they say ${fmt(claimed)}` : ""}.` : " I couldn't read an amount on it.";
  // A photo can't prove a payment by itself: it closes an advance on its own only when everything lines up
  // exactly (the amount is the whole advance, the member agrees, a date after the advance, and the look of a
  // real receipt). Anything else goes to the owner, who settles it; the member is never refused over our reading.
  if (r == null) return { action: "review", reason: `They sent a receipt.${hint}`, spent: claimed };
  const matchesMember = claimed == null || Math.abs(claimed - r) <= Math.max(0.01, r * 0.01);
  const exact = Math.abs(r - advance.amount) <= Math.max(0.01, advance.amount * 0.005);
  if (!matchesMember) return { action: "review", reason: `The amount on the receipt isn't clear.${hint}`, spent: said };
  if (r > advance.amount + 0.005) return { action: "review", reason: `It's for more than the ${fmt(advance.amount)} advance.${hint}`, spent: r };
  if (!exact) return { action: "review", reason: `It's for less than the ${fmt(advance.amount)} advance.${hint}`, spent: r };
  if (reading.kind === "other") return { action: "review", reason: `It doesn't look like a receipt or transfer.${hint}`, spent: r };
  if (text && evidenceScore(text, reading) < 3) return { action: "review", reason: `It has the amount but little else a receipt shows (shop, date, reference).${hint}`, spent: r };
  if (!reading.date) return { action: "review", reason: `I couldn't find a date on it.${hint}`, spent: r };
  const paidDay = new Date(advance.paidAt * 1000).toISOString().slice(0, 10);
  if (reading.date < paidDay) return { action: "review", reason: `It's dated ${reading.date}, before the advance was paid (${paidDay}).${hint}`, spent: r };
  return { action: "retire", spent: r, note: `${reading.kind}${reading.payee ? ` · ${reading.payee}` : ""}${reading.date ? ` · ${reading.date}` : ""}` };
}
