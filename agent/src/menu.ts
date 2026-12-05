import { InlineKeyboard, type Bot, type Context } from "grammy";
import { ask, askBill, type Deps, type Outcome } from "./engine.js";
import { describeBill, parseBill, type Bill } from "./bills.js";
import { CATEGORIES, type Category } from "./rules.js";
import { CURRENCIES, PRESETS as CASH, currency, memberCur, money } from "./currencies.js";
import type { PettyRequest, Staff } from "./db.js";

/**
 * Tap-through menus for staff: pick from buttons, type only what can't be a button
 * (an amount, a phone or meter number), then confirm a summary before anything is paid.
 */

type Draft =
  | { flow: "cash"; step: "amount" | "currency" | "category" | "note" | "confirm"; amount?: number; category?: Category; note?: string; cur?: string }
  | { flow: "airtime"; step: "network" | "phone" | "amount" | "confirm"; serviceID?: string; phone?: string; amount?: number }
  | { flow: "electricity"; step: "disco" | "meter" | "amount" | "confirm"; serviceID?: string; meter?: string; amount?: number };

const NETWORKS: [string, string][] = [["MTN", "mtn"], ["Airtel", "airtel"], ["Glo", "glo"], ["9mobile", "etisalat"]];
const DISCOS: [string, string][] = [
  ["Ikeja", "ikeja-electric"], ["Eko", "eko-electric"], ["Ibadan", "ibadan-electric"], ["Abuja", "abuja-electric"],
  ["Kano", "kano-electric"], ["Port Harcourt", "portharcourt-electric"], ["Enugu", "enugu-electric"], ["Benin", "benin-electric"],
  ["Jos", "jos-electric"], ["Kaduna", "kaduna-electric"], ["Aba", "aba-electric"], ["Yola", "yola-electric"],
];
const CAT_LABEL: Record<Category, string> = {
  fuel: "⛽ Fuel", transport: "🚕 Travel", supplies: "📦 Supplies & gear", repairs: "🔧 Services", food: "🍱 Meals", utilities: "💻 Software & internet", other: "📝 Other",
};
const PRESETS = { airtime: [100, 200, 500, 1000], electricity: [1000, 2000, 5000, 10000] };
const TTL = 15 * 60_000;

const grid = (kb: InlineKeyboard, items: [string, string][], perRow: number) => {
  items.forEach(([label, data], i) => {
    kb.text(label, data);
    if ((i + 1) % perRow === 0) kb.row();
  });
  if (items.length % perRow) kb.row();
  return kb;
};
const cancelRow = (kb: InlineKeyboard) => kb.text("✖ Cancel", "f:x");
/** Quick amounts: cash in the member's own currency; bills (Nigeria only) in naira. */
const amountKb = (flow: "cash" | keyof typeof PRESETS, cur = "cNGN") =>
  cancelRow(grid(new InlineKeyboard(), (flow === "cash" ? CASH[cur] ?? CASH.USDT : PRESETS[flow]).map((n) => [money(flow === "cash" ? cur : "cNGN", n), `f:a:${n}`]), 2));
const amountIn = (t: string) => {
  const m = t.replace(/[^\d.k]/gi, "").match(/^(\d+(?:\.\d+)?)(k)?$/i);
  return m ? Math.round(Number(m[1]) * (m[2] ? 1000 : 1) * 100) / 100 : null;
};

export function staffMenu(owed: number, returnUrl?: string, bills = false, cur = "cNGN", returnAllUrl?: string) {
  const kb = new InlineKeyboard().text("💵 Ask for money", "m:cash").text("🧾 Prove a spend", "m:rcpt").row();
  if (bills) kb.text("📱 Buy airtime", "m:air").text("💡 Pay for light", "m:elec").row();
  kb.text("📋 My status", "m:status").text("📊 My limits", "m:lim");
  if (owed > 0 && returnUrl) kb.url(`↩️ Return ${money(cur, owed)}`, returnUrl);
  // An open advance that wasn't needed after all goes back whole.
  if (returnAllUrl) kb.row().url("↩️ Didn't use it? Return it all", returnAllUrl);
  return kb;
}

