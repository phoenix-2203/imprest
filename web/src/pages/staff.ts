import "../style.css";
import "../styles/staff.css";
import { chrome } from "../ui/chrome";
import { api } from "../api";
import { LOCAL } from "../content/corridors";
import { icon } from "../ui/icons";
import { stamp } from "../ui/stamp";
import { toast } from "../ui/toast";
import { bindCopy, copyBtn, day, daysSince, esc, naira, short, txA } from "../ui/money";
import { CURRENCIES, PRESETS, money } from "../content/currencies";
import { pub, TOKENS, erc20 } from "../shared";

/**
 * The staff app: mobile first, light enough for MiniPay on a cheap Android.
 * No chain library here: the one transaction it builds (returning change) is a plain ERC-20 transfer.
 */
const CNGN = "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f";
const [invite, ...flags] = location.hash.slice(1).split("&");
const autoReturn = flags.includes("return=1");
const autoReturnAll = flags.includes("returnall=1");
const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
const isMiniPay = !!(window as any).ethereum?.isMiniPay;

chrome("/staff.html", { nav: false, footer: false });
const app = document.querySelector<HTMLElement>("#app")!;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => app.querySelector(s) as T;

type Me = {
  name: string; business: string; perRequest: number; daily: number; leftToday: number | null;
  open: { id: number; amount: number; currency?: string | null; purpose: string; paid_at: number; pay_tx: string | null }[];
  /** A receipt the owner is checking. */
  inReview?: { id: number; amount: number; currency?: string | null; purpose: string; receipt_amount: number | null }[];
  /** Over-spends the owner accepted: the group owes the member this, paid back by the owner. */
  owedToThem?: { requestId: number; currency: string; amount: number; purpose: string }[];
  changeOwed: number; storeWallet: string; staffWallet: string; version?: number; currency?: string;
  token?: { address: string; decimals: number };
  /** Change owed per currency (largest first), with the token to send it back in. */
  owed?: { currency: string; amount: number; token: { address: string; decimals: number } }[];
  /** v2: what the member can ask to be paid in (their own currency first). */
  currencies?: { code: string; address: string; decimals: number }[];
  history?: { id: number; amount: number; currency?: string | null; usd_cost?: number | null; purpose: string; category: string; status: string; receipt_amount: number | null; pay_tx: string | null; retire_tx: string | null; created_at: number; bill: number;
    receipt_claimed?: number | null; settle?: string | null; settle_amount?: number | null; pays_back?: number | null; paid_back_by?: number | null; rejections?: number | null }[];
};

// v2 teams: limits are in dollars, advances in the member's own currency. v1: everything in naira.
let lim = naira;
let cash = naira;
let token: string = LOCAL.token;
let cur = "cNGN";
let team = false;
/** Each request in its own currency: rows from before a store moved to group rules are naira. */
const own = (r: { currency?: string | null }, n: number) => money(r.currency ?? "cNGN", n);
function useMoney(me: Me) {
  if (me.version !== 2) return;
  team = true;
  cur = me.currency ?? "USDT";
  lim = (n: number) => money("USDT", n);
  cash = (n: number) => money(cur, n);
  token = CURRENCIES[cur]?.name ?? cur;
}
/** Everyday team spends, in amounts that make sense in the member's currency. */
const examples = () => {
  const p = (PRESETS[cur] ?? PRESETS.USDT).map((n) => n.toLocaleString("en-US"));
  return [`${p[1]} team lunch`, `${p[2]} software subscription`, `${p[0]} taxi to the venue`];
};

/** transfer(address,uint256) calldata, so the page needs no chain library. */
let decimals = 6;
const base = (n: number) => (decimals >= 6 ? BigInt(Math.round(n * 1e6)) * 10n ** BigInt(decimals - 6) : BigInt(Math.round(n * 10 ** decimals)));
const baseIn = (n: number, dec: number) => (dec >= 6 ? BigInt(Math.round(n * 1e6)) * 10n ** BigInt(dec - 6) : BigInt(Math.round(n * 10 ** dec)));
const transferData = (to: string, amount: number, dec = decimals) =>
  "0xa9059cbb" + to.toLowerCase().replace(/^0x/, "").padStart(64, "0") + baseIn(amount, dec).toString(16).padStart(64, "0");
/** The currency the member is asking in on this page (their own unless they pick another), and the change currency. */
let askCur = "cNGN";
let owedCur = "cNGN";

