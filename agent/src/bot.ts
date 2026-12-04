import { Bot, InlineKeyboard, type Context } from "grammy";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Address } from "viem";
import { config } from "./config.js";
import { erc20Abi, fromUnits, publicClient, TOKENS } from "./chain.js";
import { ask, indicativeRate, decide, submitReceipt, decideReceipt, getRequest, retireWithTx, type Deps, type Outcome } from "./engine.js";
import { owedNow, owedByCurrency, scanChangeReturns } from "./onchain.js";
import { sweep } from "./sweep.js";
import { liveSweepDeps } from "./live.js";
import { InputFile } from "grammy";
import { fmt } from "./rules.js";
import { installMenu, staffMenu } from "./menu.js";
import { currency, limitMoney, memberCur, money, reqMoney } from "./currencies.js";
import type { Business, PettyRequest, Staff } from "./db.js";

const LOW_FLOAT_REQUESTS = Number(process.env.LOW_FLOAT_REQUESTS ?? "3");
/** A "Return change" button that opens the staff page (Telegram only accepts https links). */
const returnButton = (invite: string, owed: number, cur = "cNGN") =>
  config.publicUrl.startsWith("https://") && owed > 0
    ? new InlineKeyboard().url(`Return ${money(cur, owed)} change`, `${config.publicUrl}/staff.html#${invite}&return=1`)
    : undefined;
const tx = (h?: string | null) => (h ? `https://celoscan.io/tx/${h}` : "");

/** Days left on the agent's session key, from the stored session (null when there is none). */
export function keyDaysLeft(b: Business): number | null {
  if (!b.session_json) return null;
  const exp = Number(JSON.parse(b.session_json).expiry);
  return Number.isFinite(exp) && exp > 0 ? Math.floor((exp - Date.now() / 1000) / 86400) : null;
}

export type BotHooks = { decide(id: number, approve: boolean): Promise<Outcome>; receipt(id: number, accept: boolean): Promise<Outcome> };

