import { test } from "node:test";
import assert from "node:assert/strict";
import { Bot } from "grammy";
import { openDb, now } from "../src/db.js";
import { installMenu, staffMenu } from "../src/menu.js";
import type { Deps } from "../src/engine.js";

const N = (n: number) => BigInt(n) * 1_000_000n;

function harness() {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at) VALUES ('Ade', '0x00000000000000000000000000000000000000b1', '0x00000000000000000000000000000000000000c1', '{}', 10000, 'T', ?)").run(now());
  db.prepare("INSERT INTO staff (business_id, name, tg_id, wallet, per_request, daily, invite_token) VALUES (1, 'Tunde', '42', '0x00000000000000000000000000000000000000a1', 20000, 30000, 'inv1')").run();
  const bills: any[] = [];
  const deps = {
    db, bufferNaira: 0,
    readLimits: async () => ({ active: true, openAdvances: 0, maxOpen: 1, perRequestUnits: N(20000), dailyLeft: N(30000), floatLeft: N(100000) }),
    payBill: async (_b: any, bill: any) => (bills.push(bill), { ok: true, status: "SUCCESS", message: "ok", requestId: "r", txHash: null, token: "1111-2222", raw: {} }),
  } as unknown as Deps;
  const bot = new Bot("1:x", { botInfo: { id: 1, is_bot: true, first_name: "b", username: "b" } as any });
  const sent: { text: string; buttons: string[] }[] = [];
  bot.api.config.use(async (_prev, method, payload: any) => {
    if (payload?.text) sent.push({ text: payload.text, buttons: (payload.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data ?? b.url) });
    return { ok: true, result: method === "sendMessage" ? { message_id: 1, date: 0, chat: { id: 42, type: "private" } } : true } as any;
  });
  const staff = () => db.prepare("SELECT * FROM staff WHERE id = 1").get() as any;
  const handleText = installMenu(bot, deps, { staffOf: () => staff(), menuFor: () => staffMenu(0), limitsText: async () => "limits", after: async () => {}, txLink: () => "", bills: true });
  bot.on("message:text", async (ctx) => void (await handleText(ctx, staff(), ctx.message.text)));
  let u = 0;
  const from = { id: 42, is_bot: false, first_name: "T" };
  const chat = { id: 42, type: "private" as const, first_name: "T" };
  const tap = (data: string) => bot.handleUpdate({ update_id: ++u, callback_query: { id: String(u), from, chat_instance: "c", data, message: { message_id: 1, date: 0, chat, text: "m" } } } as any);
  const type = (text: string) => bot.handleUpdate({ update_id: ++u, message: { message_id: u, date: 0, chat, from, text } } as any);
  return { tap, type, sent, bills, db, deps, last: () => sent[sent.length - 1] };
}

test("electricity by taps and typing, then a confirmation before paying", async () => {
  const h = harness();
  await h.tap("m:elec");
  assert.ok(h.last().buttons.includes("f:d:ibadan-electric"));
  await h.tap("f:d:ibadan-electric");
  await h.type("4501 2345 678");
  assert.ok(h.last().buttons.includes("f:a:5000"));
  await h.tap("f:a:5000");
  assert.match(h.last().text, /Please confirm[\s\S]*₦5,000 electricity \(ibadan\) for meter 45012345678/);
  assert.equal(h.bills.length, 0);
  await h.tap("f:ok");
  assert.equal(h.bills.length, 1);
  assert.match(h.last().text, /1111-2222/);
});

test("airtime rejects a bad number, and cancel pays nothing", async () => {
  const h = harness();
  await h.tap("m:air");
  await h.tap("f:n:mtn");
  await h.type("12345");
  assert.match(h.last().text, /doesn't look like a Nigerian number/);
  await h.type("0803 123 4567");
  await h.type("750");
  assert.match(h.last().text, /₦750 MTN airtime to 08031234567/);
  await h.tap("f:x");
  assert.match(h.last().text, /Cancelled/);
  assert.equal(h.bills.length, 0);
});

test("a bill typed in one go jumps to the confirmation", async () => {
  const h = harness();
  await h.type("airtime 500 glo 08051234567");
  assert.match(h.last().text, /Please confirm[\s\S]*₦500 GLO airtime/);
});

test("with bills switched off, the menu has no bill buttons and typed bills are ignored", () => {
  const off = JSON.stringify(staffMenu(0));
  assert.doesNotMatch(off, /m:air|m:elec/);
  assert.match(JSON.stringify(staffMenu(0, undefined, true)), /m:air/);
});

test("v2 Telegram: a member switches currency for one request; the confirmation and payout use it", async () => {
  const h = harness();
  h.db.prepare("UPDATE businesses SET version = 2, approval_over = 50").run();
  h.db.prepare("UPDATE staff SET currency = 'cNGN'").run();
  const paid: string[] = [];
  Object.assign(h.deps, {
    readLimits: async () => ({ active: true, openAdvances: 0, maxOpen: 1, perRequestUnits: N(50), dailyLeft: N(100), floatLeft: N(200) }),
    quoteFor: async () => { throw new Error("USD₮ needs no quote"); },
    run: async (_b: any, calls: any[]) => (paid.push(calls[0].data), "0x" + "11".repeat(32)),
  });
  await h.tap("m:cash");
  assert.match(h.last().text, /in cNGN/);
  assert.ok(h.last().buttons.includes("f:cur"));
  await h.tap("f:cur");
  assert.ok(h.last().buttons.includes("f:k:USDT"));
  await h.tap("f:k:USDT");
  assert.match(h.last().text, /How much do you need, in USD₮/);
  assert.ok(h.last().buttons.includes("f:a:20")); // dollar presets now
  await h.tap("f:a:20");
  await h.tap("f:c:utilities");
  await h.type("claude subscription");
  assert.match(h.last().text, /Please confirm:[\s\S]*\$20[\s\S]*in USD₮/);
  await h.tap("f:ok");
  assert.equal(paid.length, 1);
  const r = h.db.prepare("SELECT currency, amount, status FROM requests").get() as any;
  assert.deepEqual({ ...r }, { currency: "USDT", amount: 20, status: "paid" });
  // the next request starts from their own currency again
  await h.tap("m:cash");
  assert.match(h.last().text, /in cNGN/);
});

test("v1 stores don't offer a currency switch", async () => {
  const h = harness();
  await h.tap("m:cash");
  assert.ok(!h.last().buttons.includes("f:cur"));
});

test("an open advance adds a 'return it all' link to the menu", () => {
  const kb = staffMenu(0, undefined, false, "cNGN", "https://x/staff.html#inv&returnall=1");
  const urls = kb.inline_keyboard.flat().map((b: any) => b.url).filter(Boolean);
  assert.deepEqual(urls, ["https://x/staff.html#inv&returnall=1"]);
});

test("the menu has a status button that lists where the member stands", async () => {
  const kb = staffMenu(0);
  assert.ok(kb.inline_keyboard.flat().some((b: any) => b.callback_data === "m:status" && /My status/.test(b.text)));
});
