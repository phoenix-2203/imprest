import { Bot, InlineKeyboard, type Context } from "grammy";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Address } from "viem";
import { config } from "./config.js";
import { erc20Abi, fromUnits, publicClient, TOKENS } from "./chain.js";
import { ask, decide, submitReceipt, decideReceipt, getRequest, retireWithTx, type Deps, type Outcome } from "./engine.js";
import { changeOwed, scanChangeReturns } from "./onchain.js";
import { InputFile } from "grammy";
import { fmt } from "./rules.js";
import type { Business, PettyRequest, Staff } from "./db.js";

const NAIRA_PER_USD = Number(process.env.NAIRA_PER_USD ?? "1440"); // rough, for the low-float warning only
const LOW_FLOAT_REQUESTS = Number(process.env.LOW_FLOAT_REQUESTS ?? "3");
/** A "Return change" button that opens the staff page (Telegram only accepts https links). */
const returnButton = (invite: string, owed: number) =>
  config.publicUrl.startsWith("https://") && owed > 0
    ? new InlineKeyboard().url(`Return ₦${owed.toLocaleString("en-NG")} change`, `${config.publicUrl}/staff.html#${invite}&return=1`)
    : undefined;
const tx = (h?: string | null) => (h ? `https://celoscan.io/tx/${h}` : "");

