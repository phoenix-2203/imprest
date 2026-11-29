import { $, api, esc, naira, txLink } from "./shared";

const invite = location.hash.slice(1);
const app = $("#app");

async function render() {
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
  <p class=muted style="font-size:.85rem">Payments arrive as cNGN in your Celo wallet (e.g. MiniPay). Prefer Telegram? Use the invite link from your employer.</p>`;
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
