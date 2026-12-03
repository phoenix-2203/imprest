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
const RECEIPT = (amount: string) => `CITY FUEL STATION, MAIN ROAD
Date: ${today()} 14:32
PMS / DIESEL AGO 8.9L
TOTAL PAID ${amount}
POS Transfer Successful
Session ID 000013261129143209004512345678
Thank you`;

const PER_REQUEST = 10_000;
const DAILY = 25_000;
const N = (n: number) => BigInt(Math.round(n * 1_000_000));

function store() {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at) VALUES ('Demo store', ?, ?, '{}', 50000, 'demo', ?)").run(
    "0x00000000000000000000000000000000000d3e01",
    "0x00000000000000000000000000000000000d3e02",
    now(),
  );
  db.prepare("INSERT INTO staff (business_id, name, tg_id, wallet, per_request, daily, invite_token) VALUES (1, 'Tunde', NULL, ?, ?, ?, 'demo')").run(
    "0x00000000000000000000000000000000000d3e03",
    PER_REQUEST,
    DAILY,
  );
  let n = 0;
  const deps: Deps = {
    db,
    bufferNaira: 0,
    // Mirrors ImprestPolicy: registered staff only, caps per request and per day, one open advance.
    readLimits: async (_p, who) => {
      const registered = who.toLowerCase() === "0x00000000000000000000000000000000000d3e03";
      const open = (db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status IN ('paid','review')").get() as { n: number }).n;
      const spent = (db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM requests WHERE status IN ('paid','review','retired')").get() as { t: number }).t;
      return { active: registered, openAdvances: open, maxOpen: 1, perRequestUnits: N(registered ? PER_REQUEST : 0), dailyLeft: N(registered ? DAILY - spent : 0), floatLeft: N(100_000 - spent) };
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
  const ref = text.match(/Session ID (\d+)/)?.[1] ?? null;
  return step(said, out, { amount: reading.amount, date: reading.date, payee: reading.payee, reference: ref });
}

export async function fiddle(which: FiddleCase): Promise<FiddleStep[]> {
  const { db, deps } = store();
  const steps: FiddleStep[] = [];
  if (which === "over") {
    steps.push(step("25000 generator repair", await ask(deps, 1, "25000 generator repair")));
  } else if (which === "open") {
    steps.push(step("8000 diesel for generator", await ask(deps, 1, "8000 diesel for generator")));
    steps.push(step("3000 transport", await ask(deps, 1, "3000 transport")));
  } else if (which === "dup") {
    steps.push(step("8000 diesel for generator", await ask(deps, 1, "8000 diesel for generator")));
    steps.push(await receipt(deps, "₦7,850.00", "📷 receipt"));
    steps.push(step("6000 diesel for generator", await ask(deps, 1, "6000 diesel for generator")));
    steps.push(await receipt(deps, "₦7,850.00", "📷 the same receipt again"));
  } else if (which === "stranger") {
    db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token) VALUES (1, 'Stranger', '0x00000000000000000000000000000000000bad01', 10000, 25000, 'x')").run();
    steps.push(step("8000 diesel for generator", await ask(deps, 2, "8000 diesel for generator")));
  } else {
    steps.push(step("8000 diesel for generator", await ask(deps, 1, "8000 diesel for generator")));
    steps.push(await receipt(deps, "₦7,850.00", "📷 receipt"));
  }
  db.close();
  return steps;
}