export function makeBot(deps: Deps): Bot {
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

  // Warn the owner before the float runs dry, at most twice a day per store.
  const lastWarned = new Map<number, number>();
  async function warnIfLow(b: Business) {
    if (Date.now() - (lastWarned.get(b.id) ?? 0) < 12 * 3600_000) return;
    const [usdt, cngn] = await Promise.all(
      [TOKENS.USDT, TOKENS.cNGN].map((t) => publicClient.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [b.wallet as Address] })),
    ).catch(() => [0n, 0n]);
    const avg = (db.prepare("SELECT AVG(amount) AS a FROM requests WHERE business_id = ? AND paid_at IS NOT NULL").get(b.id) as { a: number | null }).a ?? 2000;
    const nairaLeft = fromUnits(cngn) + fromUnits(usdt) * NAIRA_PER_USD;
    const requestsLeft = Math.floor(nairaLeft / Math.max(avg, 1));
    if (requestsLeft >= LOW_FLOAT_REQUESTS) return;
    lastWarned.set(b.id, Date.now());
    await tellOwner(
      b,
      `Heads up: the float covers about ${requestsLeft} more request${requestsLeft === 1 ? "" : "s"} (≈ ₦${fmt(Math.round(nairaLeft))} left: ${fromUnits(usdt).toFixed(2)} USD₮ + ₦${fmt(fromUnits(cngn))} cNGN). Top up USD₮ on Celo to ${b.wallet}`,
    );
  }

  async function afterOutcome(r: PettyRequest | undefined, out: Outcome) {
    console.log(`[${new Date().toISOString().slice(11, 19)}] ${r ? `#${r.id} ₦${r.amount} ${r.purpose} -> ${r.status}` : "no request"} | ${out.message.split("\n")[0]}`);
    if (!r) return;
    const b = business(r.business_id);
    const s = staffById(r.staff_id);
    if (r.status === "pending_approval") {
      const kb = new InlineKeyboard().text(`Approve ₦${fmt(r.amount)}`, `dec:${r.id}:y`).text("Decline", `dec:${r.id}:n`);
      await tellOwner(b, `${s.name} asks for ₦${fmt(r.amount)} (${r.category}): ${r.purpose}`, kb);
    } else if (r.status === "paid") {
      await tellOwner(b, `Paid ${s.name} ₦${fmt(r.amount)} for ${r.purpose}.\n${tx(r.pay_tx)}${r.convert_tx ? `\nTopped up cNGN from USD₮ first: ${tx(r.convert_tx)}` : ""}`);
      await warnIfLow(b);
    } else if (r.status === "failed") {
      await tellOwner(b, `Couldn't pay ${s.name} ₦${fmt(r.amount)} for ${r.purpose}: ${r.note ?? "unknown error"}`);
    } else if (r.status === "review") {
      const kb = new InlineKeyboard().text(`Accept ₦${fmt(r.receipt_amount ?? 0)}`, `rcpt:${r.id}:y`).text("Reject", `rcpt:${r.id}:n`);
      const caption = `${s.name}'s receipt for the ₦${fmt(r.amount)} ${r.purpose} advance needs you: ${r.review_reason ?? ""}${r.receipt_amount != null ? `\nThey say it was ₦${fmt(r.receipt_amount)}.` : ""}`;
      if (b.owner_tg_id && r.receipt_path) {
        await bot.api.sendPhoto(b.owner_tg_id, new InputFile(readFileSync(r.receipt_path)), { caption, reply_markup: r.receipt_amount != null ? kb : undefined }).catch(() => tellOwner(b, caption, kb));
      } else await tellOwner(b, caption, kb);
    } else if (r.status === "retired") {
      // Every receipt reaches the owner's eyes, not just the doubtful ones.
      const change = r.amount - (r.receipt_amount ?? 0);
      const text = `${s.name} retired ₦${fmt(r.amount)} with a receipt for ₦${fmt(r.receipt_amount ?? 0)}${change > 0 ? `; ₦${fmt(change)} change to come back` : ""}.\n${tx(r.retire_tx)}`;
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
      return ctx.reply(`You're set as the owner of ${b.name}. I'll ask you before paying anything above ₦${fmt(b.approval_over)}, and tell you about every payment.\n\n/float shows the float and today's spending.\n/report gets this month's petty cash book.`);
    }
    if (arg.startsWith("s_")) {
      const s = db.prepare("SELECT * FROM staff WHERE invite_token = ?").get(arg.slice(2)) as Staff | undefined;
      if (!s) return ctx.reply("That invite link isn't valid.");
      if (s.tg_id && s.tg_id !== me) return ctx.reply("This invite has already been used. Ask the owner for a new one.");
      db.prepare("UPDATE staff SET tg_id = ? WHERE id = ?").run(me, s.id);
      const b = business(s.business_id);
      return ctx.reply(
        `Hi ${s.name}, you're on ${b.name}'s petty cash. Up to ₦${fmt(s.per_request)} per request, ₦${fmt(s.daily)} a day.\n\nJust type what you need, e.g. "8000 diesel for generator". I'll send cNGN to your wallet.\nAfter spending, send a photo of the receipt. I read the amount myself (add it as a caption if you like, and I'll check it matches). Paid the vendor in cNGN? Just send me the transaction hash instead.\n\n/limits shows what you have left today.`,
      );
    }
    return ctx.reply("Imprest runs petty cash for small businesses. Ask your employer for your invite link.");
  });

  bot.command("limits", async (ctx) => {
    const s = staffOf(ctx);
    if (!s) return ctx.reply("You're not on a petty cash list yet.");
    const b = business(s.business_id);
    const l = await deps.readLimits(b.policy as Address, s.wallet as Address);
    return ctx.reply(`Today you can still draw ₦${fmt(fromUnits(l.dailyLeft))} (up to ₦${fmt(fromUnits(l.perRequestUnits))} at a time). Open advances: ${l.openAdvances} of ${l.maxOpen}.`);
  });

  bot.command("float", async (ctx) => {
    const b = ownerOf(ctx);
    if (!b) return ctx.reply("Only the owner can see the float.");
    const [usdt, cngn] = await Promise.all(
      [TOKENS.USDT, TOKENS.cNGN].map((t) => publicClient.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [b.wallet as Address] })),
    );
    const since = Math.floor(Date.now() / 86_400_000) * 86_400;
    const today = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM requests WHERE business_id = ? AND paid_at >= ?").get(b.id, since) as { t: number };
    const open = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS t FROM requests WHERE business_id = ? AND status = 'paid'").get(b.id) as { n: number; t: number };
    return ctx.reply(
      `${b.name} float\nUSD₮ ${fromUnits(usdt).toFixed(2)}  ·  cNGN ₦${fmt(fromUnits(cngn))}\nPaid out today: ₦${fmt(today.t)}\nOpen advances: ${open.n} (₦${fmt(open.t)}) waiting for receipts`,
    );
  });

  bot.command("report", async (ctx) => {
    const b = ownerOf(ctx);
    if (!b) return ctx.reply("Only the owner can get the report.");
    const month = new Date().toISOString().slice(0, 7);
    return ctx.reply(`Petty cash book for ${month}:\n${config.publicUrl}/report/${b.owner_token}/${month}`, { link_preview_options: { is_disabled: true } });
  });

  bot.callbackQuery(/^dec:(\d+):(y|n)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const r = getRequest(deps, id);
    const b = r && business(r.business_id);
    if (!r || !b || b.owner_tg_id !== String(ctx.from.id)) return ctx.answerCallbackQuery({ text: "Not yours to decide." });
    await ctx.answerCallbackQuery({ text: ctx.match[2] === "y" ? "Paying…" : "Declined" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    const out = await decide(deps, id, ctx.match[2] === "y");
    const s = staffById(r.staff_id);
    if (s.tg_id) await bot.api.sendMessage(s.tg_id, ctx.match[2] === "y" ? out.message : `The owner declined ₦${fmt(r.amount)} for ${r.purpose}.`).catch(() => {});
    await afterOutcome(out.request, out);
  });

  bot.callbackQuery(/^rcpt:(\d+):(y|n)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const r = getRequest(deps, id);
    const b = r && business(r.business_id);
    if (!r || !b || b.owner_tg_id !== String(ctx.from.id)) return ctx.answerCallbackQuery({ text: "Not yours to decide." });
    await ctx.answerCallbackQuery({ text: ctx.match[2] === "y" ? "Retiring…" : "Rejected" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    const out = await decideReceipt(deps, id, ctx.match[2] === "y");
    const s = staffById(r.staff_id);
    if (s.tg_id)
      await bot.api
        .sendMessage(s.tg_id, ctx.match[2] === "y" ? `The owner accepted your receipt. ${out.message}` : `The owner rejected your receipt for ₦${fmt(r.amount)} ${r.purpose}. Send the right one.`)
        .catch(() => {});
    await afterOutcome(out.request, out);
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
    const owedNow = out.request?.status === "retired" ? changeOwed(db, s.id) : 0;
    await ctx.reply(out.message + (out.request?.retire_tx && out.request.status === "retired" ? `\n${tx(out.request.retire_tx)}` : ""), {
      link_preview_options: { is_disabled: true },
      reply_markup: returnButton(s.invite_token, owedNow),
    });
    await afterOutcome(out.request, out);
  }

  bot.on("message:photo", async (ctx) => {
    const s = staffOf(ctx);
    if (!s) return ctx.reply("You're not on a petty cash list yet.");
    const saved = await saveReceipt(ctx);
    const n = Number((ctx.message.caption ?? "").replace(/[₦,\s]/g, ""));
    await ctx.reply("Reading your receipt…");
    return doReceipt(ctx, s, saved, n > 0 ? n : null);
  });

  bot.on("message:text", async (ctx) => {
    const s = staffOf(ctx);
    if (!s) return ctx.reply("You're not on a petty cash list yet. Ask your employer for your invite link.");
    const hash = ctx.message.text.trim().match(/^0x[0-9a-fA-F]{64}$/)?.[0];
    if (hash) {
      await ctx.replyWithChatAction("typing");
      const out = await retireWithTx(deps, s.id, hash as `0x${string}`);
      await ctx.reply(out.message + (out.request?.status === "retired" && out.request.retire_tx ? `\n${tx(out.request.retire_tx)}` : ""), { link_preview_options: { is_disabled: true } });
      return afterOutcome(out.request, out);
    }
    const owed = changeOwed(db, s.id);
    if (owed > 0) {
      const b = business(s.business_id);
      await ctx.reply(`Reminder: you still owe ₦${fmt(owed)} change. Tap below to send it back, or send cNGN to ${b.wallet} and I'll mark it returned.`, {
        reply_markup: returnButton(s.invite_token, owed),
      });
    }
    await ctx.replyWithChatAction("typing");
    const out = await ask(deps, s.id, ctx.message.text);
    await ctx.reply(out.message + (out.request?.pay_tx ? `\n${tx(out.request.pay_tx)}` : ""), { link_preview_options: { is_disabled: true } });
    await afterOutcome(out.request, out);
  });

  bot.catch((err) => console.error("bot error:", err.message));

  /** Every few minutes: record change sent back. Mondays ~08:00 Lagos: weekly summary to owners. */
  async function tick() {
    const live = db.prepare("SELECT * FROM businesses WHERE policy IS NOT NULL").all() as Business[];
    for (const b of live) {
      try {
        for (const r of await scanChangeReturns(db, b)) {
          await tellOwner(b, `${r.staff.name} returned ₦${fmt(r.amount)} change to the float. Still owed: ₦${fmt(changeOwed(db, r.staff.id))}.\n${tx(r.hash)}`);
          if (r.staff.tg_id) await bot.api.sendMessage(r.staff.tg_id, `Got your ₦${fmt(r.amount)} change back. Thanks.`).catch(() => {});
        }
      } catch (e: any) {
        console.error(`[change scan] ${b.name}:`, String(e?.shortMessage ?? e?.message ?? e).slice(0, 160));
      }
    }
    const t = new Date(Date.now() + 3600_000); // Lagos time
    if (t.getUTCDay() !== 1 || t.getUTCHours() !== 8) return;
    db.exec("CREATE TABLE IF NOT EXISTS summaries (business_id INTEGER, week TEXT, PRIMARY KEY (business_id, week))");
    const week = t.toISOString().slice(0, 10);
    for (const b of live) {
      if (!b.owner_tg_id) continue;
      if (!db.prepare("INSERT OR IGNORE INTO summaries (business_id, week) VALUES (?, ?)").run(b.id, week).changes) continue;
      const since = Math.floor(Date.now() / 1000) - 7 * 86400;
      const paid = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS t FROM requests WHERE business_id = ? AND paid_at >= ?").get(b.id, since) as { n: number; t: number };
      const retired = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(receipt_amount),0) AS t FROM requests WHERE business_id = ? AND retired_at >= ?").get(b.id, since) as { n: number; t: number };
      const open = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS t FROM requests WHERE business_id = ? AND status IN ('paid','review')").get(b.id) as { n: number; t: number };
      const staff = db.prepare("SELECT id, name FROM staff WHERE business_id = ? AND active = 1").all(b.id) as { id: number; name: string }[];
      const owed = staff.map((x) => ({ name: x.name, owed: changeOwed(db, x.id) })).filter((x) => x.owed > 0);
      const month = new Date().toISOString().slice(0, 7);
      await tellOwner(
        b,
        `${b.name} · last 7 days\nPaid out: ₦${fmt(paid.t)} in ${paid.n} advance(s)\nRetired with receipts: ₦${fmt(retired.t)} (${retired.n})\nStill open: ${open.n} (₦${fmt(open.t)})` +
          (owed.length ? `\nChange owed: ${owed.map((x) => `${x.name} ₦${fmt(x.owed)}`).join(", ")}` : "") +
          `\nBook: ${config.publicUrl}/report/${b.owner_token}/${month}`,
      );
    }
  }
  setInterval(() => void tick(), 5 * 60_000);
  setTimeout(() => void tick(), 20_000);
  return bot;
}