export function makeBot(deps: Deps): Bot & { hooks: BotHooks } {
  const db = deps.db;
  const bot = new Bot(config.telegramToken());

  const staffOf = (ctx: Context) =>
    db.prepare("SELECT * FROM staff WHERE tg_id = ? AND active = 1").get(String(ctx.from?.id)) as Staff | undefined;
  const ownerOf = (ctx: Context) =>
    db.prepare("SELECT * FROM businesses WHERE owner_tg_id = ?").get(String(ctx.from?.id)) as Business | undefined;
  const business = (id: number) => db.prepare("SELECT * FROM businesses WHERE id = ?").get(id) as Business;
  const staffById = (id: number) => db.prepare("SELECT * FROM staff WHERE id = ?").get(id) as Staff;

  async function tellOwner(b: Business, text: string, keyboard?: InlineKeyboard) {
    if (!b.owner_tg_id) return;
    await bot.api.sendMessage(b.owner_tg_id, text, { reply_markup: keyboard, link_preview_options: { is_disabled: true } }).catch(() => {});
  }

  // Returned money goes back to USD₮: the engine calls this after a return, the tick every few minutes.
  const sweepDeps = { ...liveSweepDeps(db), tellOwner: (b: Business, text: string) => tellOwner(b, text) };
  deps.sweep = async (b: Business) => {
    await sweep(sweepDeps, b).catch((e) => console.error(`[sweep] ${b.name}:`, String(e?.message ?? e).slice(0, 200)));
  };

  // Warn the owner before the float runs dry, at most twice a day per store.
  const lastWarned = new Map<number, number>();
  async function warnIfLow(b: Business) {
    if (Date.now() - (lastWarned.get(b.id) ?? 0) < 12 * 3600_000) return;
    const [usdt, cngn] = await Promise.all(
      [TOKENS.USDT, TOKENS.cNGN].map((t) => publicClient.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [b.wallet as Address] })),
    ).catch(() => [0n, 0n]);
    if (b.version === 2) {
      // Teams: everything is priced in USD₮, so compare the float with the average dollar cost of a request.
      const avg = (db.prepare("SELECT AVG(usd_cost) AS a FROM requests WHERE business_id = ? AND paid_at IS NOT NULL AND usd_cost IS NOT NULL").get(b.id) as { a: number | null }).a ?? 20;
      const left = fromUnits(usdt);
      const n = Math.floor(left / Math.max(avg, 0.01));
      if (n >= LOW_FLOAT_REQUESTS) return;
      lastWarned.set(b.id, Date.now());
      return tellOwner(b, `Heads up: the float covers about ${n} more request${n === 1 ? "" : "s"} (${money("USDT", left)} USD₮ left). Top up USD₮ on Celo to ${b.wallet}`);
    }
    const avg = (db.prepare("SELECT AVG(amount) AS a FROM requests WHERE business_id = ? AND paid_at IS NOT NULL").get(b.id) as { a: number | null }).a ?? 2000;
    const nairaLeft = fromUnits(cngn) + fromUnits(usdt) * Number(process.env.NAIRA_PER_USD ?? "1440");
    const requestsLeft = Math.floor(nairaLeft / Math.max(avg, 1));
    if (requestsLeft >= LOW_FLOAT_REQUESTS) return;
    lastWarned.set(b.id, Date.now());
    await tellOwner(
      b,
      `Heads up: the float covers about ${requestsLeft} more request${requestsLeft === 1 ? "" : "s"} (≈ ₦${fmt(Math.round(nairaLeft))} left: ${fromUnits(usdt).toFixed(2)} USD₮ + ₦${fmt(fromUnits(cngn))} cNGN). Top up USD₮ on Celo to ${b.wallet}`,
    );
  }

  async function afterOutcome(r: PettyRequest | undefined, out: Outcome) {
    console.log(`[${new Date().toISOString().slice(11, 19)}] ${r ? `#${r.id} ${reqMoney(r, r.amount)} ${r.purpose} -> ${r.status}` : "no request"} | ${out.message.split("\n")[0]}`);
    if (!r) return;
    const b = business(r.business_id);
    const s = staffById(r.staff_id);
    if (r.status === "pending_approval") {
      const kb = new InlineKeyboard().text(`Approve ${reqMoney(r, r.amount)}`, `dec:${r.id}:y`).text("Decline", `dec:${r.id}:n`);
      await tellOwner(b, `${s.name} asks for ${reqMoney(r, r.amount)} (${r.category}): ${r.purpose}`, kb);
    } else if (r.status === "paid") {
      await tellOwner(b, `Paid ${s.name} ${reqMoney(r, r.amount)} for ${r.purpose}.\n${tx(r.pay_tx)}${r.convert_tx ? `\nTopped up cNGN from USD₮ first: ${tx(r.convert_tx)}` : ""}`);
      await warnIfLow(b);
    } else if (r.status === "failed") {
      await tellOwner(b, `Couldn't pay ${s.name} ${reqMoney(r, r.amount)} for ${r.purpose}: ${r.note ?? "unknown error"}`);
    } else if (r.status === "review") {
      const kb = new InlineKeyboard().text(`Accept ${reqMoney(r, r.receipt_amount ?? 0)}`, `rcpt:${r.id}:y`).text("Reject", `rcpt:${r.id}:n`);
      const caption = `${s.name}'s receipt for the ${reqMoney(r, r.amount)} ${r.purpose} advance needs you: ${r.review_reason ?? ""}${r.receipt_amount != null ? `\nThey say it was ${reqMoney(r, r.receipt_amount)}.` : ""}`;
      if (b.owner_tg_id && r.receipt_path) {
        await bot.api.sendPhoto(b.owner_tg_id, new InputFile(readFileSync(r.receipt_path)), { caption, reply_markup: r.receipt_amount != null ? kb : undefined }).catch(() => tellOwner(b, caption, kb));
      } else await tellOwner(b, caption, kb);
    } else if (r.status === "retired" && r.bill_json) {
      const token = (JSON.parse(r.receipt_reading ?? "{}") as { token?: string }).token;
      await tellOwner(b, `${s.name} paid a bill from the float: ${r.purpose}.${token ? `\nToken: ${token}` : ""}${r.pay_tx ? `\n${tx(r.pay_tx)}` : ""}`);
      await warnIfLow(b);
    } else if (r.status === "retired") {
      // Every receipt reaches the owner's eyes, not just the doubtful ones.
      const change = r.amount - (r.receipt_amount ?? 0);
      const reading = JSON.parse(r.receipt_reading ?? "{}") as { kind?: string; returned?: number };
      const back = reading.returned ?? 0;
      const text =
        reading.kind === "returned"
          ? `${s.name} returned the whole ${reqMoney(r, r.amount)} (${r.purpose}) to the team wallet; the advance is closed.${r.currency && r.currency !== "USDT" ? " It's being swapped back to USD₮." : ""}\n${tx(r.retire_tx)}`
          : `${s.name} retired ${reqMoney(r, r.amount)} with a receipt for ${reqMoney(r, r.receipt_amount ?? 0)}${back > 0 ? `; ${reqMoney(r, back)} sent back with it` : change > 0 ? `; ${reqMoney(r, change)} change to come back` : ""}.\n${tx(r.retire_tx)}`;
      if (b.owner_tg_id && r.receipt_path && existsSync(r.receipt_path)) {
        await bot.api.sendPhoto(b.owner_tg_id, new InputFile(readFileSync(r.receipt_path)), { caption: text }).catch(() => tellOwner(b, text));
      } else await tellOwner(b, text);
    }
    void out;
  }

  bot.command("start", async (ctx) => {
    const arg = ctx.match?.trim() ?? "";
    const me = String(ctx.from?.id);
    if (arg.startsWith("o_")) {
      const b = db.prepare("SELECT * FROM businesses WHERE owner_token = ?").get(arg.slice(2)) as Business | undefined;
      if (!b) return ctx.reply("That owner link isn't valid.");
      db.prepare("UPDATE businesses SET owner_tg_id = ? WHERE id = ?").run(me, b.id);
      return ctx.reply(`You're set as the owner of ${b.name}. I'll ask you before paying anything above ${limitMoney(b, b.approval_over)}, and tell you about every payment.\n\nTap below any time, or use /float and /report.`, { reply_markup: ownerMenu() });
    }
    if (arg.startsWith("s_")) {
      const s = db.prepare("SELECT * FROM staff WHERE invite_token = ?").get(arg.slice(2)) as Staff | undefined;
      if (!s) return ctx.reply("That invite link isn't valid.");
      if (s.tg_id && s.tg_id !== me) return ctx.reply("This invite has already been used. Ask the owner for a new one.");
      // One Telegram account is staff at one store at a time: an older link would answer instead of this one.
      db.prepare("UPDATE staff SET tg_id = NULL WHERE tg_id = ? AND id != ?").run(me, s.id);
      db.prepare("UPDATE staff SET tg_id = ? WHERE id = ?").run(me, s.id);
      const b = business(s.business_id);
      return ctx.reply(
        `Hi ${s.name}, you're on ${b.name}'s ${b.version === 2 ? "team float" : "petty cash"}: up to ${limitMoney(b, s.per_request)} per request, ${limitMoney(b, s.daily)} a day, paid in ${currency(memberCur(b, s)).name}.\n\nTap what you need below, or just type it ("40 team lunch"). Money goes to your wallet in ${currency(memberCur(b, s)).name}${config.bills ? "; airtime and light are paid straight to the biller" : ""}. After spending it, send the payment's transaction hash or a photo of the receipt.\n\n/menu brings these buttons back any time.`,
        { reply_markup: menuFor(s) },
      );
    }
    return ctx.reply("Imprest runs team spending: one dollar float, each member paid in their own currency. Ask your team's owner for your invite link.");
  });

  async function limitsText(s: Staff) {
    const b = business(s.business_id);
    const l = await deps.readLimits(b.policy as Address, s.wallet as Address);
    const m = (n: number) => limitMoney(b, n);
    const cur = memberCur(b, s);
    const rate = b.version === 2 && cur !== "USDT" ? await indicativeRate(deps, b.wallet as Address, cur) : null;
    const paidIn = b.version === 2
      ? ` You're paid in ${currency(cur).name}${rate ? `: about ${money(cur, Math.round(rate * 100) / 100)} per $1, so up to about ${money(cur, Math.floor(fromUnits(l.perRequestUnits) * rate))} per request. Ask in ${currency(cur).name}` : ""}.`
      : "";
    return `📊 Today you can still draw ${m(fromUnits(l.dailyLeft))} (up to ${m(fromUnits(l.perRequestUnits))} at a time). Open advances: ${l.openAdvances} of ${l.maxOpen}.${paidIn}`;
  }
  const returnUrl = (s: Staff) => (config.publicUrl.startsWith("https://") ? `${config.publicUrl}/staff.html#${s.invite_token}&return=1` : undefined);
  /** The member page with "send the whole advance back" open. */
  const returnAllUrl = (s: Staff) => (config.publicUrl.startsWith("https://") ? `${config.publicUrl}/staff.html#${s.invite_token}&returnall=1` : undefined);
  const menuFor = (s: Staff) => {
    const o = owedNow(db, s.id);
    const open = db.prepare("SELECT 1 FROM requests WHERE staff_id = ? AND status = 'paid'").get(s.id);
    return staffMenu(o?.amount ?? 0, returnUrl(s), config.bills, o?.currency ?? memberCur(business(s.business_id), s), open ? returnAllUrl(s) : undefined);
  };
  const handleText = installMenu(bot, deps, { staffOf, menuFor, limitsText, after: (r, out) => afterOutcome(r, out), txLink: tx, bills: config.bills });

  bot.command("limits", async (ctx) => {
    const s = staffOf(ctx);
    if (!s) return ctx.reply("You're not on a team yet. Ask the owner for your invite link.");
    return ctx.reply(await limitsText(s));
  });

  async function floatText(b: Business) {
    const [usdt, cngn] = await Promise.all(
      [TOKENS.USDT, TOKENS.cNGN].map((t) => publicClient.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [b.wallet as Address] })),
    );
    const since = Math.floor(Date.now() / 86_400_000) * 86_400;
    const today = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM requests WHERE business_id = ? AND paid_at >= ?").get(b.id, since) as { t: number };
    const open = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS t FROM requests WHERE business_id = ? AND status = 'paid'").get(b.id) as { n: number; t: number };
    if (b.version === 2) {
      const t2 = db.prepare("SELECT COALESCE(SUM(usd_cost),0) AS t FROM requests WHERE business_id = ? AND paid_at >= ? AND currency IS NOT NULL").get(b.id, since) as { t: number };
      const o2 = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(usd_cost),0) AS t FROM requests WHERE business_id = ? AND status = 'paid' AND currency IS NOT NULL").get(b.id) as { n: number; t: number };
      return `💰 ${b.name} float\n${money("USDT", fromUnits(usdt))} USD₮\nPaid out today: ${money("USDT", t2.t)}\nOpen advances: ${o2.n} (${money("USDT", o2.t)}) waiting for proof`;
    }
    return `💰 ${b.name} float\nUSD₮ ${fromUnits(usdt).toFixed(2)}  ·  cNGN ₦${fmt(fromUnits(cngn))}\nPaid out today: ₦${fmt(today.t)}\nOpen advances: ${open.n} (₦${fmt(open.t)}) waiting for receipts`;
  }
  const reportText = (b: Business) => {
    const month = new Date().toISOString().slice(0, 7);
    return `📒 Spending book for ${month}:\n${config.publicUrl}/report/${b.owner_token}/${month}`;
  };
  const ownerMenu = () => new InlineKeyboard().text("💰 Float", "o:float").text("📒 This month's book", "o:report");

  bot.command("float", async (ctx) => {
    const b = ownerOf(ctx);
    if (!b) return ctx.reply("Only the owner can see the float.");
    return ctx.reply(await floatText(b), { reply_markup: ownerMenu() });
  });

  bot.command("report", async (ctx) => {
    const b = ownerOf(ctx);
    if (!b) return ctx.reply("Only the owner can get the report.");
    return ctx.reply(reportText(b), { link_preview_options: { is_disabled: true }, reply_markup: ownerMenu() });
  });

  bot.callbackQuery(/^o:(float|report)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const b = ownerOf(ctx);
    if (!b) return;
    const text = ctx.match![1] === "float" ? await floatText(b) : reportText(b);
    return ctx.reply(text, { link_preview_options: { is_disabled: true }, reply_markup: ownerMenu() });
  });

  /** The owner's decision on a request, from Telegram or the web: pay or decline, tell the staff member, log it. */
  async function ownerDecides(id: number, approve: boolean): Promise<Outcome> {
    const r = getRequest(deps, id);
    if (!r) return { ok: false, message: "No such request." };
    const out = await decide(deps, id, approve);
    const s = staffById(r.staff_id);
    if (out.ok && s.tg_id) await bot.api.sendMessage(s.tg_id, approve ? out.message : `The owner declined ${reqMoney(r, r.amount)} for ${r.purpose}.`).catch(() => {});
    await afterOutcome(out.request, out);
    return out;
  }

  /** The owner's call on a doubtful receipt, from Telegram or the web. */
  async function ownerDecidesReceipt(id: number, accept: boolean): Promise<Outcome> {
    const r = getRequest(deps, id);
    if (!r) return { ok: false, message: "No such request." };
    const out = await decideReceipt(deps, id, accept);
    const s = staffById(r.staff_id);
    if (out.ok && s.tg_id)
      await bot.api
        .sendMessage(s.tg_id, accept ? `The owner accepted your receipt. ${out.message}` : `The owner rejected your receipt for ${reqMoney(r, r.amount)} ${r.purpose}. Send the right one.`)
        .catch(() => {});
    await afterOutcome(out.request, out);
    return out;
  }

  bot.callbackQuery(/^dec:(\d+):(y|n)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const r = getRequest(deps, id);
    const b = r && business(r.business_id);
    if (!r || !b || b.owner_tg_id !== String(ctx.from.id)) return ctx.answerCallbackQuery({ text: "Not yours to decide." });
    await ctx.answerCallbackQuery({ text: ctx.match[2] === "y" ? "Paying…" : "Declined" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ownerDecides(id, ctx.match[2] === "y");
  });

  bot.callbackQuery(/^rcpt:(\d+):(y|n)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const r = getRequest(deps, id);
    const b = r && business(r.business_id);
    if (!r || !b || b.owner_tg_id !== String(ctx.from.id)) return ctx.answerCallbackQuery({ text: "Not yours to decide." });
    await ctx.answerCallbackQuery({ text: ctx.match[2] === "y" ? "Retiring…" : "Rejected" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ownerDecidesReceipt(id, ctx.match[2] === "y");
  });

  async function saveReceipt(ctx: Context): Promise<{ file: string; bytes: Uint8Array }> {
    const photo = ctx.message!.photo!.at(-1)!;
    const f = await ctx.api.getFile(photo.file_id);
    const res = await fetch(`https://api.telegram.org/file/bot${config.telegramToken()}/${f.file_path}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const dir = path.join(config.dataDir, "receipts");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${ctx.from!.id}-${Date.now()}.jpg`);
    writeFileSync(file, bytes);
    return { file, bytes };
  }

  async function doReceipt(ctx: Context, s: Staff, saved: { file: string; bytes: Uint8Array }, claimed: number | null) {
    await ctx.replyWithChatAction("typing");
    const out = await submitReceipt(deps, s.id, saved.bytes, saved.file, claimed);
    const o = out.request?.status === "retired" ? owedNow(db, s.id) : null;
    await ctx.reply(out.message + (out.request?.retire_tx && out.request.status === "retired" ? `\n${tx(out.request.retire_tx)}` : ""), {
      link_preview_options: { is_disabled: true },
      reply_markup: returnButton(s.invite_token, o?.amount ?? 0, o?.currency ?? memberCur(business(s.business_id), s)),
    });
    await afterOutcome(out.request, out);
  }

  /**
   * Receipts are read first and the staff member confirms the amount (as on the web) before it's judged.
   * A caption with the amount skips the question.
   */
  const pendingReceipts = new Map<string, { s: Staff; saved: { file: string; bytes: Uint8Array }; reading: any; at: number; typing?: boolean }>();
  const judgeHeld = async (ctx: Context, key: string, claimed: number | null) => {
    const p = pendingReceipts.get(key);
    if (!p) return ctx.reply("That receipt timed out. Send the photo again.");
    pendingReceipts.delete(key);
    const held = p.reading ? { ...deps, readReceipt: async () => p.reading } : deps;
    await ctx.replyWithChatAction("typing").catch(() => {});
    const out = await submitReceipt(held, p.s.id, p.saved.bytes, p.saved.file, claimed);
    const o = out.request?.status === "retired" ? owedNow(db, p.s.id) : null;
    await ctx.reply(out.message + (out.request?.retire_tx && out.request.status === "retired" ? `\n${tx(out.request.retire_tx)}` : ""), {
      link_preview_options: { is_disabled: true },
      reply_markup: returnButton(p.s.invite_token, o?.amount ?? 0, o?.currency ?? memberCur(business(p.s.business_id), p.s)),
    });
    await afterOutcome(out.request, out);
  };

  bot.on("message:photo", async (ctx) => {
    const s = staffOf(ctx);
    if (!s) return ctx.reply("You're not on a team yet. Ask the owner for your invite link.");
    const saved = await saveReceipt(ctx);
    const n = Number((ctx.message.caption ?? "").replace(/[^\d.]/g, ""));
    await ctx.reply("Reading your receipt…");
    if (n > 0 || !deps.readReceipt) return doReceipt(ctx, s, saved, n > 0 ? n : null);
    const reading = await deps.readReceipt(saved.bytes).catch(() => null);
    const key = String(ctx.from!.id);
    pendingReceipts.set(key, { s, saved, reading, at: Date.now() });
    const amount = reading?.amount ?? null;
    if (amount == null) {
      pendingReceipts.get(key)!.typing = true;
      return ctx.reply("I couldn't read the total on that receipt. Type the amount it shows (e.g. 1500).");
    }
    const details = [reading!.date, reading!.payee].filter(Boolean).join(" · ");
    const p0 = (db.prepare("SELECT currency FROM requests WHERE staff_id = ? AND status IN ('paid','review') ORDER BY id DESC").get(s.id) as { currency: string | null } | undefined) ?? {};
    return ctx.reply(`I read ${reqMoney(p0, amount)}${details ? ` · ${details}` : ""}. Is that the total on the receipt?`, {
      reply_markup: new InlineKeyboard().text(`✅ Yes, ${reqMoney(p0, amount)}`, "rc:y").text("✏️ Different amount", "rc:n"),
    });
  });

  bot.callbackQuery(/^rc:(y|n)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
    const key = String(ctx.from.id);
    const p = pendingReceipts.get(key);
    if (!p || Date.now() - p.at > 15 * 60_000) return ctx.reply("That receipt timed out. Send the photo again.");
    if (ctx.match[1] === "n") {
      p.typing = true;
      return ctx.reply("Type the amount on the receipt (e.g. 1500).");
    }
    return judgeHeld(ctx, key, p.reading?.amount ?? null);
  });

  bot.on("message:text", async (ctx) => {
    const s = staffOf(ctx);
    if (!s) return ctx.reply("You're not on a team yet. Ask the owner for your invite link.");
    const waiting = pendingReceipts.get(String(ctx.from.id));
    if (waiting?.typing) {
      const n = Number(ctx.message.text.replace(/[^\d.]/g, ""));
      if (!(n > 0)) return ctx.reply("Type just the amount on the receipt, e.g. 1500.");
      return judgeHeld(ctx, String(ctx.from.id), n);
    }
    const hash = ctx.message.text.trim().match(/^0x[0-9a-fA-F]{64}$/)?.[0];
    if (hash) {
      await ctx.replyWithChatAction("typing");
      const out = await retireWithTx(deps, s.id, hash as `0x${string}`);
      await ctx.reply(out.message + (out.request?.status === "retired" && out.request.retire_tx ? `\n${tx(out.request.retire_tx)}` : ""), { link_preview_options: { is_disabled: true } });
      return afterOutcome(out.request, out);
    }
    if (await handleText(ctx, s, ctx.message.text)) return;
    const o = owedNow(db, s.id);
    const owed = o?.amount ?? 0;
    if (o && owed > 0) {
      const b = business(s.business_id);
      const cur = o.currency;
      await ctx.reply(`Reminder: you still owe ${money(cur, owed)} change. Tap below to send it back, or send ${currency(cur).name} to ${b.wallet} and I'll mark it returned.`, {
        reply_markup: returnButton(s.invite_token, owed, cur),
      });
    }
    await ctx.replyWithChatAction("typing");
    const out = await ask(deps, s.id, ctx.message.text);
    await ctx.reply(out.message + (out.request?.pay_tx ? `\n${tx(out.request.pay_tx)}` : ""), { link_preview_options: { is_disabled: true }, reply_markup: out.ok ? undefined : menuFor(s) });
    await afterOutcome(out.request, out);
  });

  void bot.api
    .setMyCommands([
      { command: "menu", description: config.bills ? "Ask for cash, buy airtime, pay for light" : "Ask for cash, send a receipt, see your limits" },
      { command: "limits", description: "What you can still draw today" },
      { command: "float", description: "Owner: float balance and today's spending" },
      { command: "report", description: "Owner: this month's spending book" },
    ])
    .catch(() => {});

  bot.catch((err) => console.error("bot error:", err.message));

  /** Every few minutes: record change sent back. Mondays ~08:00 Lagos: weekly summary to owners. */
  async function tick() {
    const live = db.prepare("SELECT * FROM businesses WHERE policy IS NOT NULL").all() as Business[];
    for (const b of live) {
      try {
        const returns = await scanChangeReturns(db, b);
        for (const r of returns) {
          // The whole open advance sent back (without the hash pasted): close it as returned in full.
          const open = db.prepare("SELECT * FROM requests WHERE staff_id = ? AND status = 'paid' ORDER BY paid_at ASC LIMIT 1").get(r.staff.id) as PettyRequest | undefined;
          if (open && (open.currency ?? "cNGN") === (b.version === 2 ? r.currency : "cNGN") && r.amount + 0.005 >= open.amount) {
            const out = await retireWithTx(deps, r.staff.id, r.hash as `0x${string}`).catch(() => null);
            if (out?.ok) {
              if (r.staff.tg_id) await bot.api.sendMessage(r.staff.tg_id, out.message).catch(() => {});
              await afterOutcome(out.request, out);
              continue;
            }
          }
          const cur = r.currency;
          const left = owedByCurrency(db, r.staff.id).find((x) => x.currency === cur)?.amount ?? 0;
          await tellOwner(b, `${r.staff.name} sent ${money(cur, r.amount)} back to the float. Still owed: ${money(cur, left)}.\n${tx(r.hash)}`);
          if (r.staff.tg_id) await bot.api.sendMessage(r.staff.tg_id, `Got your ${money(cur, r.amount)} back. Thanks.`).catch(() => {});
        }
        // Anything returned in a payout currency goes back to USD₮ (or the owner is told how).
        if (b.version === 2) await deps.sweep?.(b);
      } catch (e: any) {
        console.error(`[change scan] ${b.name}:`, String(e?.shortMessage ?? e?.message ?? e).slice(0, 160));
      }
    }
    // Warn the owner (once a day) when the agent's 30-day key has 3 days or less left.
    db.exec("CREATE TABLE IF NOT EXISTS expiry_warnings (business_id INTEGER, day TEXT, PRIMARY KEY (business_id, day))");
    for (const b of live) {
      const left = keyDaysLeft(b);
      if (left == null || left > 3 || !b.owner_tg_id) continue;
      if (!db.prepare("INSERT OR IGNORE INTO expiry_warnings (business_id, day) VALUES (?, ?)").run(b.id, new Date().toISOString().slice(0, 10)).changes) continue;
      await tellOwner(
        b,
        left <= 0
          ? `The agent's key for ${b.name} has expired, so it can't pay anyone. Switch it on again from the owner page: ${config.publicUrl}/owner.html`
          : `The agent's key for ${b.name} expires in ${left} day${left === 1 ? "" : "s"}. Switch it on again from the owner page before then so payouts don't stop: ${config.publicUrl}/owner.html`,
      );
    }
    const t = new Date(Date.now() + 3600_000); // Lagos time
    if (t.getUTCDay() !== 1 || t.getUTCHours() !== 8) return;
    db.exec("CREATE TABLE IF NOT EXISTS summaries (business_id INTEGER, week TEXT, PRIMARY KEY (business_id, week))");
    const week = t.toISOString().slice(0, 10);
    for (const b of live) {
      if (!b.owner_tg_id) continue;
      if (!db.prepare("INSERT OR IGNORE INTO summaries (business_id, week) VALUES (?, ?)").run(b.id, week).changes) continue;
      const since = Math.floor(Date.now() / 1000) - 7 * 86400;
      // Teams total in dollars (each request's USD₮ cost); v1 stores in naira.
      const v2 = b.version === 2;
      const col = v2 ? "usd_cost" : "amount";
      const only = v2 ? "AND currency IS NOT NULL" : "AND currency IS NULL";
      const paid = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${col}),0) AS t FROM requests WHERE business_id = ? AND paid_at >= ? ${only}`).get(b.id, since) as { n: number; t: number };
      const retired = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${v2 ? "usd_cost * receipt_amount / amount" : "receipt_amount"}),0) AS t FROM requests WHERE business_id = ? AND retired_at >= ? ${only}`).get(b.id, since) as { n: number; t: number };
      const open = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${col}),0) AS t FROM requests WHERE business_id = ? AND status IN ('paid','review') ${only}`).get(b.id) as { n: number; t: number };
      const staff = db.prepare("SELECT * FROM staff WHERE business_id = ? AND active = 1").all(b.id) as Staff[];
      const owed = staff.flatMap((x) => owedByCurrency(db, x.id).map((o) => ({ name: x.name, owed: o.amount, cur: o.currency })));
      const m = (n: number) => limitMoney(b, n);
      const month = new Date().toISOString().slice(0, 7);
      await tellOwner(
        b,
        `${b.name} · last 7 days\nPaid out: ${m(paid.t)} in ${paid.n} advance(s)\nProven spends: ${m(retired.t)} (${retired.n})\nStill open: ${open.n} (${m(open.t)})` +
          (owed.length ? `\nChange owed: ${owed.map((x) => `${x.name} ${money(x.cur, x.owed)}`).join(", ")}` : "") +
          `\nBook: ${config.publicUrl}/report/${b.owner_token}/${month}`,
      );
    }
  }
  setInterval(() => void tick(), 5 * 60_000);
  setTimeout(() => void tick(), 20_000);
  return Object.assign(bot, { hooks: { decide: ownerDecides, receipt: ownerDecidesReceipt } });
}