async function injectedWallets(): Promise<{ name: string; icon?: string; provider: any }[]> {
  const found = new Map<string, { name: string; icon?: string; provider: any }>();
  const onAnnounce = (e: any) => found.set(e.detail.info.uuid, { name: e.detail.info.name, icon: e.detail.info.icon, provider: e.detail.provider });
  window.addEventListener("eip6963:announceProvider", onAnnounce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => setTimeout(r, 300));
  window.removeEventListener("eip6963:announceProvider", onAnnounce);
  if (found.size) return [...found.values()];
  const eth = (window as any).ethereum;
  if (!eth) return [];
  const name = eth.isMiniPay ? "MiniPay" : eth.isRabby ? "Rabby" : eth.isZerion ? "Zerion" : eth.isMetaMask ? "MetaMask" : "your wallet";
  return [{ name, provider: eth }];
}


function hero(me: Me) {
  const left = me.leftToday;
  const canAsk = left == null ? me.perRequest : Math.min(me.perRequest, left);
  return `<section class="imp-st-hero" aria-labelledby="hi">
    <p class="imp-eyebrow">${esc(me.business)} · ${team ? "group float" : "petty cash"}</p>
    <h1 id="hi">Hi ${esc(me.name)}</h1>
    ${me.open.length
      ? `<p class="imp-st-can">Retire your open advance to ask again.</p>`
      : `<p class="imp-st-can">You can ask for up to</p><p class="imp-money imp-money--xl"><span class="imp-hl">${lim(canAsk)}</span></p>${team && cur !== "USDT" ? `<p class="imp-st-can" id="canLocal" data-usd="${canAsk}"></p>` : ""}`}
    <p class="imp-muted imp-small">${lim(me.perRequest)} per request · ${left != null ? `${lim(left)} left of ${lim(me.daily)} today` : `${lim(me.daily)} a day`}</p>
    ${team ? `<p class="imp-muted imp-small" id=potLine>Group float: checking…</p>` : ""}
  </section>`;
}

/** A receipt the owner is checking: nothing for the member to do but wait (or send a better proof). */
function reviewCard(me: Me) {
  const r = me.inReview![0];
  return `<section class="imp-card imp-st-open" aria-labelledby="rev-h">
    <h2 id="rev-h">Your receipt is with the owner</h2>
    <p>For the ${own(r, r.amount)} advance (${esc(r.purpose)})${r.receipt_amount != null ? `: you said you spent <b>${own(r, r.receipt_amount)}</b>` : ""}. You'll hear back here and on Telegram.</p>
    <p class="imp-small imp-muted">Paid from your wallet on Celo? Paste that payment's transaction hash on Telegram and it closes straight away.</p>
  </section>`;
}

