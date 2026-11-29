import { encodeFunctionData } from "viem";
import QRCode from "qrcode";
import { $, api, erc20, esc, naira, TOKENS, txLink, units } from "./shared";

const [invite, ...flags] = location.hash.slice(1).split("&");
const autoReturn = flags.includes("return=1");
const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
const app = $("#app");

async function render(): Promise<void> {
  if (!invite) return (app.innerHTML = `<p>Open the link your employer sent you.</p>`);
  const me = await api(`/api/staff/${invite}`);
  app.innerHTML = `
  <h1>Hi ${esc(me.name)}</h1>
  <p class=lead>${esc(me.business)} petty cash. Up to ${naira(me.perRequest)} per request${me.leftToday != null ? `, ${naira(me.leftToday)} left today` : ""}.</p>
  ${
    me.open.length
      ? `<div class=card><h2>Retire your advance</h2>
         <p>You have ${naira(me.open[0].amount)} for ${esc(me.open[0].purpose)} open. Upload the receipt and the amount it shows.</p>
         <label>Receipt photo</label><input id=photo type=file accept="image/*" capture=environment>
         <label>Amount on the receipt (₦, optional: I read it from the photo)</label><input id=amt type=number min=1>
         <p><button id=retire>Send receipt</button></p><div id=rout class=msg></div></div>`
      : `<div class=card><h2>Ask for petty cash</h2>
         <label>Amount and what it's for</label><input id=text placeholder="8000 diesel for generator">
         <p><button id=ask>Ask</button></p><div id=out class=msg></div></div>`
  }
  ${
    me.changeOwed > 0
      ? `<div class=card><h2>Return your change</h2>
         <p>You owe <b>${naira(me.changeOwed)}</b> change from your last advance. It goes back to ${esc(me.business)}'s petty cash.</p>
         <div id=retWays></div>
         <details style="margin-top:.6rem"><summary class=muted style="font-size:.85rem">Sent it another way?</summary>
           <p class=muted style="font-size:.85rem">Send ${naira(me.changeOwed)} cNGN on Celo to <span class=mono>${esc(me.storeWallet)}</span>, then paste the transaction hash:</p>
           <input id=retHash placeholder="0x…"><button class=ghost id=retCheck style="margin-top:.4rem">I've sent it</button>
         </details>
         <div id=retOut class=msg></div></div>`
      : ""
  }
  <p class=muted style="font-size:.85rem">Payments arrive as cNGN in your Celo wallet (e.g. MiniPay). Prefer Telegram? Use the invite link from your employer.</p>`;
  const confirmReturn = async (hash: string) => {
    const out = $("#retOut");
    out.textContent = "Checking on Celo…";
    for (let i = 0; i < 10; i++) {
      const r = await api(`/api/staff/${invite}/returned`, { method: "POST", body: JSON.stringify({ hash }) }).catch(() => ({ ok: false }));
      if (r.ok) {
        out.className = "msg";
        out.innerHTML = `Returned ${naira(r.amount)}. ${r.stillOwed > 0 ? `Still owed: ${naira(r.stillOwed)}.` : "You're all square."} ${txLink(hash)}`;
        setTimeout(render, 3000);
        return;
      }
      await new Promise((res) => setTimeout(res, 3000));
    }
    out.className = "msg bad";
    out.textContent = "I couldn't see that payment yet. If you sent it, it'll be marked within a few minutes.";
  };
  const sendReturn = async () => {
    const out = $("#retOut");
    const eth = (window as any).ethereum;
    try {
      const [from] = await eth.request({ method: "eth_requestAccounts" });
      if (String(from).toLowerCase() !== me.staffWallet.toLowerCase()) throw new Error(`This wallet isn't the one on your petty cash profile (${me.staffWallet.slice(0, 6)}…${me.staffWallet.slice(-4)}).`);
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xa4ec" }] }).catch(() => {});
      const data = encodeFunctionData({ abi: erc20, functionName: "transfer", args: [me.storeWallet, units(me.changeOwed)] });
      out.textContent = "Confirm in your wallet…";
      const hash = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: TOKENS.cNGN, data }] });
      await confirmReturn(hash);
    } catch (e: any) {
      out.className = "msg bad";
      out.textContent = e?.message ?? String(e);
    }
  };

  // How the return is sent depends on where this page is open.
  const ways = $("#retWays");
  if (ways && me.changeOwed > 0) {
    const self = `${location.origin}/staff.html#${invite}&return=1`;
    const eip681 = `ethereum:${TOKENS.cNGN}@42220/transfer?address=${me.storeWallet}&uint256=${units(me.changeOwed)}`;
    if ((window as any).ethereum) {
      // Inside a wallet browser (MiniPay, MetaMask…) or with a browser extension: connect and send.
      ways.innerHTML = `<button id=ret>Connect wallet and return ${naira(me.changeOwed)}</button>`;
      $("#ret").addEventListener("click", sendReturn);
      if (autoReturn) void sendReturn();
    } else if (isMobile) {
      // On a phone (e.g. opened from Telegram): hand over to the wallet app with this page and the amount ready.
      ways.innerHTML = `<p><a class=btn href="https://link.minipay.opera.com/browse?url=${encodeURIComponent(self)}">Return in MiniPay</a></p>
        <p><a class="btn ghost" href="https://metamask.app.link/dapp/${self.replace(/^https?:\/\//, "")}">Return in MetaMask</a>
        <a class="btn ghost" href="${eip681}">Other wallet</a></p>`;
    } else {
      // Desktop with no wallet: scan with the phone wallet.
      const qr = await QRCode.toDataURL(eip681, { margin: 1, width: 220 });
      ways.innerHTML = `<p>Scan with your phone wallet. The amount and address are filled in:</p><img src="${qr}" alt="Payment QR" width=220 height=220>
        <p class=muted style="font-size:.85rem">Or open this page on your phone.</p>`;
    }
  }
  $("#retCheck")?.addEventListener("click", () => {
    const h = $<HTMLInputElement>("#retHash").value.trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(h)) void confirmReturn(h);
  });
  $("#ask")?.addEventListener("click", async () => {
    const out = $("#out");
    out.textContent = "Checking…";
    const r = await api(`/api/staff/${invite}/ask`, { method: "POST", body: JSON.stringify({ text: $<HTMLInputElement>("#text").value }) }).catch((e) => ({ ok: false, message: e.message }));
    out.className = r.ok ? "msg" : "msg bad";
    out.innerHTML = `${esc(r.message)} ${txLink(r.tx)}`;
  });
  $("#retire")?.addEventListener("click", async () => {
    const out = $("#rout");
    const file = $<HTMLInputElement>("#photo").files?.[0];
    const amount = $<HTMLInputElement>("#amt").value;
    if (!file) return (out.textContent = "Add a photo of the receipt.");
    const form = new FormData();
    form.set("photo", file);
    if (amount) form.set("amount", amount);
    out.textContent = "Reading your receipt…";
    const r = await fetch(`/api/staff/${invite}/receipt`, { method: "POST", body: form }).then((x) => x.json());
    out.className = r.ok ? "msg" : "msg bad";
    out.innerHTML = `${esc(r.message ?? r.error)} ${txLink(r.tx)}`;
    if (r.ok) setTimeout(render, 2500);
  });
}

render().catch((e) => (app.innerHTML = `<p class="msg bad">${esc(e.message)}</p>`));
