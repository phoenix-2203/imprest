import { Hono, type Context } from "hono";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getAddress, isAddress, type Address } from "viem";
import { ask, indicativeRate, retireWithTx, submitReceipt, decide, decideReceipt, forgiveChange, payBack, getRequest, type Deps, type Outcome } from "./engine.js";
import { keccak256 } from "viem";
import { buildBook, bookCsv, bookHtml } from "./report.js";
import { records, recordsCsv, slipHtml, statementHtml, viewerFor } from "./slip.js";
import { token, now, type Business, type Staff } from "./db.js";
import { fromUnits } from "./chain.js";
import { changeOwed, owedByCurrency, owedToMember, recordReturnTx, logSwapBack } from "./onchain.js";
import { keyCanSell } from "./sweep.js";
import { conversionCalls, type FirmQuote } from "./textile.js";
import { fiddle, type FiddleCase } from "./demo.js";
import { config } from "./config.js";
import { CURRENCIES, currency, memberCur, money } from "./currencies.js";

export type ApiDeps = {
  engine: Deps;
  botUsername: string;
  dataDir: string;
  /** Session key the agent holds for this wallet (public half only). */
  sessionKey(wallet: Address): { address: Address; publicKey: string };
  /** Reads factory.policyOf(wallet) on chain. */
  policyOf(wallet: Address): Promise<Address>;
  /** A new agent key for this wallet (the old one was revoked, and the KeyStore won't take it again). */
  rotateKey?(wallet: Address): { address: Address; publicKey: string };
  /** v2: reads teamFactory.teamOf(wallet) on chain. */
  teamOf?(wallet: Address): Promise<Address>;
  /** Swap-back for the owner: a payout currency's balance in the group wallet, and a Textile quote selling it for USD₮. */
  balanceOf?(token: Address, wallet: Address): Promise<bigint>;
  quoteSell?(taker: Address, token: Address, sellUnits: bigint): Promise<FirmQuote>;
  reportSwap?(q: FirmQuote, tx: `0x${string}`): Promise<void>;
  /** The bot's owner decisions (they also message the staff member). Falls back to the bare engine. */
  hooks?: {
    decide(id: number, approve: boolean): Promise<Outcome>;
    receipt(id: number, accept: boolean, opts?: { spent?: number; remainder?: "owe" | "forgive" }): Promise<Outcome>;
    payBack?(id: number): Promise<Outcome>;
    forgive?(staffId: number, currency?: string): Promise<{ currency: string; amount: number }[]>;
  };
};

const MONTH = /^\d{4}-\d{2}$/;