function askCard(me: Me) {
  const ex = examples();
  const pick = team && (me.currencies?.length ?? 0) > 1
    ? `<label class="imp-field imp-st-cur"><span>Paid in</span><select class="imp-input" id="askCur">${me.currencies!.map((c) => `<option value="${c.code}"${c.code === cur ? " selected" : ""}>${esc(`${CURRENCIES[c.code]?.prefix ?? ""} ${CURRENCIES[c.code]?.name ?? c.code}${c.code === me.currency ? " (yours)" : ""}`)}</option>`).join("")}</select></label>`
    : "";
  return `<section class="imp-card imp-st-ask" aria-labelledby="ask-h">
    <h2 id="ask-h">${team ? "Ask for money" : "Ask for petty cash"}</h2>
    <form id="askForm" class="imp-st-form">
      ${pick}
      <label class="imp-field"><span id="askLabel">Amount${team ? ` in ${esc(cur === "USDT" ? "dollars (USD₮)" : `${CURRENCIES[cur]?.prefix ?? ""} (${token})`)}` : ""} and what it's for</span>
        <input class="imp-input imp-input--big" id="text" name="text" autocomplete="off" inputmode="text" placeholder="${esc(ex[0])}" required maxlength="200"></label>
      ${team ? `<p class="imp-small imp-muted" id="conv" aria-live="polite" style="margin:.35rem 0 0"${cur === "USDT" ? " hidden" : ""}>Getting today's rate…</p>` : ""}
      <p class="imp-small imp-muted" style="margin:.35rem 0 0">Include tax and fees. Unspent change goes back to the group.</p>
      <div class="imp-chips" aria-label="Examples" id="exChips">${ex.map((e) => `<button type="button" class="imp-chip" data-ex="${esc(e)}">${esc(e)}</button>`).join("")}</div>
      <button class="imp-btn imp-btn--primary imp-btn--lg imp-btn--block" id="ask">${icon("send")}Ask</button>
    </form>
    <div id="askOut" aria-live="polite"></div>
  </section>`;
}

function openCard(me: Me) {
  const o = me.open[0];
  const days = daysSince(o.paid_at);
  return `<section class="imp-slip imp-st-open" aria-labelledby="open-h">
    <div class="imp-st-open__top"><p class="imp-eyebrow" style="margin:0" id="open-h">Open advance</p>${stamp("paid")}</div>
    <p class="imp-money imp-money--lg" style="margin:.4rem 0 .2rem">${own(o, o.amount)}</p>
    <p style="margin:0">${esc(o.purpose)}</p>
    <p class="imp-muted imp-small">Paid ${day(o.paid_at)} · <b>${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} open`}</b> ${txA(o.pay_tx, "view on Celo")}</p>
    <hr class="imp-hr">
    <h2 class="imp-st-h3">Prove the spend</h2>
    <form id="hashForm" class="imp-st-form">
      <label class="imp-field"><span>Paid the vendor from your wallet? Paste that payment's transaction hash</span>
        <input class="imp-input" id="payHash" placeholder="0x…" autocomplete="off" spellcheck="false"></label>
      <button class="imp-btn imp-btn--primary imp-btn--block" id="hashGo">${icon("receipt")}Check it on Celo</button>
    </form>
    <div id="hashOut" aria-live="polite"></div>
    <p class="imp-muted imp-small" style="margin:.9rem 0 .4rem">Or paid another way? Send a photo of the receipt:</p>
    <form id="rcptForm" class="imp-st-form">
      <label class="imp-st-camera" id="camLabel">
        <input id="photo" name="photo" type="file" accept="image/*" capture="environment" class="imp-sr" required>
        <span class="imp-st-camera__inner">${icon("camera")}<b>Snap the receipt</b><small>or choose a photo</small></span>
        <img id="preview" alt="Your receipt" hidden>
      </label>
      <div id="readOut" aria-live="polite"></div>
      <label class="imp-field" id="amtField" hidden><span>Amount on the receipt</span>
        <input class="imp-input imp-input--big" id="amt" name="amount" type="number" inputmode="decimal" min="1" step="any" placeholder="e.g. ${team ? (PRESETS[cur] ?? PRESETS.USDT)[1] : 5000}"></label>
      <button class="imp-btn imp-btn--primary imp-btn--lg imp-btn--block" id="retire" hidden>${icon("receipt")}Yes, retire it</button>
    </form>
    <div id="rcptOut" aria-live="polite"></div>
    <details class="imp-st-other" id="allBox"${autoReturnAll ? " open" : ""}><summary>Didn't use it? Return it all</summary>
      <p class="imp-small">Send the whole ${own(o, o.amount)} back to ${esc(me.business)}'s group wallet. The advance closes as returned${(o.currency ?? "cNGN") !== "USDT" && team ? " and it's swapped back to USD₮" : ""}.</p>
      <div id="allWays"></div>
      <details class="imp-st-other"><summary>Sent it another way?</summary>
        <p class="imp-small imp-muted">Send ${own(o, o.amount)} ${esc(CURRENCIES[team ? (o.currency ?? "USDT") : "cNGN"]?.name ?? "")} on the Celo network to the group wallet, then paste the transaction hash.</p>
        <p class="imp-st-addr"><span class="imp-addr">${esc(me.storeWallet)}</span> ${copyBtn(me.storeWallet, "Copy address")}</p>
        <label class="imp-field"><span>Transaction hash</span><input class="imp-input" id="allHash" placeholder="0x…" autocomplete="off"></label>
        <button type="button" class="imp-btn imp-btn--ghost" id="allCheck" style="margin-top:.6rem">I've sent it</button>
      </details>
      <div id="allOut" class="imp-out" aria-live="polite"></div>
    </details>
  </section>`;
}

function changeCard(me: Me) {
  return `<section class="imp-card imp-st-change" aria-labelledby="ch-h">
    <h2 id="ch-h" class="imp-st-h3">Return your change</h2>
    <p>You owe <b class="imp-hl">${money(owedCur, me.changeOwed)}</b> from your last advance. It goes back to ${esc(me.business)}'s float.</p>
    <div id="retWays"></div>
    <details class="imp-st-other"><summary>Sent it another way?</summary>
      <p class="imp-small imp-muted">Send ${money(owedCur, me.changeOwed)} ${esc(CURRENCIES[owedCur]?.name ?? owedCur)} on the Celo network to the group wallet, then paste the transaction hash.</p>
      <p class="imp-st-addr"><span class="imp-addr">${esc(me.storeWallet)}</span> ${copyBtn(me.storeWallet, "Copy address")}</p>
      <label class="imp-field"><span>Transaction hash</span><input class="imp-input" id="retHash" placeholder="0x…" autocomplete="off"></label>
      <button type="button" class="imp-btn imp-btn--ghost" id="retCheck" style="margin-top:.6rem">I've sent it</button>
    </details>
    <div id="retOut" class="imp-out" aria-live="polite"></div>
  </section>`;
}