export function installMenu(
  bot: Bot,
  deps: Deps,
  h: {
    staffOf(ctx: Context): Staff | undefined;
    menuFor(s: Staff): InlineKeyboard;
    limitsText(s: Staff): Promise<string>;
    /** Where the member stands (open advances, receipts with the owner, change, owed to them). */
    statusText?(s: Staff): string;
    after(r: PettyRequest | undefined, out: Outcome): Promise<void>;
    txLink(h?: string | null): string;
    bills?: boolean;
  },
) {
  const drafts = new Map<string, { d: Draft; at: number }>();
  const key = (ctx: Context) => String(ctx.from?.id);
  const get = (ctx: Context) => {
    const e = drafts.get(key(ctx));
    return e && Date.now() - e.at < TTL ? e.d : undefined;
  };
  const set = (ctx: Context, d: Draft) => drafts.set(key(ctx), { d, at: Date.now() });
  const clear = (ctx: Context) => drafts.delete(key(ctx));

  /** Shows a step: edits the menu message when the step came from a button, else sends a new one. */
  async function show(ctx: Context, text: string, kb?: InlineKeyboard) {
    if (ctx.callbackQuery?.message) return ctx.editMessageText(text, { reply_markup: kb }).catch(() => ctx.reply(text, { reply_markup: kb }));
    return ctx.reply(text, { reply_markup: kb });
  }

  /** Is this member on a v2 team (where they can pick the currency per request)? */
  const onTeam = (ctx: Context) => {
    const s = h.staffOf(ctx);
    if (!s) return false;
    return (deps.db.prepare("SELECT version FROM businesses WHERE id = ?").get(s.business_id) as { version?: number }).version === 2;
  };
  /** The member's payout currency (naira on v1 stores). */
  const curOf = (ctx: Context) => {
    const s = h.staffOf(ctx);
    if (!s) return "cNGN";
    const b = deps.db.prepare("SELECT version FROM businesses WHERE id = ?").get(s.business_id) as { version?: number };
    return memberCur(b, s);
  };

  async function step(ctx: Context, d: Draft) {
    set(ctx, d);
    if (d.flow === "cash") {
      const cur = d.cur ?? curOf(ctx);
      if (d.step === "currency")
        return show(ctx, "💱 Which currency should this one be paid in?", cancelRow(grid(new InlineKeyboard(), Object.entries(CURRENCIES).map(([code, c]) => [`${c.prefix} ${c.name}${code === cur ? " ✓" : ""}`, `f:k:${code}`]), 2)));
      if (d.step === "amount") {
        const kb = amountKb("cash", cur);
        if (onTeam(ctx)) kb.row().text(`💱 Pay this one in another currency`, "f:cur");
        return show(ctx, `💵 How much do you need, in ${currency(cur).name}? Tap one or type the amount.`, kb);
      }
      if (d.step === "category") return show(ctx, `${money(cur, d.amount!)}. What's it for?`, cancelRow(grid(new InlineKeyboard(), CATEGORIES.map((c) => [CAT_LABEL[c], `f:c:${c}`]), 2)));
      if (d.step === "note") return show(ctx, `${CAT_LABEL[d.category!]}: add a short note, e.g. "team lunch".`, cancelRow(new InlineKeyboard().text("Skip", "f:skip")));
      return show(ctx, `Please confirm:\n\n💵 ${money(cur, d.amount!)}\n${CAT_LABEL[d.category!]}${d.note ? `: ${d.note}` : ""}\n\nI'll send it to your wallet in ${currency(cur).name}.`, confirmKb());
    }
    if (d.flow === "airtime") {
      if (d.step === "network") return show(ctx, "📱 Which network?", cancelRow(grid(new InlineKeyboard(), NETWORKS.map(([l, v]) => [l, `f:n:${v}`]), 2)));
      if (d.step === "phone") return show(ctx, "Type the phone number to recharge, e.g. 08031234567.", cancelRow(new InlineKeyboard()));
      if (d.step === "amount") return show(ctx, "How much airtime? Tap one or type the amount.", amountKb("airtime"));
    }
    if (d.flow === "electricity") {
      if (d.step === "disco") return show(ctx, "💡 Which electricity company?", cancelRow(grid(new InlineKeyboard(), DISCOS.map(([l, v]) => [l, `f:d:${v}`]), 3)));
      if (d.step === "meter") return show(ctx, "Type the prepaid meter number (11–13 digits).", cancelRow(new InlineKeyboard()));
      if (d.step === "amount") return show(ctx, "How much? Tap one or type the amount.", amountKb("electricity"));
    }
    const bill = billOf(d)!;
    return show(ctx, `Please confirm:\n\n${d.flow === "airtime" ? "📱" : "💡"} ${describeBill(bill)}\n\nPaid straight from the group float. No receipt needed.`, confirmKb());
  }
  const confirmKb = () => new InlineKeyboard().text("✅ Confirm", "f:ok").text("✏️ Change amount", "f:amt").row().text("✖ Cancel", "f:x");
  const billOf = (d: Draft): Bill | null =>
    d.flow === "airtime" ? { kind: "airtime", serviceID: d.serviceID!, amount: d.amount!, phone: d.phone! }
    : d.flow === "electricity" ? { kind: "electricity", serviceID: d.serviceID!, amount: d.amount!, meter: d.meter! }
    : null;

  bot.command("menu", async (ctx) => {
    const s = h.staffOf(ctx);
    if (!s) return ctx.reply("You're not in a group yet. Ask the owner for your invite link.");
    clear(ctx);
    return ctx.reply("What do you need?", { reply_markup: h.menuFor(s) });
  });

  bot.callbackQuery(/^m:(cash|rcpt|air|elec|lim|status|menu)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const s = h.staffOf(ctx);
    if (!s) return;
    const m = ctx.match![1];
    if (m === "cash") return step(ctx, { flow: "cash", step: "amount" });
    if ((m === "air" || m === "elec") && !h.bills) return show(ctx, "What do you need?", h.menuFor(s));
    if (m === "air") return step(ctx, { flow: "airtime", step: "network" });
    if (m === "elec") return step(ctx, { flow: "electricity", step: "disco" });
    clear(ctx);
    if (m === "rcpt") return show(ctx, `🧾 Paid the vendor from your wallet? Paste that payment's transaction hash.\nOr send a photo of the receipt (add the amount as a caption if you like).`);
    if (m === "lim") return show(ctx, await h.limitsText(s), new InlineKeyboard().text("↩️ Menu", "m:menu"));
    if (m === "status") return show(ctx, h.statusText?.(s) ?? "Nothing to show yet.", new InlineKeyboard().text("↩️ Menu", "m:menu"));
    return show(ctx, "What do you need?", h.menuFor(s));
  });

  bot.callbackQuery(/^f:(x|ok|amt|skip|cur|k:\w+|a:[\d.]+|c:\w+|n:[\w-]+|d:[\w-]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const s = h.staffOf(ctx);
    const d = get(ctx);
    if (!s) return;
    const v = ctx.match![1];
    if (v === "x" || !d) {
      clear(ctx);
      return show(ctx, d ? "Cancelled. Nothing was paid." : "That menu has expired.", h.menuFor(s));
    }
    if (v === "amt") return step(ctx, { ...d, step: "amount" } as Draft);
    if (v === "cur" && d.flow === "cash") return step(ctx, { ...d, step: "currency" });
    if (v.startsWith("k:") && d.flow === "cash" && CURRENCIES[v.slice(2)]) return step(ctx, { ...d, cur: v.slice(2), amount: undefined, step: "amount" });
    if (v.startsWith("a:")) {
      const amount = Number(v.slice(2));
      return step(ctx, d.flow === "cash" ? { ...d, amount, step: d.category ? "confirm" : "category" } : ({ ...d, amount, step: "confirm" } as Draft));
    }
    if (v.startsWith("c:") && d.flow === "cash") return step(ctx, { ...d, category: v.slice(2) as Category, step: "note" });
    if (v === "skip" && d.flow === "cash") return step(ctx, { ...d, step: "confirm" });
    if (v.startsWith("n:") && d.flow === "airtime") return step(ctx, { ...d, serviceID: v.slice(2), step: "phone" });
    if (v.startsWith("d:") && d.flow === "electricity") return step(ctx, { ...d, serviceID: v.slice(2), step: "meter" });
    if (v === "ok" && d.step === "confirm") {
      clear(ctx);
      await ctx.editMessageReplyMarkup().catch(() => {});
      await ctx.replyWithChatAction("typing").catch(() => {});
      let out: Outcome;
      try {
        out = d.flow === "cash"
          ? await ask(deps, s.id, `${d.amount} ${d.note || d.category}`, d.category, d.cur)
          : await askBill(deps, s.id, billOf(d)!);
      } catch (e: any) {
        // Never leave the staff member with a silent chat: say it failed, keep the details in the log.
        console.error(`[menu] ${d.flow} confirm failed:`, String(e?.stack ?? e).slice(0, 800));
        return ctx.reply("⚠️ That didn't go through, and nothing was paid. Try again in a minute; if it keeps failing, tell the owner.", { reply_markup: new InlineKeyboard().text("↩️ Menu", "m:menu") });
      }
      const link = out.request?.pay_tx ? `\n${h.txLink(out.request.pay_tx)}` : "";
      await ctx.reply(`${out.ok ? "" : "⚠️ "}${out.message}${link}`, { link_preview_options: { is_disabled: true }, reply_markup: new InlineKeyboard().text("↩️ Menu", "m:menu") });
      return h.after(out.request, out);
    }
  });

  /** Typed answers inside a flow. Returns true when the text was used here. */
  return async function handleText(ctx: Context, s: Staff, text: string): Promise<boolean> {
    const d = get(ctx);
    if (!d) {
      // A bill typed in one go ("airtime 500 mtn 0803…") jumps straight to the confirmation.
      const b = h.bills ? parseBill(text) : null;
      if (!b) return false;
      if ("error" in b) return void (await ctx.reply(`${b.error}\nOr tap 📱 / 💡 in the /menu.`)), true;
      await step(ctx, b.kind === "airtime" ? { flow: "airtime", step: "confirm", ...b } : { flow: "electricity", step: "confirm", ...b });
      return true;
    }
    if (d.step === "amount") {
      const amount = amountIn(text);
      if (!amount || amount <= 0) return void (await ctx.reply("Type just the amount, e.g. 5000.")), true;
      await step(ctx, d.flow === "cash" ? { ...d, amount, step: d.category ? "confirm" : "category" } : ({ ...d, amount, step: "confirm" } as Draft));
      return true;
    }
    if (d.flow === "cash" && d.step === "note") return void (await step(ctx, { ...d, note: text.trim().slice(0, 80), step: "confirm" })), true;
    if (d.flow === "airtime" && d.step === "phone") {
      const phone = text.replace(/[\s-]/g, "").match(/^(?:\+?234|0)([789][01]\d{8})$/)?.[1];
      if (!phone) return void (await ctx.reply("That doesn't look like a Nigerian number. Try again, e.g. 08031234567.")), true;
      await step(ctx, { ...d, phone: `0${phone}`, step: "amount" });
      return true;
    }
    if (d.flow === "electricity" && d.step === "meter") {
      const meter = text.replace(/[\s-]/g, "");
      if (!/^\d{11,13}$/.test(meter)) return void (await ctx.reply("A meter number is 11 to 13 digits. Try again.")), true;
      await step(ctx, { ...d, meter, step: "amount" });
      return true;
    }
    await ctx.reply("Tap one of the buttons above, or ✖ Cancel.");
    return true;
  };
}
