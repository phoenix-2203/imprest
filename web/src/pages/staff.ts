import "../style.css";
import "../styles/staff.css";
import { chrome } from "../ui/chrome";
import { api } from "../api";
import { LOCAL } from "../content/corridors";
import { icon } from "../ui/icons";
import { stamp } from "../ui/stamp";
import { toast } from "../ui/toast";
import { day, daysSince, esc, naira, short, txA } from "../ui/money";
import { money } from "../shared";

/**
 * The staff app: mobile first, light enough for MiniPay on a cheap Android.
 * No chain library here: the one transaction it builds (returning change) is a plain ERC-20 transfer.
 */
const CNGN = "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f";
const [invite, ...flags] = location.hash.slice(1).split("&");
const autoReturn = flags.includes("return=1");
const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
const isMiniPay = !!(window as any).ethereum?.isMiniPay;

chrome("/staff.html", { nav: false, footer: false });
const app = document.querySelector<HTMLElement>("#app")!;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => app.querySelector(s) as T;

type Me = {
  name: string; business: string; perRequest: number; daily: number; leftToday: number | null;
  open: { id: number; amount: number; purpose: string; paid_at: number; pay_tx: string | null }[];
  changeOwed: number; storeWallet: string; staffWallet: string; version?: number; currency?: string;
  history?: { id: number; amount: number; purpose: string; category: string; status: string; receipt_amount: number | null; pay_tx: string | null; retire_tx: string | null; created_at: number; bill: number }[];
};

// v2 teams: limits are in dollars, advances in the member's own currency. v1: everything in naira.
let lim = naira;
let cash = naira;
let token: string = LOCAL.token;
function useMoney(me: Me) {
  if (me.version !== 2) return;
  const c = me.currency ?? "USDT";
  lim = (n: number) => money("USDT", n);
  cash = (n: number) => money(c, n);
  token = c === "USDT" ? "USD₮" : c;
}

/** transfer(address,uint256) calldata, so the page needs no chain library. */
const transferData = (to: string, nairaAmount: number) =>
  "0xa9059cbb" + to.toLowerCase().replace(/^0x/, "").padStart(64, "0") + BigInt(Math.round(nairaAmount * 1e6)).toString(16).padStart(64, "0");
const units = (n: number) => BigInt(Math.round(n * 1e6)).toString();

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

const EXAMPLES = ["8000 diesel for generator", "2500 transport to the market", "4500 printer ink"];

function hero(me: Me) {
  const left = me.leftToday;
  const canAsk = left == null ? me.perRequest : Math.min(me.perRequest, left);
  return `<section class="imp-st-hero" aria-labelledby="hi">
    <p class="imp-eyebrow">${esc(me.business)} · petty cash</p>
    <h1 id="hi">Hi ${esc(me.name)}</h1>
    ${me.open.length
      ? `<p class="imp-st-can">Retire your open advance to ask again.</p>`
      : `<p class="imp-st-can">You can ask for up to</p><p class="imp-money imp-money--xl"><span class="imp-hl">${lim(canAsk)}</span></p>`}
    <p class="imp-muted imp-small">${lim(me.perRequest)} per request · ${left != null ? `${lim(left)} left of ${lim(me.daily)} today` : `${lim(me.daily)} a day`}</p>
  </section>`;
}