function historyCard(me: Me) {
  const h = me.history ?? [];
  if (!h.length) return "";
  return `<section aria-labelledby="hist-h"><h2 id="hist-h" class="imp-st-h3">Your history</h2>
    <ul class="imp-st-hist">${h
      .map(
        (r) => `<li><div>${r.bill ? `<b>${esc(r.purpose)}</b>` : `<b>${own(r, r.amount)}</b> <span class="imp-muted">${esc(r.purpose)}</span>`}<br>
          <span class="imp-small imp-muted">${day(r.created_at)}${r.pays_back ? " · paid back to you" : r.receipt_amount != null && !r.bill ? (r.status === "retired" && r.receipt_amount === 0 && !r.settle ? " · returned in full" : ` · proof ${own(r, r.receipt_claimed ?? r.receipt_amount)}${r.settle === "forgiven" ? ` · ${own(r, r.settle_amount ?? 0)} forgiven` : r.settle === "owed" ? ` · ${own(r, r.settle_amount ?? 0)} to send back` : r.settle === "owed_to_member" ? ` · ${own(r, r.settle_amount ?? 0)} ${r.paid_back_by ? "paid back to you" : "owed to you"}` : ""}`) : ""}${r.rejections ? ` · ${r.rejections} receipt${r.rejections > 1 ? "s" : ""} rejected` : ""}${r.bill ? " · paid to the biller" : ""}</span>
          ${r.pay_tx ? `<span class="imp-small"> · ${txA(r.pay_tx, "paid")}</span>` : ""}${r.retire_tx ? `<span class="imp-small"> · ${txA(r.retire_tx, "retired", true)}</span>` : ""}${r.pay_tx ? `<span class="imp-small"> · <a href="/slip/${esc(invite)}/${r.id}" target="_blank" rel="noopener">receipt</a></span>` : ""}</div>
          ${stamp(r.status)}</li>`,
      )
      .join("")}</ul>
    <p class="imp-small" style="margin:.6rem 0 0">My payouts: <a href="/statement/${esc(invite)}" target="_blank" rel="noopener">PDF statement</a> · <a href="/records/${esc(invite)}.csv" download>spreadsheet (CSV)</a></p></section>`;
}

function resultHtml(r: { ok: boolean; message: string; status?: string; tx?: string | null }, me: Me, kind: "ask" | "receipt") {
  const s = !r.ok ? "refused" : r.status ?? (kind === "receipt" ? "retired" : "paid");
  const checks =
    r.ok && kind === "ask" && (s === "paid" || s === "pending_approval")
      ? `<ul class="imp-checks" data-tick><li>You're on ${esc(me.business)}'s ${team ? "group" : "staff list"}</li><li>Within your ${lim(me.perRequest)} limit</li><li>Within what's left for today</li><li>No advance waiting for proof</li>${s === "pending_approval" ? "<li data-wait>Above the owner's approval amount: asked the owner</li>" : ""}</ul>`
      : "";
  return `<div class="imp-slip imp-st-result">
    ${checks}
    <p class="imp-st-result__msg">${esc(r.message)}</p>
    <div class="imp-st-result__foot">${stamp(s, { lg: true, press: true })}${r.tx ? txA(r.tx, "View on Celo", kind === "receipt") : ""}</div>
  </div>`;
}

