import type { Hex } from "viem";
import { openDb, now } from "./db.js";
import { ask, submitReceipt, type Deps, type Outcome } from "./engine.js";
import { parseReading } from "./receipt.js";

/**
 * "Try to fiddle it": the real request and receipt rules run against a throwaway in-memory store.
 * Nothing touches Celo: the chain is replaced by a stand-in that only records what would be sent,
 * and no transaction hash is ever returned to the page.
 */
export type FiddleCase = "over" | "open" | "dup" | "stranger" | "fair";
export type FiddleStep = { said: string; ok: boolean; status: string | null; reply: string; read?: { amount: number | null; date: string | null; payee: string | null; reference: string | null } };

const today = () => new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const RECEIPT = (amount: string) => `CORNER CAFE & CATERING
Date: ${today()} 13:05
Team lunch x4
TOTAL PAID ${amount}
Card payment approved
Ref 000013261129143209004512345678
Thank you`;

// A dollar group member: limits in USD₮ and paid in USD₮, so the demo needs no exchange quote.
const PER_REQUEST = 50;
const DAILY = 120;
const N = (n: number) => BigInt(Math.round(n * 1_000_000));

function store() {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at, version) VALUES ('Demo group', ?, ?, '{}', 100, 'demo', ?, 2)").run(
    "0x00000000000000000000000000000000000d3e01",
    "0x00000000000000000000000000000000000d3e02",
    now(),
  );
  db.prepare("INSERT INTO staff (business_id, name, tg_id, wallet, per_request, daily, invite_token, currency) VALUES (1, 'Alex', NULL, ?, ?, ?, 'demo', 'USDT')").run(
    "0x00000000000000000000000000000000000d3e03",
    PER_REQUEST,
    DAILY,
  );
  let n = 0;
  const deps: Deps = {
    db,
    bufferNaira: 0,
    // Mirrors ImprestTeam: registered staff only, caps per request and per day, one open advance.
    readLimits: async (_p, who) => {
      const registered = who.toLowerCase() === "0x00000000000000000000000000000000000d3e03";
      const open = (db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status IN ('paid','review')").get() as { n: number }).n;
      const spent = (db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM requests WHERE status IN ('paid','review','retired')").get() as { t: number }).t;
      return { active: registered, openAdvances: open, maxOpen: 1, perRequestUnits: N(registered ? PER_REQUEST : 0), dailyLeft: N(registered ? DAILY - spent : 0), floatLeft: N(500 - spent) };
    },
    cngnBalance: async () => N(1_000_000),
    quote: async () => {
      throw new Error("not used in the demo");
    },
    reportSwap: async () => {},
    // The stand-in chain: counts calls, returns an internal marker that never leaves this module.
    run: async () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex,
    readReceipt: async (bytes) => {
      const text = new TextDecoder().decode(bytes);
      return { ...parseReading("", text), text };
    },
  };
  return { db, deps };
}

const step = (said: string, out: Outcome, read?: FiddleStep["read"]): FiddleStep => ({ said, ok: out.ok, status: out.request?.status ?? null, reply: out.message, read });

async function receipt(deps: Deps, amount: string, said: string): Promise<FiddleStep> {
  const text = RECEIPT(amount);
  const reading = parseReading("", text);
  const out = await submitReceipt(deps, 1, new TextEncoder().encode(text), "", null);
  const ref = text.match(/Ref (\d+)/)?.[1] ?? null;
  return step(said, out, { amount: reading.amount, date: reading.date, payee: reading.payee, reference: ref });
}

export async function fiddle(which: FiddleCase): Promise<FiddleStep[]> {
  const { db, deps } = store();
  const steps: FiddleStep[] = [];
  const say = async (text: string, who = 1) => step(text, await ask(deps, who, text));
  if (which === "over") {
    steps.push(await say("80 new headphones"));
  } else if (which === "open") {
    steps.push(await say("40 team lunch"));
    steps.push(await say("15 taxi to the venue"));
  } else if (which === "dup") {
    steps.push(await say("40 team lunch"));
    steps.push(await receipt(deps, "$40.00", "📷 receipt"));
    steps.push(await say("30 team lunch"));
    steps.push(await receipt(deps, "$40.00", "📷 the same receipt again"));
  } else if (which === "stranger") {
    db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token, currency) VALUES (1, 'Stranger', '0x00000000000000000000000000000000000bad01', 50, 120, 'x', 'USDT')").run();
    steps.push(await say("40 team lunch", 2));
  } else {
    steps.push(await say("40 team lunch"));
    steps.push(await receipt(deps, "$40.00", "📷 receipt"));
  }
  db.close();
  return steps;
}