function askCard() {
  return `<section class="imp-card imp-st-ask" aria-labelledby="ask-h">
    <h2 id="ask-h">Ask for petty cash</h2>
    <form id="askForm" class="imp-st-form">
      <label class="imp-field"><span>Amount and what it's for</span>
        <input class="imp-input imp-input--big" id="text" name="text" autocomplete="off" inputmode="text" placeholder="8000 diesel for generator" required maxlength="200"></label>
      <div class="imp-chips" aria-label="Examples">${EXAMPLES.map((e) => `<button type="button" class="imp-chip" data-ex="${esc(e)}">${esc(e)}</button>`).join("")}</div>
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
    <p class="imp-money imp-money--lg" style="margin:.4rem 0 .2rem">${cash(o.amount)}</p>
    <p style="margin:0">${esc(o.purpose)}</p>
    <p class="imp-muted imp-small">Paid ${day(o.paid_at)} · <b>${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} open`}</b> ${txA(o.pay_tx, "view on Celo")}</p>
    <hr class="imp-hr">
    <h2 class="imp-st-h3">Retire it: send the receipt</h2>
    <form id="rcptForm" class="imp-st-form">
      <label class="imp-st-camera" id="camLabel">
        <input id="photo" name="photo" type="file" accept="image/*" capture="environment" class="imp-sr" required>
        <span class="imp-st-camera__inner">${icon("camera")}<b>Snap the receipt</b><small>or choose a photo</small></span>
        <img id="preview" alt="Your receipt" hidden>
      </label>
      <div id="readOut" aria-live="polite"></div>
      <label class="imp-field" id="amtField" hidden><span>Amount on the receipt</span>
        <input class="imp-input imp-input--big" id="amt" name="amount" type="number" inputmode="decimal" min="1" step="any" placeholder="e.g. 7850"></label>
      <button class="imp-btn imp-btn--primary imp-btn--lg imp-btn--block" id="retire" hidden>${icon("receipt")}Yes, retire it</button>
    </form>
    <div id="rcptOut" aria-live="polite"></div>
    <p class="imp-muted imp-small" style="margin:.75rem 0 0">Paid the vendor in ${token}? Send the transaction hash to the Telegram bot instead.</p>
  </section>`;
}

function changeCard(me: Me) {
  return `<section class="imp-card imp-st-change" aria-labelledby="ch-h">
    <h2 id="ch-h" class="imp-st-h3">Return your change</h2>
    <p>You owe <b class="imp-hl">${cash(me.changeOwed)}</b> from your last advance. It goes back to ${esc(me.business)}'s float.</p>
    <div id="retWays"></div>
    <details class="imp-st-other"><summary>Sent it another way?</summary>
      <p class="imp-small imp-muted">Send ${cash(me.changeOwed)} ${token} on Celo to <span class="imp-addr">${esc(me.storeWallet)}</span>, then paste the transaction hash.</p>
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
        (r) => `<li><div>${r.bill ? `<b>${esc(r.purpose)}</b>` : `<b>${cash(r.amount)}</b> <span class="imp-muted">${esc(r.purpose)}</span>`}<br>
          <span class="imp-small imp-muted">${day(r.created_at)}${r.receipt_amount != null && !r.bill ? ` · receipt ${cash(r.receipt_amount)}` : ""}${r.bill ? " · paid to the biller" : ""}</span>
          ${r.pay_tx ? `<span class="imp-small"> · ${txA(r.pay_tx, "paid")}</span>` : ""}${r.retire_tx ? `<span class="imp-small"> · ${txA(r.retire_tx, "retired")}</span>` : ""}</div>
          ${stamp(r.status)}</li>`,
      )
      .join("")}</ul></section>`;
}

function resultHtml(r: { ok: boolean; message: string; status?: string; tx?: string | null }, me: Me, kind: "ask" | "receipt") {
  const s = !r.ok ? "refused" : r.status ?? (kind === "receipt" ? "retired" : "paid");
  const checks =
    r.ok && kind === "ask" && (s === "paid" || s === "pending_approval")
      ? `<ul class="imp-checks" data-tick><li>You're on ${esc(me.business)}'s staff list</li><li>Within your ${lim(me.perRequest)} limit</li><li>Within what's left for today</li><li>No advance waiting for a receipt</li>${s === "pending_approval" ? "<li data-wait>Above the owner's approval amount: asked the owner</li>" : ""}</ul>`
      : "";
  return `<div class="imp-slip imp-st-result">
    ${checks}
    <p class="imp-st-result__msg">${esc(r.message)}</p>
    <div class="imp-st-result__foot">${stamp(s, { lg: true, press: true })}${r.tx ? txA(r.tx, "View on Celo") : ""}</div>
  </div>`;
}

async function render(): Promise<void> {
  if (!invite) {
    app.innerHTML = `<section class="imp-card"><h1 class="imp-st-h3">Open the link your employer sent you</h1><p class="imp-muted">Your petty cash page lives at a private link. Ask the owner for it, or use the Telegram invite.</p></section>`;
    return;
  }
  const me = await api<Me>(`/api/staff/${invite}`);
  useMoney(me);
  document.title = `${me.business} · ${me.version === 2 ? "team float" : "petty cash"} · Imprest`;
  app.innerHTML = `${hero(me)}
    ${me.open.length ? openCard(me) : askCard()}
    ${me.changeOwed > 0 ? changeCard(me) : ""}
    ${historyCard(me)}
    <p class="imp-st-note">${icon("wallet")}<span>Paid in ${token} to your Celo wallet <span class="imp-addr">${short(me.staffWallet)}</span>${isMiniPay ? " (this MiniPay)" : ", which works in MiniPay"}. Prefer Telegram? Use your invite link.</span></p>`;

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
        const r = await api(`/api/staff/${invite}/ask`, { method: "POST", body: JSON.stringify({ text: $<HTMLInputElement>("#text").value }) });
        out.innerHTML = resultHtml(r, me, "ask");
        if (r.ok && r.status === "paid") setTimeout(render, 6000);
      } catch (err: any) {
        out.innerHTML = `<p class="imp-out imp-out--bad">That didn't go through: ${esc(err.message)}. Check your connection and try again.</p>`;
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
            ? `<div class="imp-note">I read <b>${cash(r.amount)}</b>${r.date ? ` · ${esc(r.date)}` : ""}${r.payee ? ` · ${esc(r.payee)}` : ""}. Is that the total on the receipt? If not, correct it below.</div>`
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

  if (me.changeOwed > 0) await changeFlow(me);
}