async function render(): Promise<void> {
  if (!invite) {
    app.innerHTML = `<section class="imp-card"><h1 class="imp-st-h3">Open the link your group sent you</h1><p class="imp-muted">Your page lives at a private link. Ask the group's owner for it.</p></section>`;
    return;
  }
  const me = await api<Me>(`/api/staff/${invite}`);
  useMoney(me);
  askCur = cur;
  // Change is returned in the currency of the advance it came from (members can be paid in any currency).
  const first = me.owed?.[0];
  if (first) {
    me.changeOwed = first.amount;
    me.token = first.token;
    owedCur = first.currency;
  } else owedCur = cur;
  if (me.token) decimals = me.token.decimals;
  document.title = `${me.business} · ${team ? "group float" : "petty cash"} · Imprest`;
  // What's in the group's pot right now, read from Celo (the group wallet is public).
  if (team && me.storeWallet)
    void pub
      .readContract({ address: TOKENS.USDT, abi: erc20, functionName: "balanceOf", args: [me.storeWallet as `0x${string}`] })
      .then((u) => {
        const el = document.getElementById("potLine");
        if (el) el.textContent = `Group float: ${money("USDT", Number(u) / 1e6)} USD₮ right now`;
      })
      .catch(() => document.getElementById("potLine")?.remove());
  app.innerHTML = `${hero(me)}
    ${(me.owedToThem ?? []).map((o) => `<section class="imp-card imp-st-note"><p>The group owes you <b>${esc(money(o.currency, o.amount))}</b> for the over-spend on ${esc(o.purpose)}. The owner pays it back; you'll see it here and on Telegram.</p></section>`).join("")}
    ${me.inReview?.length ? reviewCard(me) : me.open.length ? openCard(me) : askCard(me)}
    ${me.changeOwed > 0 ? changeCard(me) : ""}
    ${historyCard(me)}
    <p class="imp-st-note">${icon("wallet")}<span>Paid in ${esc(token)} to your Celo wallet <span class="imp-addr">${short(me.staffWallet)}</span>${isMiniPay ? " (this MiniPay)" : ""}. You can also ask and prove spends from chat with your invite link.</span></p>`;

  bindCopy(app);

  // ask
  const form = $<HTMLFormElement>("#askForm");
  if (form) {
    app.querySelectorAll<HTMLButtonElement>("[data-ex]").forEach((b) => b.addEventListener("click", () => {
      $<HTMLInputElement>("#text").value = b.dataset.ex!;
      $<HTMLInputElement>("#text").focus();
    }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $<HTMLButtonElement>("#ask");
      const out = $("#askOut");
      btn.disabled = true;
      out.innerHTML = `<div class="imp-slip imp-st-result"><ul class="imp-checks"><li data-wait>Checking your limits…</li></ul></div>`;
      try {
        const r = await api(`/api/staff/${invite}/ask`, { method: "POST", body: JSON.stringify({ text: $<HTMLInputElement>("#text").value, ...(team ? { currency: askCur } : {}) }) });
        out.innerHTML = resultHtml(r, me, "ask");
        if (r.ok && r.status === "paid") setTimeout(render, 6000);
      } catch (err: any) {
        out.innerHTML = `<p class="imp-out imp-out--bad">That didn't go through: ${esc(err.message)}. Check your connection and try again.</p>`;
      } finally {
        btn.disabled = false;
      }
    });
  }

  // what the chosen currency is worth in dollars, so nobody has to know the rate
  if (team && form) {
    const rates = new Map<string, number | null>();
    let showing = 0;
    const money_ = (n: number) => money(askCur, n);
    const round = (n: number) => (n >= 100 ? Math.floor(n) : Math.floor(n * 100) / 100);
    const update = async () => {
      const conv = document.querySelector<HTMLElement>("#conv");
      const can = document.querySelector<HTMLElement>("#canLocal");
      const code = askCur;
      const name = CURRENCIES[code]?.name ?? code;
      $("#askLabel").textContent = `Amount in ${code === "USDT" ? "dollars (USD₮)" : `${CURRENCIES[code]?.prefix ?? ""} (${name})`} and what it's for`;
      if (code === "USDT") {
        if (conv) conv.hidden = true;
        if (can) can.textContent = "";
        return;
      }
      if (conv) conv.hidden = false;
      const ticket = ++showing;
      if (!rates.has(code)) {
        if (conv) conv.textContent = "Getting today's rate…";
        rates.set(code, (await api<{ perUsd: number | null }>(`/api/staff/${invite}/rate?currency=${code}`).catch(() => ({ perUsd: null }))).perUsd);
      }
      if (ticket !== showing) return;
      const rate = rates.get(code) ?? null;
      if (!rate) {
        if (conv) conv.textContent = `Type the amount in ${CURRENCIES[code]?.prefix ?? ""} (${name}). Your limit is in dollars and is checked when you ask.`;
        return;
      }
      if (can) can.textContent = `≈ ${money_(round(Number(can.dataset.usd) * rate))} in ${name} right now`;
      if (!conv) return;
      const n = Number(($<HTMLInputElement>("#text").value.match(/\d[\d,]*(?:\.\d+)?/)?.[0] ?? "").replace(/,/g, ""));
      const base = `$1 ≈ ${money_(Math.round(rate * 100) / 100)} right now`;
      if (!(n > 0)) return void (conv.textContent = `${base}. Up to ≈ ${money_(round(me.perRequest * rate))} per request.`);
      const usdAmt = n / rate;
      conv.innerHTML = `${esc(money_(n))} ≈ <b>${esc(lim(Math.round(usdAmt * 100) / 100))}</b>${usdAmt > me.perRequest ? ` <span style="color:var(--warn,#b45309)">· over your ${esc(lim(me.perRequest))} limit</span>` : ""} · ${esc(base)}`;
    };
    // Picking another currency swaps the examples into amounts that make sense in it.
    const sel = document.querySelector<HTMLSelectElement>("#askCur");
    sel?.addEventListener("change", () => {
      askCur = sel.value;
      const p = (PRESETS[askCur] ?? PRESETS.USDT).map((n) => n.toLocaleString("en-US"));
      const ex = [`${p[1]} team lunch`, `${p[2]} software subscription`, `${p[0]} taxi to the venue`];
      $("#exChips").innerHTML = ex.map((e) => `<button type="button" class="imp-chip" data-ex="${esc(e)}">${esc(e)}</button>`).join("");
      $<HTMLInputElement>("#text").placeholder = ex[0];
      app.querySelectorAll<HTMLButtonElement>("[data-ex]").forEach((b) => b.addEventListener("click", () => {
        $<HTMLInputElement>("#text").value = b.dataset.ex!;
        $<HTMLInputElement>("#text").focus();
        void update();
      }));
      void update();
    });
    $<HTMLInputElement>("#text").addEventListener("input", () => void update());
    app.querySelectorAll<HTMLButtonElement>("[data-ex]").forEach((b) => b.addEventListener("click", () => void update()));
    void update();
  }

  // prove a spend with the vendor payment's transaction hash
  const hf = $<HTMLFormElement>("#hashForm");
  if (hf) {
    hf.addEventListener("submit", async (e) => {
      e.preventDefault();
      const out = $("#hashOut");
      const btn = $<HTMLButtonElement>("#hashGo");
      btn.disabled = true;
      out.innerHTML = `<ul class="imp-checks"><li data-wait>Reading that payment on Celo…</li></ul>`;
      try {
        const r = await api(`/api/staff/${invite}/retire-tx`, { method: "POST", body: JSON.stringify({ hash: $<HTMLInputElement>("#payHash").value.trim() }) });
        out.innerHTML = resultHtml({ ok: r.ok, message: r.message ?? r.error, status: r.status, tx: r.tx }, me, "receipt");
        if (r.ok && r.status === "retired") setTimeout(render, 4000);
      } catch (err: any) {
        out.innerHTML = `<p class="imp-out imp-out--bad">${esc(err.message)}</p>`;
      } finally {
        btn.disabled = false;
      }
    });
  }

  // receipt: read the photo first, show what was read, retire only once the staff member confirms the amount
  const rf = $<HTMLFormElement>("#rcptForm");
  if (rf) {
    const photo = $<HTMLInputElement>("#photo");
    let token = "";
    photo.addEventListener("change", async () => {
      const f = photo.files?.[0];
      const img = $<HTMLImageElement>("#preview");
      if (!f) return;
      img.src = URL.createObjectURL(f);
      img.hidden = false;
      $("#camLabel").classList.add("imp-st-camera--has");
      const out = $("#readOut");
      out.innerHTML = `<ul class="imp-checks"><li data-wait>Reading your receipt…</li></ul>`;
      $("#rcptOut").innerHTML = "";
      const body = new FormData();
      body.set("photo", f);
      try {
        const r = await fetch(`/api/staff/${invite}/receipt/read`, { method: "POST", body }).then((x) => x.json());
        if (r.error) throw new Error(r.error);
        token = r.token;
        $<HTMLInputElement>("#amt").value = r.amount != null ? String(r.amount) : "";
        $("#amtField").hidden = false;
        $("#retire").hidden = false;
        out.innerHTML =
          r.amount != null
            ? `<div class="imp-note">I read <b>${own(me.open[0] ?? {}, r.amount)}</b>${r.date ? ` · ${esc(r.date)}` : ""}${r.payee ? ` · ${esc(r.payee)}` : ""}. Is that the total on the receipt? If not, correct it below.</div>`
            : `<div class="imp-note imp-note--warn">I couldn't read the total. Type the amount on the receipt below.</div>`;
        $<HTMLInputElement>("#amt").focus();
      } catch (err: any) {
        out.innerHTML = `<p class="imp-out imp-out--bad">I couldn't read that photo (${esc(err.message)}). Try a clearer, flatter photo.</p>`;
      }
    });
    rf.addEventListener("submit", async (e) => {
      e.preventDefault();
      const out = $("#rcptOut");
      const amount = $<HTMLInputElement>("#amt").value;
      if (!token) return void (out.innerHTML = `<p class="imp-out imp-out--bad">Add a photo of the receipt first.</p>`);
      if (!(Number(amount) > 0)) return void (out.innerHTML = `<p class="imp-out imp-out--bad">Type the amount on the receipt.</p>`);
      const btn = $<HTMLButtonElement>("#retire");
      btn.disabled = true;
      out.innerHTML = `<div class="imp-slip imp-st-result"><ul class="imp-checks"><li data-wait>Checking it against your advance…</li></ul></div>`;
      const body = new FormData();
      body.set("token", token);
      body.set("amount", amount);
      try {
        const r = await fetch(`/api/staff/${invite}/receipt`, { method: "POST", body }).then((x) => x.json());
        const status = !r.ok ? "refused" : r.status === "review" ? "review" : "retired";
        out.innerHTML = resultHtml({ ok: r.ok, message: r.message ?? r.error, status, tx: r.tx }, me, "receipt");
        if (r.ok && status === "retired") setTimeout(render, 5000);
      } catch (err: any) {
        out.innerHTML = `<p class="imp-out imp-out--bad">That didn't finish: ${esc(err.message)}. Try again on a stronger signal.</p>`;
      } finally {
        btn.disabled = false;
      }
    });
  }

  // the whole open advance back, when it wasn't needed after all
  const o = me.open[0];
  if (o) {
    const code = team ? (o.currency ?? "USDT") : "cNGN";
    const tk = me.currencies?.find((c) => c.code === code) ?? (code === me.currency && me.token ? { address: me.token.address, decimals: me.token.decimals } : { address: CNGN, decimals: 6 });
    const box = document.querySelector<HTMLDetailsElement>("#allBox");
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      void sendBack(me, {
        amount: o.amount, code, token: tk, ways: "#allWays", out: "#allOut", hashInput: "#allHash", check: "#allCheck", flag: "returnall=1", auto: autoReturnAll,
        // The return itself proves it: the advance closes as returned in full.
        confirm: async (hash) => {
          for (let i = 0; i < 10; i++) {
            const r = await api(`/api/staff/${invite}/retire-tx`, { method: "POST", body: JSON.stringify({ hash }) }).catch((e) => ({ ok: false, message: e.message }));
            if (r.ok) return { ok: true, text: r.message ?? "Returned in full. Thank you." };
            if (!r.pending) return { ok: false, text: r.message ?? r.error ?? "That didn't work." };
            await new Promise((res) => setTimeout(res, 3000));
          }
          return { ok: false, text: "I couldn't see that payment yet. If you sent it, it'll be picked up within a few minutes." };
        },
      });
    };
    if (box?.open) start();
    box?.addEventListener("toggle", () => box.open && start());
  }

  if (me.changeOwed > 0)
    await sendBack(me, {
      amount: me.changeOwed, code: owedCur, token: me.token ?? { address: CNGN, decimals: 6 }, ways: "#retWays", out: "#retOut", hashInput: "#retHash", check: "#retCheck", flag: "return=1", auto: autoReturn,
      confirm: async (hash) => {
        for (let i = 0; i < 10; i++) {
          const r = await api(`/api/staff/${invite}/returned`, { method: "POST", body: JSON.stringify({ hash }) }).catch(() => ({ ok: false }));
          if (r.ok) {
            const left = (r.owed ?? []).find((x: any) => x.currency === owedCur)?.amount ?? 0;
            return { ok: true, text: left > 0 ? `Got ${money(owedCur, r.amount)}. ${money(owedCur, left)} still to return.` : `Got ${money(owedCur, r.amount)}. You're all square.` };
          }
          await new Promise((res) => setTimeout(res, 3000));
        }
        return { ok: false, text: "I couldn't see that payment yet. If you sent it, it'll be marked within a few minutes." };
      },
    });
}

