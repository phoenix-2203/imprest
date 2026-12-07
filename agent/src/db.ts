import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

export type Business = {
  id: number;
  name: string;
  owner_tg_id: string | null;
  wallet: string; // Altana smart wallet = the float
  policy: string | null;
  session_json: string | null; // serializeSession() output, no secret inside
  approval_over: number; // requests above this (naira) need the owner's yes
  agent_id?: string | null; // ERC-8004 agent id of the store wallet
  owner_token: string; // secret the owner's browser and Telegram link use
  created_at: number;
  version?: number; // 1: cNGN petty cash (ImprestPolicy); 2: any-currency team (ImprestTeam), limits in USD₮
};

export type Staff = {
  id: number;
  business_id: number;
  name: string;
  tg_id: string | null;
  wallet: string;
  per_request: number;
  daily: number;
  max_open: number;
  active: number;
  invite_token: string; // one-time Telegram link for this staff member
  currency?: string; // v2: what this member is paid in (USDT, cNGN, IDRX, wBRL, …)
};

export type RequestStatus = "pending_approval" | "approved" | "paid" | "review" | "retired" | "rejected" | "failed";

export type PettyRequest = {
  id: number;
  business_id: number;
  staff_id: number;
  amount: number;
  purpose: string;
  category: string;
  status: RequestStatus;
  onchain_id: string; // bytes32 used in the policy contract
  memo: string; // bytes32 hash of the request text
  pay_tx: string | null;
  convert_tx: string | null;
  receipt_path: string | null;
  receipt_amount: number | null;
  receipt_hash: string | null;
  retire_tx: string | null;
  receipt_reading: string | null; // JSON: what the receipt says (amount, date, payee, kind)
  review_reason: string | null; // why the owner was asked to look at the receipt
  receipt_ref: string | null; // the receipt's own transaction reference (or a text fingerprint)
  bill_json: string | null; // a bill paid straight to the biller (AbaPay): what was bought
  note: string | null;
  created_at: number;
  paid_at: number | null;
  retired_at: number | null;
  currency?: string | null; // v2: the advance's currency
  usd_cost?: number | null; // v2: USD₮ the float spent on it
  /** How the owner settled a receipt that didn't match: forgiven (change written off), owed (member owes change), owed_to_member (over-spend). */
  settle?: "forgiven" | "owed" | "owed_to_member" | null;
  /** The amount forgiven, or owed to the member. */
  settle_amount?: number | null;
  /** What the receipt showed when it was more than the advance (receipt_amount is then the advance). */
  receipt_claimed?: number | null;
  /** Receipts the owner rejected for this advance. */
  rejections?: number | null;
  /** A pay-back payout: the advance whose over-spend it pays back. */
  pays_back?: number | null;
  /** On an over-spent advance: the pay-back payout that settled it. */
  paid_back_by?: number | null;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  owner_tg_id TEXT,
  wallet TEXT NOT NULL UNIQUE,
  policy TEXT,
  session_json TEXT,
  approval_over REAL NOT NULL DEFAULT 10000,
  owner_token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  tg_id TEXT,
  wallet TEXT NOT NULL,
  per_request REAL NOT NULL,
  daily REAL NOT NULL,
  max_open INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  invite_token TEXT NOT NULL UNIQUE,
  UNIQUE (business_id, wallet)
);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  amount REAL NOT NULL,
  purpose TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  onchain_id TEXT NOT NULL UNIQUE,
  memo TEXT NOT NULL,
  pay_tx TEXT,
  convert_tx TEXT,
  receipt_path TEXT,
  receipt_amount REAL,
  receipt_hash TEXT,
  retire_tx TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  retired_at INTEGER
);
CREATE TABLE IF NOT EXISTS txlog (
  hash TEXT PRIMARY KEY,
  business_id INTEGER,
  kind TEXT NOT NULL,          -- convert | disburse | retire | setup | revoke | x402
  detail TEXT,
  counterparty TEXT,
  team INTEGER NOT NULL DEFAULT 0, -- 1 = our own test activity, never counted as a user
  created_at INTEGER NOT NULL
);
`;

export function openDb(dataDir: string, file = "imprest.db"): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(file === ":memory:" ? ":memory:" : path.join(dataDir, file));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  // Columns added after the first live run; ignore "duplicate column" on databases that have them.
  for (const col of ["receipt_reading TEXT", "review_reason TEXT", "receipt_ref TEXT", "bill_json TEXT", "currency TEXT", "usd_cost REAL", "settle TEXT", "settle_amount REAL", "receipt_claimed REAL", "rejections INTEGER", "pays_back INTEGER", "paid_back_by INTEGER"]) {
    try {
      db.exec(`ALTER TABLE requests ADD COLUMN ${col}`);
    } catch {}
  }
  // v2 teams: the business records its rules version; each member has a payout currency.
  for (const [t, col] of [["businesses", "version INTEGER NOT NULL DEFAULT 1"], ["staff", "currency TEXT NOT NULL DEFAULT 'cNGN'"], ["businesses", "ai_chat INTEGER NOT NULL DEFAULT 1"], ["businesses", "proof TEXT NOT NULL DEFAULT 'any'"]]) {
    try {
      db.exec(`ALTER TABLE ${t} ADD COLUMN ${col}`);
    } catch {}
  }
  // Change an owner wrote off (at review, or later from the members table): counted against change owed.
  db.exec(`CREATE TABLE IF NOT EXISTS change_forgiven (id INTEGER PRIMARY KEY, business_id INTEGER, staff_id INTEGER, currency TEXT, amount REAL NOT NULL, request_id INTEGER, created_at INTEGER NOT NULL)`);
  // Owner decisions on receipts, kept for the record (the proof page and statements show them).
  db.exec(`CREATE TABLE IF NOT EXISTS receipt_decisions (id INTEGER PRIMARY KEY, business_id INTEGER, request_id INTEGER, decision TEXT NOT NULL, spent REAL, settle TEXT, settle_amount REAL, note TEXT, created_at INTEGER NOT NULL)`);
  // Rows written before onchain_id got a throwaway value held '' and blocked the next request.
  db.exec("UPDATE requests SET onchain_id = 'legacy:' || id WHERE onchain_id = ''");
  try {
    db.exec("ALTER TABLE txlog ADD COLUMN verified INTEGER"); // 1 = confirmed via a paid x402 RPC call on buy
  } catch {}
  try {
    db.exec("ALTER TABLE businesses ADD COLUMN agent_id TEXT"); // ERC-8004 id Altana registered for the store wallet
  } catch {}
  return db;
}

export const now = () => Math.floor(Date.now() / 1000);

/** Unguessable token for owner and staff links. */
export function token(bytes = 18): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}