export function makeApi(d: ApiDeps): Hono {
  const db = d.engine.db;
  const app = new Hono();
  const tg = (start: string) => `https://t.me/${d.botUsername}?start=${start}`;

  const owner = (c: Context): Business | undefined => {
    const t = c.req.header("x-owner-token");
    return t ? (db.prepare("SELECT * FROM businesses WHERE owner_token = ?").get(t) as Business | undefined) : undefined;
  };
  const staffByInvite = (invite: string) =>
    db.prepare("SELECT * FROM staff WHERE invite_token = ? AND active = 1").get(invite) as Staff | undefined;

  // ------------------------------------------------------------ owner setup

  app.post("/api/businesses", async (c) => {
    const body = await c.req.json<{ name?: string; wallet?: string }>();
    const name = (body.name ?? "").trim().slice(0, 80);
    if (!name || !body.wallet || !isAddress(body.wallet)) return c.json({ error: "name and a wallet address are required" }, 400);
    const wallet = getAddress(body.wallet);
    const existing = db.prepare("SELECT id FROM businesses WHERE wallet = ?").get(wallet);
    if (existing) return c.json({ error: "this wallet already runs a business here" }, 409);
    const ownerToken = token();
    // New teams use v2 rules (any currency, limits in USD₮) when the server knows the v2 factory.
    const version = d.teamOf ? 2 : 1;
    const info = db.prepare("INSERT INTO businesses (name, wallet, owner_token, created_at, version, approval_over) VALUES (?, ?, ?, ?, ?, ?)").run(name, wallet, ownerToken, now(), version, version === 2 ? 50 : 10000);
    return c.json({ id: Number(info.lastInsertRowid), ownerToken, ownerLink: tg(`o_${ownerToken}`), sessionKey: d.sessionKey(wallet) });
  });

  /** After the owner's browser created the policy and granted the session, it hands both over. */
  app.post("/api/me/session", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const body = await c.req.json<{ session?: any; agentId?: string | null }>();
    const s = body.session;
    if (!s || getAddress(s.walletAddress ?? "0x0000000000000000000000000000000000000000") !== getAddress(b.wallet))
      return c.json({ error: "session is for a different wallet" }, 400);
    if (String(s.publicKey).toLowerCase() !== d.sessionKey(b.wallet as Address).publicKey.toLowerCase())
      return c.json({ error: "session was granted to a different key" }, 400);
    const policy = b.version === 2 && d.teamOf ? await d.teamOf(b.wallet as Address) : await d.policyOf(b.wallet as Address);
    if (/^0x0+$/.test(policy)) return c.json({ error: "no policy created for this wallet yet" }, 400);
    db.prepare("UPDATE businesses SET session_json = ?, policy = ?, agent_id = COALESCE(?, agent_id) WHERE id = ?").run(
      JSON.stringify(s),
      getAddress(policy),
      body.agentId && /^\d+$/.test(body.agentId) ? body.agentId : null,
      b.id,
    );
    return c.json({ ok: true, policy });
  });

  /** The serialized session carries no secret; the owner's browser needs it to revoke. */
  app.get("/api/me/session-json", (c) => {
    const b = owner(c);
    if (!b?.session_json) return c.json({ error: "no active session" }, 404);
    return c.body(b.session_json, 200, { "content-type": "application/json" });
  });

  /** Only while the agent is off: the old key may be revoked on chain, and a revoked key can't be granted again. */
  app.post("/api/me/new-key", (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    if (b.session_json) return c.json({ error: "Revoke the agent first." }, 409);
    if (!d.rotateKey) return c.json({ error: "not supported" }, 501);
    return c.json({ sessionKey: d.rotateKey(b.wallet as Address) });
  });

  /** The owner's browser revoked the agent's key; the revoke transaction goes on the public ledger. */
  app.post("/api/me/revoked", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const { hash } = await c.req.json<{ hash?: string }>().catch(() => ({ hash: undefined }));
    db.prepare("UPDATE businesses SET session_json = NULL WHERE id = ?").run(b.id);
    d.rotateKey?.(b.wallet as Address); // the revoked key can't be granted again
    if (hash && /^0x[0-9a-fA-F]{64}$/.test(hash)) {
      db.prepare("INSERT OR IGNORE INTO txlog (hash, business_id, kind, detail, counterparty, team, created_at) VALUES (?, ?, 'revoke', 'agent key revoked by the owner', NULL, ?, ?)").run(
        hash,
        b.id,
        d.engine.isTeam?.(b.wallet) ? 1 : 0,
        now(),
      );
    }
    return c.json({ ok: true });
  });

  /** The owner approves or declines a request, or accepts or rejects a doubtful receipt, from the dashboard. */
  app.post("/api/me/requests/:id/:what", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const id = Number(c.req.param("id"));
    const r = getRequest(d.engine, id);
    if (!r || r.business_id !== b.id) return c.json({ error: "no such request" }, 404);
    const { yes, spent, remainder } = await c.req.json<{ yes?: boolean; spent?: number; remainder?: "owe" | "forgive" }>();
    const what = c.req.param("what");
    if (what !== "decision" && what !== "receipt" && what !== "payback") return c.json({ error: "unknown action" }, 404);
    const opts = { ...(typeof spent === "number" && spent >= 0 ? { spent } : {}), ...(remainder === "forgive" || remainder === "owe" ? { remainder } : {}) };
    const out =
      what === "decision"
        ? await (d.hooks?.decide ?? ((i, y) => decide(d.engine, i, y)))(id, !!yes)
        : what === "payback"
          ? await (d.hooks?.payBack ?? ((i) => payBack(d.engine, i)))(id)
          : await (d.hooks?.receipt ?? ((i, y, o) => decideReceipt(d.engine, i, y, o)))(id, !!yes, opts);
    return c.json({ ok: out.ok, message: out.message, status: out.request?.status });
  });

  /** The owner forgives change a member owes (all of it, or one currency's). */
  app.post("/api/me/staff/:id/forgive", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const s = db.prepare("SELECT * FROM staff WHERE id = ? AND business_id = ?").get(Number(c.req.param("id")), b.id) as Staff | undefined;
    if (!s) return c.json({ error: "no such member" }, 404);
    const { currency: code } = await c.req.json<{ currency?: string }>().catch(() => ({ currency: undefined }));
    const gone = await (d.hooks?.forgive ?? (async (i: number, k?: string) => forgiveChange(d.engine, i, k)))(s.id, code);
    return c.json({ ok: true, forgiven: gone });
  });

  app.patch("/api/me", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const body = await c.req.json<{ approvalOver?: number; upgrade?: boolean; agentId?: string; name?: string; aiChat?: boolean; proof?: string }>();
    // The AI helper in Telegram, per group (members' messages go to Groq only when it's on).
    if (body.proof && ["any", "photo", "hash"].includes(body.proof)) db.prepare("UPDATE businesses SET proof = ? WHERE id = ?").run(body.proof, b.id);
    if (typeof body.aiChat === "boolean") db.prepare("UPDATE businesses SET ai_chat = ? WHERE id = ?").run(body.aiChat ? 1 : 0, b.id);
    // The team's name (what members, the bot and the proof page show). Nothing on chain depends on it.
    if (typeof body.name === "string") {
      const name = body.name.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!name) return c.json({ error: "The group name can't be empty." }, 400);
      db.prepare("UPDATE businesses SET name = ? WHERE id = ?").run(name, b.id);
    }
    // The wallet's ERC-8004 agent number, once the owner registered it from the owner page.
    if (typeof body.agentId === "string" && /^\d{1,30}$/.test(body.agentId)) db.prepare("UPDATE businesses SET agent_id = ? WHERE id = ?").run(body.agentId, b.id);
    // Move a v1 (naira petty cash) store to v2 group rules before the agent is switched on, so its
    // wallet and CELO are kept. Its v1 contract is left alone; members are added again in the group contract.
    // Also moves a v2 team to a newer group contract (same wallet; the old contract is simply left unused).
    if (body.upgrade) {
      if (b.session_json) return c.json({ error: "Revoke the agent first, then switch rules." }, 409);
      const open = db.prepare("SELECT COUNT(*) AS n FROM requests WHERE business_id = ? AND status IN ('paid','pending_approval','review')").get(b.id) as { n: number };
      if (open.n > 0) return c.json({ error: "Close the open advances first, then switch rules." }, 409);
      db.prepare("UPDATE businesses SET version = 2, policy = NULL, approval_over = ? WHERE id = ?").run(b.version === 2 ? b.approval_over : 50, b.id);
      db.prepare("UPDATE staff SET active = 0 WHERE business_id = ?").run(b.id);
      return c.json({ ok: true });
    }
    if (typeof body.approvalOver === "number" && body.approvalOver >= 0) db.prepare("UPDATE businesses SET approval_over = ? WHERE id = ?").run(body.approvalOver, b.id);
    return c.json({ ok: true });
  });

  app.get("/api/me", (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const staff = db.prepare("SELECT id, name, wallet, per_request, daily, max_open, active, currency, tg_id IS NOT NULL AS linked, invite_token FROM staff WHERE business_id = ?").all(b.id) as any[];
    const requests = db
      .prepare("SELECT r.*, s.name AS staff_name FROM requests r JOIN staff s ON s.id = r.staff_id WHERE r.business_id = ? ORDER BY r.created_at DESC LIMIT 50")
      .all(b.id);
    return c.json({
      business: {
        id: b.id, name: b.name, wallet: b.wallet, policy: b.policy, approvalOver: b.approval_over, version: b.version ?? 1, live: !!b.session_json,
        keyExpiry: b.session_json ? Number(JSON.parse(b.session_json).expiry) || null : null, agentId: b.agent_id ?? null, ownerLink: tg(`o_${b.owner_token}`),
        // Payout currencies the agent's key can swap back to USD₮ itself (keys granted before returns existed: none).
        // The AI helper: available when the server has a Groq key; the owner can switch it off for the group.
        ai: { available: !!process.env.GROQ_API_KEY && (process.env.AI_CHAT ?? "on") !== "off", on: (b as any).ai_chat !== 0 },
        proof: (b as any).proof ?? "any",
        agentSwapsBack: Object.keys(CURRENCIES).filter((k) => k !== "USDT" && keyCanSell(b.session_json, currency(k).address)),
      },
      sessionKey: d.sessionKey(b.wallet as Address),
      staff: staff.map((s) => ({ ...s, changeOwed: changeOwed(db, s.id), owed: owedByCurrency(db, s.id), owedToThem: owedToMember(db, s.id), inviteLink: tg(`s_${s.invite_token}`), webLink: `/staff.html#${s.invite_token}`, invite_token: undefined })),
      requests,
    });
  });

  /** Today's indicative rate for each payout currency (units per USD₮), for caps set in dollars. */
  app.get("/api/me/rates", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const out: Record<string, number | null> = {};
    await Promise.all(Object.keys(CURRENCIES).map(async (k) => (out[k] = await indicativeRate(d.engine, b.wallet as Address, k).catch(() => null))));
    return c.json({ perUsd: out });
  });

  /**
   * Returned money the agent's key can't swap back (keys from before returns existed): the owner does it with
   * the passkey. This prices selling the whole balance of one currency for USD₮ and hands back the calls.
   */
  const ownerQuotes = new Map<string, { q: FirmQuote; businessId: number; token: string; at: number }>();
  app.post("/api/me/swap-back", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    if (!d.balanceOf || !d.quoteSell) return c.json({ error: "Swapping isn't available here." }, 501);
    const { currency: code } = await c.req.json<{ currency?: string }>();
    if (!code || code === "USDT" || !CURRENCIES[code]) return c.json({ error: "Pick a payout currency." }, 400);
    const cur = currency(code);
    const bal = await d.balanceOf(cur.address, b.wallet as Address);
    if (bal === 0n) return c.json({ error: `There's no ${cur.name} in the group wallet.` }, 409);
    try {
      const q = await d.quoteSell(b.wallet as Address, cur.address, bal);
      ownerQuotes.set(q.rfqId, { q, businessId: b.id, token: cur.address, at: Date.now() });
      const calls = conversionCalls(q, cur.address).map((x) => ({ to: x.to, data: x.data, value: x.value.toString() }));
      return c.json({ rfqId: q.rfqId, sell: Number(bal) / 10 ** cur.decimals, usd: Number(q.buyAmount) / 1e6, expiresAt: q.expiresAt, calls });
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      return c.json({ error: /minimum/i.test(msg) ? "That's below the smallest amount Textile will swap (about $1). It'll go with the next return." : "Couldn't get a price from Textile just now. Try again in a minute." }, 409);
    }
  });
  app.post("/api/me/swap-back/done", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const { rfqId, tx } = await c.req.json<{ rfqId?: string; tx?: string }>();
    const held = rfqId ? ownerQuotes.get(rfqId) : undefined;
    if (!held || held.businessId !== b.id || !tx || !/^0x[0-9a-fA-F]{64}$/.test(tx)) return c.json({ error: "unknown swap" }, 404);
    ownerQuotes.delete(rfqId!);
    await d.reportSwap?.(held.q, tx as `0x${string}`).catch(() => {});
    // On the public log too: the returned money, swapped back to USD₮ on Textile FX.
    const cur = Object.values(CURRENCIES).find((x) => x.address.toLowerCase() === held.token.toLowerCase());
    if (cur) logSwapBack(db, b.id, tx, cur.code, Number(held.q.takerPays) / 10 ** cur.decimals, Number(held.q.buyAmount) / 1e6, d.engine.isTeam?.(b.wallet) ? 1 : 0);
    return c.json({ ok: true });
  });

  /** Registers staff here; the owner's browser writes the same limits on chain with setStaff. */
  app.post("/api/me/staff", async (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    const body = await c.req.json<{ name?: string; wallet?: string; perRequest?: number; daily?: number; maxOpen?: number; currency?: string }>();
    const cur = body.currency && CURRENCIES[body.currency] ? body.currency : b.version === 2 ? "USDT" : "cNGN";
    const name = (body.name ?? "").trim().slice(0, 60);
    if (!name) return c.json({ error: "Add their name." }, 400);
    // Any letter case is fine: only the 40 hex characters matter.
    const raw = String(body.wallet ?? "").trim().toLowerCase();
    if (!isAddress(raw, { strict: false })) return c.json({ error: "That wallet address isn't valid: it should be 0x followed by 40 characters (0-9, a-f)." }, 400);
    body.wallet = getAddress(raw);
    const perRequest = Number(body.perRequest), daily = Number(body.daily), maxOpen = Math.max(1, Number(body.maxOpen ?? 1));
    if (!(perRequest > 0) || !(daily >= perRequest)) return c.json({ error: "limits must be positive and daily ≥ per request" }, 400);
    const invite = token(12);
    db.prepare(
      `INSERT INTO staff (business_id, name, wallet, per_request, daily, max_open, invite_token, currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (business_id, wallet) DO UPDATE SET name = excluded.name, per_request = excluded.per_request, daily = excluded.daily, max_open = excluded.max_open, currency = excluded.currency, active = 1`,
    ).run(b.id, name, getAddress(body.wallet), perRequest, daily, maxOpen, invite, cur);
    const s = db.prepare("SELECT * FROM staff WHERE business_id = ? AND wallet = ?").get(b.id, getAddress(body.wallet)) as Staff;
    return c.json({ id: s.id, inviteLink: tg(`s_${s.invite_token}`), webLink: `/staff.html#${s.invite_token}` });
  });

  app.delete("/api/me/staff/:id", (c) => {
    const b = owner(c);
    if (!b) return c.json({ error: "unknown owner" }, 401);
    db.prepare("UPDATE staff SET active = 0 WHERE id = ? AND business_id = ?").run(Number(c.req.param("id")), b.id);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ staff web page

  app.get("/api/staff/:invite", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(s.business_id) as Business;
    const open = db.prepare("SELECT id, amount, currency, purpose, paid_at, pay_tx FROM requests WHERE staff_id = ? AND status = 'paid'").all(s.id);
    let left: number | null = null;
    if (b.policy) {
      const l = await d.engine.readLimits(b.policy as Address, s.wallet as Address).catch(() => null);
      if (l) left = fromUnits(l.dailyLeft);
    }
    return c.json({
      name: s.name, business: b.name, perRequest: s.per_request, daily: s.daily, leftToday: left, open,
      changeOwed: changeOwed(db, s.id), storeWallet: b.wallet, staffWallet: s.wallet,
      // Change owed in each currency it was paid in, with the token to send it back in.
      owed: owedByCurrency(db, s.id).map((o) => ({ ...o, token: { address: currency(o.currency).address, decimals: currency(o.currency).decimals } })),
      // What a v2 member can ask to be paid in, per request (their own currency first).
      currencies: b.version === 2 ? [memberCur(b, s), ...Object.keys(CURRENCIES).filter((k) => k !== memberCur(b, s))].map((k) => ({ code: k, address: currency(k).address, decimals: currency(k).decimals })) : [],
      version: b.version ?? 1, currency: memberCur(b, s),
      token: { address: currency(memberCur(b, s)).address, decimals: currency(memberCur(b, s)).decimals },
      history: db
        .prepare("SELECT id, amount, currency, usd_cost, purpose, category, status, receipt_amount, receipt_claimed, settle, settle_amount, pays_back, paid_back_by, rejections, pay_tx, retire_tx, created_at, paid_at, retired_at, bill_json IS NOT NULL AS bill FROM requests WHERE staff_id = ? ORDER BY created_at DESC LIMIT 20")
        .all(s.id),
      // A receipt the owner is checking, and over-spends the group still owes them.
      inReview: db.prepare("SELECT id, amount, currency, purpose, receipt_amount FROM requests WHERE staff_id = ? AND status = 'review'").all(s.id),
      owedToThem: owedToMember(db, s.id),
    });
  });

  // An indicative rate for the member's currency, so they can ask in their own money without doing the maths.
  app.get("/api/staff/:invite/rate", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(s.business_id) as Business;
    const asked = c.req.query("currency");
    const cur = b.version === 2 && asked && CURRENCIES[asked] ? asked : memberCur(b, s);
    if (b.version !== 2 || !b.policy) return c.json({ currency: cur, perUsd: null });
    return c.json({ currency: cur, perUsd: await indicativeRate(d.engine, b.wallet as Address, cur) });
  });

  app.post("/api/staff/:invite/ask", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const { text, currency: payIn } = await c.req.json<{ text?: string; currency?: string }>();
    const out = await ask(d.engine, s.id, String(text ?? "").slice(0, 200), undefined, payIn && CURRENCIES[payIn] ? payIn : undefined);
    return c.json({ ok: out.ok, message: out.message, status: out.request?.status, tx: out.request?.pay_tx });
  });

  /** Called by the staff page right after the wallet sends change back; marks it returned at once. */
  app.post("/api/staff/:invite/returned", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const { hash } = await c.req.json<{ hash?: string }>();
    if (!hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return c.json({ error: "transaction hash required" }, 400);
    const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(s.business_id) as Business;
    const amount = await recordReturnTx(db, b, s, hash as `0x${string}`).catch(() => 0);
    // A return in a payout currency goes back to USD₮ (or the owner is told how).
    if (amount > 0 && b.version === 2) void d.engine.sweep?.(b).catch(() => {});
    return c.json({ ok: amount > 0, amount, stillOwed: changeOwed(db, s.id), owed: owedByCurrency(db, s.id) });
  });

  /**
   * Receipts in two steps: read the photo and show the staff member what was read, then they confirm
   * (or correct) the amount and it's judged. A one-step upload with the photo still works.
   */
  const pendingReceipts = new Map<string, { staffId: number; bytes: Uint8Array; path: string; reading: any; at: number }>();
  const savePhoto = async (s: Staff, file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const dir = path.join(d.dataDir, "receipts");
    mkdirSync(dir, { recursive: true });
    const p = path.join(dir, `web-${s.id}-${Date.now()}.jpg`);
    writeFileSync(p, bytes);
    return { bytes, p };
  };

  app.post("/api/staff/:invite/receipt/read", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const file = (await c.req.formData()).get("photo");
    if (!(file instanceof File)) return c.json({ error: "a photo of the receipt is required" }, 400);
    if (file.size > 8_000_000) return c.json({ error: "photo too large" }, 413);
    const { bytes, p } = await savePhoto(s, file);
    const reading = d.engine.readReceipt ? await d.engine.readReceipt(bytes).catch(() => null) : null;
    const token = keccak256(bytes).slice(2, 26);
    for (const [k, v] of pendingReceipts) if (Date.now() - v.at > 15 * 60_000) pendingReceipts.delete(k);
    pendingReceipts.set(token, { staffId: s.id, bytes, path: p, reading, at: Date.now() });
    return c.json({ token, amount: reading?.amount ?? null, date: reading?.date ?? null, payee: reading?.payee ?? null });
  });

  app.post("/api/staff/:invite/receipt", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const form = await c.req.formData();
    const amount = Number(form.get("amount"));
    const token = String(form.get("token") ?? "");
    const held = token ? pendingReceipts.get(token) : undefined;
    if (held && held.staffId === s.id) {
      pendingReceipts.delete(token);
      // Judge the reading we already made; the confirmed amount is what the staff member claims.
      const engine = held.reading ? { ...d.engine, readReceipt: async () => held.reading } : d.engine;
      const out = await submitReceipt(engine, s.id, held.bytes, held.path, amount > 0 ? amount : null);
      return c.json({ ok: out.ok, message: out.message, status: out.request?.status, tx: out.request?.retire_tx });
    }
    const file = form.get("photo");
    if (!(file instanceof File)) return c.json({ error: token ? "that receipt expired, send the photo again" : "a photo of the receipt is required" }, 400);
    if (file.size > 8_000_000) return c.json({ error: "photo too large" }, 413);
    const { bytes, p } = await savePhoto(s, file);
    const out = await submitReceipt(d.engine, s.id, bytes, p, amount > 0 ? amount : null);
    return c.json({ ok: out.ok, message: out.message, status: out.request?.status, tx: out.request?.retire_tx });
  });

  // Prove a spend with the vendor payment itself: the member paid onchain and pastes that transaction's hash.
  app.post("/api/staff/:invite/retire-tx", async (c) => {
    const s = staffByInvite(c.req.param("invite"));
    if (!s) return c.json({ error: "unknown invite" }, 404);
    const { hash } = await c.req.json<{ hash?: string }>().catch(() => ({ hash: "" }));
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash ?? ""))) return c.json({ error: "That doesn't look like a transaction hash (0x and 64 characters)." }, 400);
    try {
      const out = await retireWithTx(d.engine, s.id, hash as `0x${string}`);
      return c.json({ ok: out.ok, message: out.message, status: out.request?.status, tx: out.request?.retire_tx });
    } catch (e: any) {
      // Usually a transaction that isn't mined (or visible to our node) yet: say so, and the page tries again.
      console.error("[retire-tx]", String(e?.shortMessage ?? e?.message ?? e).slice(0, 200));
      return c.json({ ok: false, pending: true, message: "I can't see that transaction on Celo yet. Give it a few seconds and try again." });
    }
  });

  // ------------------------------------------------------------ "try to fiddle it" (no money moves)

  const fiddleCache = new Map<string, { at: number; body: unknown }>();
  app.get("/api/demo/fiddle/:case", async (c) => {
    const which = c.req.param("case") as FiddleCase;
    if (!["over", "open", "dup", "stranger", "fair"].includes(which)) return c.json({ error: "unknown case" }, 404);
    const hit = fiddleCache.get(which);
    if (hit && Date.now() - hit.at < 60_000) return c.json(hit.body);
    const body = { demo: true, store: "Demo store · no real staff · nothing sent on Celo", steps: await fiddle(which) };
    fiddleCache.set(which, { at: Date.now(), body });
    return c.json(body);
  });

  // ------------------------------------------------------------ public proof + reports

  app.get("/api/proof", (c) => {
    const rows = db
      .prepare("SELECT t.hash, t.kind, t.detail, t.counterparty, t.team, t.verified, t.created_at, b.name AS business, b.wallet FROM txlog t LEFT JOIN businesses b ON b.id = t.business_id ORDER BY t.created_at DESC LIMIT 500")
      .all() as any[];
    // "test" or "real user" follows TEAM_WALLETS as it is now, so adding a wallet there re-tags its past rows too.
    const tagged = (wallet: string | null, stored: number) => (wallet && d.engine.isTeam ? (d.engine.isTeam(wallet) ? 1 : 0) : stored);
    for (const r of rows) {
      r.team = tagged(r.wallet, r.team);
      delete r.wallet;
    }
    const businesses = db.prepare("SELECT COUNT(*) AS n FROM businesses WHERE session_json IS NOT NULL").get() as { n: number };
    const paidStaff = {
      n: new Set(
        (db.prepare("SELECT t.counterparty, t.team, b.wallet FROM txlog t LEFT JOIN businesses b ON b.id = t.business_id WHERE t.kind = 'disburse'").all() as any[])
          .filter((x) => !tagged(x.wallet, x.team))
          .map((x) => String(x.counterparty).toLowerCase()),
      ).size,
    };
    const x402 = db.prepare("SELECT COUNT(*) AS n FROM txlog WHERE verified IS NOT NULL").get() as { n: number };
    // Stores and their ERC-8004 agent ids, our own test stores marked team, so the page can show identities honestly.
    const stores = (db.prepare("SELECT name, wallet, agent_id, session_json IS NOT NULL AS live, created_at FROM businesses ORDER BY created_at").all() as any[]).map((b) => ({
      name: b.name,
      wallet: b.wallet,
      agentId: b.agent_id ?? null,
      live: !!b.live,
      team: !!d.engine.isTeam?.(b.wallet),
      since: b.created_at,
    }));
    // Owner decisions that have no transaction of their own (a rejected receipt, change forgiven later): listed too,
    // so nothing about how an advance was settled is hidden. No member names; the group and the amounts.
    const fmtM = (code: string | null, n: number | null) => money(code ?? "cNGN", n ?? 0);
    const decisions = [
      ...(db.prepare(`SELECT d.created_at, d.decision, d.spent, r.amount, r.currency, r.purpose, b.name AS business, b.wallet FROM receipt_decisions d JOIN requests r ON r.id = d.request_id JOIN businesses b ON b.id = d.business_id WHERE d.decision = 'rejected' ORDER BY d.created_at DESC LIMIT 200`).all() as any[]).map((x) => ({
        created_at: x.created_at, business: x.business, team: !!d.engine.isTeam?.(x.wallet),
        what: `receipt rejected by the owner${x.spent != null ? ` (member said ${fmtM(x.currency, x.spent)})` : ""} for a ${fmtM(x.currency, x.amount)} advance (${x.purpose}); it stayed open`,
      })),
      ...(db.prepare(`SELECT f.created_at, f.amount, f.currency, b.name AS business, b.wallet FROM change_forgiven f JOIN businesses b ON b.id = f.business_id WHERE f.request_id IS NULL ORDER BY f.created_at DESC LIMIT 200`).all() as any[]).map((x) => ({
        created_at: x.created_at, business: x.business, team: !!d.engine.isTeam?.(x.wallet),
        what: `${fmtM(x.currency, x.amount)} change owed by a member, forgiven by the owner`,
      })),
    ].sort((a, b) => b.created_at - a.created_at);
    return c.json({ businesses: businesses.n, staffPaid: paidStaff.n, paidChecks: x402.n, transactions: rows, decisions, stores, attribution: ["altana", ...config.attributionCodes].join(",") });
  });

  app.get("/report/:token/:month", (c) => {
    const b = db.prepare("SELECT * FROM businesses WHERE owner_token = ?").get(c.req.param("token")) as Business | undefined;
    const raw = c.req.param("month");
    const csv = raw.endsWith(".csv");
    const month = csv ? raw.slice(0, -4) : raw;
    if (!b || !MONTH.test(month)) return c.text("Not found", 404);
    const book = buildBook(db, b, month);
    if (csv) {
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="imprest-${month}.csv"`);
      return c.body(bookCsv(book));
    }
    return c.html(bookHtml(book, `/report/${c.req.param("token")}/${month}.csv`));
  });

  // A printable receipt for one payout, for the owner or the member it was paid to.
  app.get("/slip/:key/:id", (c) => {
    const v = viewerFor(db, c.req.param("key"));
    const [r] = v ? records(db, v, Number(c.req.param("id"))) : [];
    if (!v || !r) return c.text("Not found", 404);
    return c.html(slipHtml(r, v, c.req.param("key")));
  });

  // Every payout so far as a printable statement (PDF from the print dialog).
  app.get("/statement/:key", (c) => {
    const v = viewerFor(db, c.req.param("key"));
    if (!v) return c.text("Not found", 404);
    return c.html(statementHtml(records(db, v), v, c.req.param("key")));
  });

  // Every payout so far as a spreadsheet: the whole group for the owner, their own for a member.
  app.get("/records/:file", (c) => {
    const file = c.req.param("file");
    if (!file.endsWith(".csv")) return c.text("Not found", 404);
    const key = file.slice(0, -4);
    const v = viewerFor(db, key);
    if (!v) return c.text("Not found", 404);
    const day = new Date().toISOString().slice(0, 10);
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="imprest-${v.owner ? "group" : "my"}-payouts-${day}.csv"`);
    return c.body(recordsCsv(records(db, v), config.publicUrl, key));
  });

  app.get("/receipt/:token/:id", (c) => {
    const b = db.prepare("SELECT * FROM businesses WHERE owner_token = ?").get(c.req.param("token")) as Business | undefined;
    const r = b && (db.prepare("SELECT receipt_path FROM requests WHERE id = ? AND business_id = ?").get(Number(c.req.param("id")), b.id) as { receipt_path: string } | undefined);
    if (!r?.receipt_path || !existsSync(r.receipt_path)) return c.text("Not found", 404);
    c.header("Content-Type", "image/jpeg");
    return c.body(readFileSync(r.receipt_path));
  });

  return app;
}