/**
 * Sends money back to the group wallet from the member's wallet: a connected wallet signs a plain token
 * transfer, a phone without one opens this page inside a wallet app, a desktop gets a QR code. Used for
 * change and for returning a whole advance.
 */
async function sendBack(
  me: Me,
  o: {
    amount: number; code: string; token: { address: string; decimals: number };
    ways: string; out: string; hashInput: string; check: string; flag: string; auto: boolean;
    confirm: (hash: string) => Promise<{ ok: boolean; text: string }>;
  },
) {
  const out = $(o.out);
  const show = money(o.code, o.amount);
  const name = CURRENCIES[o.code]?.name ?? o.code;
  const confirmIt = async (hash: string) => {
    out.className = "imp-out";
    out.textContent = "Checking on Celo…";
    const r = await o.confirm(hash);
    out.className = `imp-out ${r.ok ? "imp-out--ok" : "imp-out--bad"}`;
    out.textContent = r.text;
    if (r.ok) {
      toast(r.text);
      setTimeout(render, 2500);
    }
  };
  const send = async (eth: any) => {
    out.className = "imp-out";
    try {
      const [from] = await eth.request({ method: "eth_requestAccounts" });
      if (String(from).toLowerCase() !== me.staffWallet.toLowerCase())
        throw new Error(`This wallet isn't the one on your profile (${short(me.staffWallet)}). Switch account in your wallet and try again.`);
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xa4ec" }] }).catch(() => {});
      out.textContent = "Confirm in your wallet…";
      const hash = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: o.token.address, data: transferData(me.storeWallet, o.amount, o.token.decimals) }] });
      await confirmIt(hash);
    } catch (e: any) {
      out.className = "imp-out imp-out--bad";
      out.textContent = e?.code === 4001 ? "You cancelled it in your wallet." : (e?.message ?? String(e));
    }
  };

  // Wired before looking for wallets, so a pasted hash is never missed.
  $(o.check).addEventListener("click", () => {
    const h = $<HTMLInputElement>(o.hashInput).value.trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(h)) void confirmIt(h);
    else {
      out.className = "imp-out imp-out--bad";
      out.textContent = "That doesn't look like a transaction hash (0x followed by 64 characters).";
    }
  });
  const ways = $(o.ways);
  const self = `${location.origin}/staff.html#${invite}&${o.flag}`;
  const bare = self.replace(/^https?:\/\//, "");
  const eip681 = `ethereum:${o.token.address}@42220/transfer?address=${me.storeWallet}&uint256=${baseIn(o.amount, o.token.decimals).toString()}`;
  const wallets = await injectedWallets();
  if (wallets.length) {
    ways.innerHTML = `<p class="imp-small imp-muted">Send ${esc(show)} back with:</p><div class="imp-st-wallets"></div>`;
    const list = ways.querySelector(".imp-st-wallets")!;
    for (const w of wallets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "imp-btn imp-btn--primary";
      if (w.icon) {
        const img = document.createElement("img");
        img.src = w.icon;
        img.alt = "";
        img.width = img.height = 22;
        btn.append(img);
      }
      btn.append(`Return with ${w.name}`);
      btn.addEventListener("click", () => send(w.provider));
      list.append(btn);
    }
    if (o.auto && wallets.length === 1) void send(wallets[0].provider);
  } else if (isMobile) {
    const apps: [string, string][] = [
      ["MiniPay", `https://link.minipay.opera.com/browse?url=${encodeURIComponent(self)}`],
      ["MetaMask", `https://metamask.app.link/dapp/${bare}`],
      ["Trust Wallet", `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(self)}`],
      ["Coinbase Wallet", `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(self)}`],
    ];
    ways.innerHTML = `<p class="imp-small imp-muted">Open this in your wallet, with the amount and address filled in:</p>
      <div class="imp-st-wallets">${apps.map(([n, u]) => `<a class="imp-btn imp-btn--ghost" href="${u}">${n}</a>`).join("")}</div>
      <p class="imp-small imp-muted">Using Rabby, Zerion or another wallet? <button type="button" class="imp-btn imp-btn--quiet imp-btn--sm" data-copyself>Copy this page's link</button> and open it in your wallet's browser.</p>`;
    ways.querySelector<HTMLElement>("[data-copyself]")!.addEventListener("click", async (e) => {
      await navigator.clipboard.writeText(self).catch(() => {});
      (e.currentTarget as HTMLElement).textContent = "Link copied";
    });
  } else {
    const QRCode = (await import("qrcode")).default;
    const qr = await QRCode.toDataURL(eip681, { margin: 1, width: 220 });
    ways.innerHTML = `<div class="imp-st-qr"><img src="${qr}" alt="QR code: send ${esc(show)} ${esc(name)} to the group wallet" width="180" height="180">
      <p class="imp-small">Scan with your phone wallet; the amount and address are filled in. Or install a wallet extension (Rabby, MetaMask, Zerion…) and reload this page.</p></div>`;
  }
}

render().catch((e) => {
  app.innerHTML = `<section class="imp-card"><h1 class="imp-st-h3">This link isn't working</h1><p class="imp-muted">${esc(e.message === "unknown invite" ? "The invite isn't valid any more. Ask the owner for a new link." : e.message)}</p></section>`;
});
