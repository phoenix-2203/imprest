import { InlineKeyboard, type Bot, type Context } from "grammy";
import { ask, askBill, type Deps, type Outcome } from "./engine.js";
import { describeBill, parseBill, type Bill } from "./bills.js";
import { CATEGORIES, fmt, type Category } from "./rules.js";
import type { PettyRequest, Staff } from "./db.js";

/**
 * Tap-through menus for staff: pick from buttons, type only what can't be a button
 * (an amount, a phone or meter number), then confirm a summary before anything is paid.
 */

type Draft =
  | { flow: "cash"; step: "amount" | "category" | "note" | "confirm"; amount?: number; category?: Category; note?: string }
  | { flow: "airtime"; step: "network" | "phone" | "amount" | "confirm"; serviceID?: string; phone?: string; amount?: number }
  | { flow: "electricity"; step: "disco" | "meter" | "amount" | "confirm"; serviceID?: string; meter?: string; amount?: number };

const NETWORKS: [string, string][] = [["MTN", "mtn"], ["Airtel", "airtel"], ["Glo", "glo"], ["9mobile", "etisalat"]];
const DISCOS: [string, string][] = [
  ["Ikeja", "ikeja-electric"], ["Eko", "eko-electric"], ["Ibadan", "ibadan-electric"], ["Abuja", "abuja-electric"],
  ["Kano", "kano-electric"], ["Port Harcourt", "portharcourt-electric"], ["Enugu", "enugu-electric"], ["Benin", "benin-electric"],
  ["Jos", "jos-electric"], ["Kaduna", "kaduna-electric"], ["Aba", "aba-electric"], ["Yola", "yola-electric"],
];
const CAT_LABEL: Record<Category, string> = {
  fuel: "⛽ Fuel", transport: "🚕 Transport", supplies: "📦 Supplies", repairs: "🔧 Repairs", food: "🍱 Food", utilities: "💡 Utilities", other: "📝 Other",
};
const PRESETS = { cash: [2000, 5000, 10000, 20000], airtime: [100, 200, 500, 1000], electricity: [1000, 2000, 5000, 10000] };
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
const amountKb = (flow: keyof typeof PRESETS) => cancelRow(grid(new InlineKeyboard(), PRESETS[flow].map((n) => [`₦${fmt(n)}`, `f:a:${n}`]), 2));
const amountIn = (t: string) => {
  const m = t.replace(/[₦,\s]/g, "").match(/^(\d+(?:\.\d+)?)(k)?$/i);
  return m ? Math.round(Number(m[1]) * (m[2] ? 1000 : 1) * 100) / 100 : null;
};

export function staffMenu(owed: number, returnUrl?: string, bills = false) {
  const kb = new InlineKeyboard().text("💵 Ask for cash", "m:cash").text("🧾 Send a receipt", "m:rcpt").row();
  if (bills) kb.text("📱 Buy airtime", "m:air").text("💡 Pay for light", "m:elec").row();
  kb.text("📊 My limits", "m:lim");
  if (owed > 0 && returnUrl) kb.url(`↩️ Return ₦${fmt(owed)}`, returnUrl);
  return kb;
}

export function installMenu(
  bot: Bot,
  deps: Deps,
  h: {
    staffOf(ctx: Context): Staff | undefined;
    menuFor(s: Staff): InlineKeyboard;
    limitsText(s: Staff): Promise<string>;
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

  async function step(ctx: Context, d: Draft) {
    set(ctx, d);
    if (d.flow === "cash") {
      if (d.step === "amount") return show(ctx, "💵 How much do you need? Tap one or type the amount.", amountKb("cash"));
      if (d.step === "category") return show(ctx, `₦${fmt(d.amount!)}. What's it for?`, cancelRow(grid(new InlineKeyboard(), CATEGORIES.map((c) => [CAT_LABEL[c], `f:c:${c}`]), 2)));
      if (d.step === "note") return show(ctx, `${CAT_LABEL[d.category!]}: add a short note, e.g. "diesel for generator".`, cancelRow(new InlineKeyboard().text("Skip", "f:skip")));
      return show(ctx, `Please confirm:\n\n💵 ₦${fmt(d.amount!)}\n${CAT_LABEL[d.category!]}${d.note ? `: ${d.note}` : ""}\n\nI'll send it to your wallet in cNGN.`, confirmKb());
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
    return show(ctx, `Please confirm:\n\n${d.flow === "airtime" ? "📱" : "💡"} ${describeBill(bill)}\n\nPaid straight from the petty cash float. No receipt needed.`, confirmKb());
  }
  const confirmKb = () => new InlineKeyboard().text("✅ Confirm", "f:ok").text("✏️ Change amount", "f:amt").row().text("✖ Cancel", "f:x");
  const billOf = (d: Draft): Bill | null =>
    d.flow === "airtime" ? { kind: "airtime", serviceID: d.serviceID!, amount: d.amount!, phone: d.phone! }
    : d.flow === "electricity" ? { kind: "electricity", serviceID: d.serviceID!, amount: d.amount!, meter: d.meter! }
    : null;

  bot.command("menu", async (ctx) => {
    const s = h.staffOf(ctx);
    if (!s) return ctx.reply("You're not on a petty cash list yet. Ask your employer for your invite link.");
    clear(ctx);
    return ctx.reply("What do you need?", { reply_markup: h.menuFor(s) });
  });

  bot.callbackQuery(/^m:(cash|rcpt|air|elec|lim|menu)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const s = h.staffOf(ctx);
    if (!s) return;
    const m = ctx.match![1];
    if (m === "cash") return step(ctx, { flow: "cash", step: "amount" });
    if ((m === "air" || m === "elec") && !h.bills) return show(ctx, "What do you need?", h.menuFor(s));
    if (m === "air") return step(ctx, { flow: "airtime", step: "network" });
    if (m === "elec") return step(ctx, { flow: "electricity", step: "disco" });
    clear(ctx);
    if (m === "rcpt") return show(ctx, "🧾 Send the photo of the receipt now (add the amount as a caption if you like).\nPaid the vendor in cNGN? Paste the transaction hash instead.");
    if (m === "lim") return show(ctx, await h.limitsText(s), new InlineKeyboard().text("↩️ Menu", "m:menu"));
    return show(ctx, "What do you need?", h.menuFor(s));
  });

  bot.callbackQuery(/^f:(x|ok|amt|skip|a:[\d.]+|c:\w+|n:[\w-]+|d:[\w-]+)$/, async (ctx) => {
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
          ? await ask(deps, s.id, `${d.amount} ${d.note || d.category}`, d.category)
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