async function changeFlow(me: Me) {
  const out = $("#retOut");
  const confirmReturn = async (hash: string) => {
    out.className = "imp-out";
    out.textContent = "Checking on Celo…";
    for (let i = 0; i < 10; i++) {
      const r = await api(`/api/staff/${invite}/returned`, { method: "POST", body: JSON.stringify({ hash }) }).catch(() => ({ ok: false }));
      if (r.ok) {
        toast(`Returned ${cash(r.amount)}. Thank you.`);
        out.className = "imp-out imp-out--ok";
        out.textContent = r.stillOwed > 0 ? `Got ${cash(r.amount)}. ${cash(r.stillOwed)} still to return.` : `Got ${cash(r.amount)}. You're all square.`;
        setTimeout(render, 2500);
        return;
      }
      await new Promise((res) => setTimeout(res, 3000));
    }
    out.className = "imp-out imp-out--bad";
    out.textContent = "I couldn't see that payment yet. If you sent it, it'll be marked within a few minutes.";
  };
  const sendReturn = async (eth: any) => {
    out.className = "imp-out";
    try {
      const [from] = await eth.request({ method: "eth_requestAccounts" });
      if (String(from).toLowerCase() !== me.staffWallet.toLowerCase())
        throw new Error(`This wallet isn't the one on your petty cash profile (${short(me.staffWallet)}). Switch account in your wallet and try again.`);
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xa4ec" }] }).catch(() => {});
      out.textContent = "Confirm in your wallet…";
      const hash = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: CNGN, data: transferData(me.storeWallet, me.changeOwed) }] });
      await confirmReturn(hash);
    } catch (e: any) {
      out.className = "imp-out imp-out--bad";
      out.textContent = e?.code === 4001 ? "You cancelled it in your wallet." : (e?.message ?? String(e));
    }
  };

  const ways = $("#retWays");
  // One-tap return only knows cNGN for now; other currencies use "Sent it another way?".
  if (me.version === 2 && me.currency !== "cNGN") return;
  const self = `${location.origin}/staff.html#${invite}&return=1`;
  const bare = self.replace(/^https?:\/\//, "");
  const eip681 = `ethereum:${CNGN}@42220/transfer?address=${me.storeWallet}&uint256=${units(me.changeOwed)}`;
  const wallets = await injectedWallets();
  if (wallets.length) {
    ways.innerHTML = `<p class="imp-small imp-muted">Return ${cash(me.changeOwed)} with:</p><div class="imp-st-wallets"></div>`;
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
      btn.addEventListener("click", () => sendReturn(w.provider));
      list.append(btn);
    }
    if (autoReturn && wallets.length === 1) void sendReturn(wallets[0].provider);
  } else if (isMobile) {
    const apps: [string, string][] = [
      ["MiniPay", `https://link.minipay.opera.com/browse?url=${encodeURIComponent(self)}`],
      ["MetaMask", `https://metamask.app.link/dapp/${bare}`],
      ["Trust Wallet", `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(self)}`],
      ["Coinbase Wallet", `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(self)}`],
    ];
    ways.innerHTML = `<p class="imp-small imp-muted">Open this in your wallet, with the amount and address filled in:</p>
      <div class="imp-st-wallets">${apps.map(([n, u]) => `<a class="imp-btn imp-btn--ghost" href="${u}">${n}</a>`).join("")}<a class="imp-btn imp-btn--ghost" href="${eip681}">Other wallet app</a></div>
      <p class="imp-small imp-muted">Using Rabby, Zerion or another wallet? <button type="button" class="imp-btn imp-btn--quiet imp-btn--sm" id="copySelf">Copy this page's link</button> and open it in your wallet's browser.</p>`;
    $("#copySelf").addEventListener("click", async (e) => {
      await navigator.clipboard.writeText(self).catch(() => {});
      (e.currentTarget as HTMLElement).textContent = "Link copied";
    });
  } else {
    const QRCode = (await import("qrcode")).default;
    const qr = await QRCode.toDataURL(eip681, { margin: 1, width: 220 });
    ways.innerHTML = `<div class="imp-st-qr"><img src="${qr}" alt="QR code: send ${cash(me.changeOwed)} cNGN to the store wallet" width="180" height="180">
      <p class="imp-small">Scan with your phone wallet; the amount and address are filled in. Or install a wallet extension (Rabby, MetaMask, Zerion…) and reload this page.</p></div>`;
  }
  $("#retCheck").addEventListener("click", () => {
    const h = $<HTMLInputElement>("#retHash").value.trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(h)) void confirmReturn(h);
    else {
      out.className = "imp-out imp-out--bad";
      out.textContent = "That doesn't look like a transaction hash (0x followed by 64 characters).";
    }
  });
}

render().catch((e) => {
  app.innerHTML = `<section class="imp-card"><h1 class="imp-st-h3">This link isn't working</h1><p class="imp-muted">${esc(e.message === "unknown invite" ? "The invite isn't valid any more. Ask the owner for a new link." : e.message)}</p></section>`;
});
