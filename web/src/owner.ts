import { CELO, NATIVE_TOKEN, signerFromPasskey, agentPageUrl, approvedSignatureCheckers, createClient, deserializeSession, erc8004AgentCount, keyHashForSessionOrKey, serializeSession, type Signer } from "@altananetwork/sdk";
import { encodeFunctionData, getAddress, getContractAddress, type Address } from "viem";
import { Bytes, Hash, Hex, P256, PublicKey, WebAuthnP256 } from "ox";
import { $, api, ATTRIBUTION, erc20, esc, factoryAbi, fromUnits, header, naira, policyAbi, teamAbi, teamFactoryAbi, CURRENCIES, money, usd, pub, short, TEXTILE_REACTOR, TOKENS, txLink, units } from "./shared";

header("/owner.html");
const client = createClient({ chains: [CELO], appCode: ATTRIBUTION });
const app = $("#app");
const store = {
  get token() { return localStorage.getItem("imprest.owner") ?? ""; },
  set token(v: string) { localStorage.setItem("imprest.owner", v); },
  get wallet() { return localStorage.getItem("imprest.wallet") ?? ""; },
  set wallet(v: string) { localStorage.setItem("imprest.wallet", v); },
};
let cfg: { factory: Address; teamFactory: Address; bot: string; bills?: boolean };
/** Everything a group member can be paid in: the group contract pays these out of the wallet. */
const TEAM_TOKENS: Address[] = [
  TOKENS.USDT,
  TOKENS.cNGN,
  "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22", // IDRX
  "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0", // wBRL
  "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D", // wARS
  "0x337E7456B420bD3481e7FA61fA9850343d610d34", // wMXN
  "0x8a1D45e102e886510e891d2Ec656a708991e2D76", // wCOP
];
/** The payout currencies other than USD₮, with their token units (mirrors agent/src/currencies.ts). */
const LOCAL: { code: string; address: Address; decimals: number }[] = [
  { code: "cNGN", address: TOKENS.cNGN, decimals: 6 },
  { code: "IDRX", address: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22", decimals: 2 },
  { code: "wBRL", address: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0", decimals: 18 },
  { code: "wARS", address: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D", decimals: 18 },
  { code: "wMXN", address: "0x337E7456B420bD3481e7FA61fA9850343d610d34", decimals: 18 },
  { code: "wCOP", address: "0x8a1D45e102e886510e891d2Ec656a708991e2D76", decimals: 18 },
];
const localUnits = (n: number, decimals: number) => BigInt(Math.floor(n)) * 10n ** BigInt(decimals);
let admin: { wallet: { address: Address }; signer: Signer } | null = null;

/** Same scope as agent/src/permissions.ts: convert USD₮ and pay through the policy. Nothing else. */
function agentPermissions(policy: Address, usdtPerDay: number, team = false, perUsd: Record<string, number | null> = {}) {
  // v2 (same as agent/src/permissions.ts teamPermissions): the float swaps on Textile, and the group
  // contract measures the cost between mark and advance. Money a member sends back is sold for USD₮:
  // each payout currency may be approved (the wallet revokes approvals after each batch), capped per day
  // at the USD₮ cap converted at today's rate.
  if (team) {
    const local = LOCAL.flatMap((l) => {
      const rate = perUsd[l.code];
      return rate && rate > 0 ? [{ token: l.address, limit: localUnits(usdtPerDay * rate, l.decimals) }] : [];
    });
    return {
      calls: [
        { to: TOKENS.USDT, signature: "approve(address,uint256)" },
        { to: TEXTILE_REACTOR },
        { to: policy, signature: "mark(address)" },
        { to: policy, signature: "advance(bytes32,address,address,uint128,uint128,bytes32)" },
        { to: policy, signature: "retire(bytes32,uint128,bytes32)" },
        ...local.map((l) => ({ to: l.token, signature: "approve(address,uint256)" })),
      ],
      spend: [{ token: TOKENS.USDT, limit: units(usdtPerDay), period: "day" as const }, ...local.map((l) => ({ token: l.token, limit: l.limit, period: "day" as const }))],
    };
  }
  return {
    calls: [
      { to: TOKENS.USDT, signature: "approve(address,uint256)" },
      { to: TEXTILE_REACTOR },
      { to: policy, signature: "disburse(bytes32,address,uint128,bytes32)" },
      { to: policy, signature: "retire(bytes32,uint128,bytes32)" },
    ],
    spend: [{ token: TOKENS.USDT, limit: units(usdtPerDay), period: "day" as const }],
  };
}

/** The agent's key never leaves the server; the browser only needs its public half to grant it. */
const agentSigner = (k: { address: Address; publicKey: `0x${string}` }): Signer => ({
  type: "privateKey",
  address: k.address,
  publicKey: k.publicKey,
  signDigest: async () => {
    throw new Error("The agent key stays on the server");
  },
});

/**
 * The passkey's public half (credential id + P-256 public key, no secret) is kept on this device so the
 * owner can act before the wallet's first transaction, when Altana can't look the key up on chain yet.
 */
const CRED_KEY = "imprest.passkey";
type Cred = { kind: "webauthn"; id: string; publicKey: `0x${string}`; rpId?: string };
const savedCred = (): Cred | null => {
  try {
    const c = JSON.parse(localStorage.getItem(CRED_KEY) ?? "null");
    return c && c.wallet && store.wallet && getAddress(c.wallet) === getAddress(store.wallet) ? c.cred : null;
  } catch {
    return null;
  }
};
const saveCred = (wallet: string, cred: Cred) => localStorage.setItem(CRED_KEY, JSON.stringify({ wallet, cred }));

/**
 * Finds a passkey's public key from two signatures (ECDSA public-key recovery): each signature gives two
 * candidate keys and only the real one appears in both. Two passkey prompts, nothing secret leaves the device.
 */
async function recoverCredential(): Promise<Cred> {
  const sets: string[][] = [];
  let id = "";
  for (let i = 0; i < 2; i++) {
    const r = await WebAuthnP256.sign({ challenge: Hex.random(32) });
    if (id && r.id !== id) throw new Error("Pick the same passkey both times.");
    id = r.id;
    const digest = Hash.sha256(Bytes.concat(Bytes.fromHex(r.metadata.authenticatorData), Hash.sha256(Bytes.fromString(r.metadata.clientDataJSON))));
    sets.push(([0, 1] as const).map((y) => PublicKey.toHex(P256.recoverPublicKey({ payload: digest, signature: { ...r.signature, yParity: y } }), { includePrefix: false })));
  }
  const key = sets[0].find((k) => sets[1].includes(k));
  if (!key) throw new Error("Couldn't work out that passkey's key. Try again.");
  return { kind: "webauthn", id, publicKey: key as `0x${string}`, rpId: location.hostname };
}

/**
 * Wallet apps' built-in browsers (Zerion, MetaMask, Trust, MiniPay, Coinbase, OKX, Bitget, Rainbow…) don't let
 * a website make or use a passkey; iOS only allows that in Safari and apps Apple has cleared for the domain.
 * Owners set up and approve with a passkey, so they're sent to the phone's own browser.
 */
const ua = navigator.userAgent;
const inWalletBrowser =
  /Zerion|MetaMaskMobile|Trust|MiniPay|Opera Mini|CoinbaseWallet|OKApp|Bitget|BitKeep|Rainbow|imToken|TokenPocket|Valora|Phantom|Rabby|SafePal|Binance/i.test(ua) ||
  (/iPhone|iPad|Android/i.test(ua) && !!(window as any).ethereum);
const isIOS = /iPhone|iPad/i.test(ua);
const openElsewhereNote = () => `<div class="imp-note imp-note--warn" id=walletBrowser style="margin-bottom:1rem">
  <strong>Open this page in ${isIOS ? "Safari" : "Chrome"}.</strong> Wallet apps' built-in browsers can't create or use passkeys, and your group wallet is held by a passkey.
  Copy the link, then paste it into ${isIOS ? "Safari" : "Chrome"}. (Members can use any browser, wallet apps included.)
  <p style="margin:.5rem 0 0"><button class=ghost id=copyLink>Copy link</button></p></div>`;
const wireOpenElsewhere = () => {
  const b = document.querySelector<HTMLButtonElement>("#copyLink");
  if (b) b.onclick = async () => { try { await navigator.clipboard.writeText(location.href); b.textContent = "Copied"; } catch { prompt("Copy this link", location.href); } };
};
/** WebAuthn's own errors, in plain words. */
const plainError = (e: any): string => {
  const m = String(e?.message ?? e);
  if (e?.name === "NotAllowedError" || /not allowed by the user agent|denied permission|Failed to create credential|NotAllowedError/i.test(m))
    return inWalletBrowser
      ? `This wallet app's browser can't use passkeys. Open the page in ${isIOS ? "Safari" : "Chrome"} instead (Copy link above).`
      : "The passkey prompt was closed or blocked. Try again, and make sure this is your phone's own browser (Safari or Chrome), not a wallet app's.";
  if (e?.name === "InvalidStateError") return "This device already has a passkey for Imprest. Use \"Unlock with your passkey\" below.";
  return m;
};

async function unlock() {
  if (admin) return admin;
  const cred = savedCred();
  if (cred && store.wallet) {
    admin = { wallet: { address: store.wallet as Address }, signer: signerFromPasskey(cred) };
    return admin;
  }
  try {
    const r = await client.recoverFromPasskey();
    if (store.wallet && getAddress(r.address) !== getAddress(store.wallet)) throw new Error("That passkey belongs to a different wallet");
    admin = { wallet: { address: r.address }, signer: r.signer };
    return admin;
  } catch (e: any) {
    // A new wallet has no key on chain until its first transaction. Rebuild the signer from the passkey itself.
    if (!store.wallet || !/no keys registered|never executed/i.test(String(e?.message))) throw e;
    const status = document.querySelector<HTMLElement>("#out");
    if (status) status.textContent = "Confirm with your passkey twice more so this device can use it again.";
    const c = await recoverCredential();
    saveCred(store.wallet, c);
    admin = { wallet: { address: store.wallet as Address }, signer: signerFromPasskey(c) };
    return admin;
  }
}

async function exec(calls: { to: Address; data: `0x${string}`; value?: bigint }[], feeToken?: Address) {
  const a = await unlock();
  // Fees in USD₮ when the float has some, otherwise in CELO (a new team has CELO before its float arrives).
  if (!feeToken) {
    const bal = await pub.readContract({ address: TOKENS.USDT, abi: erc20, functionName: "balanceOf", args: [a.wallet.address] }).catch(() => 0n);
    feeToken = bal >= 50_000n ? TOKENS.USDT : (NATIVE_TOKEN as Address);
  }
  const r = await client.execute({ wallet: a.wallet, signer: a.signer, calls: calls.map((c) => ({ value: 0n, ...c })), feeToken });
  if (r.status !== "CONFIRMED") throw new Error(`Transaction ${r.status.toLowerCase()} (code ${r.statusCode ?? "?"})`);
  return r.transactionHash!;
}

function busy<T>(btn: HTMLButtonElement, out: HTMLElement, fn: () => Promise<T>) {
  return async () => {
    btn.disabled = true;
    out.className = "msg";
    out.textContent = "Working… approve with your passkey when asked.";
    try {
      await fn();
    } catch (e: any) {
      out.className = "msg bad";
      out.textContent = plainError(e);
    } finally {
      btn.disabled = false;
    }
  };
}

// ------------------------------------------------------------------ setup

function setupView() {
  app.innerHTML = `
  <h1>Start a group float</h1>
  ${inWalletBrowser ? openElsewhereNote() : ""}
  <p class=lead>One USD₮ float. Members ask from their phone and get paid in their own stablecoin, only inside the limits you set here, and only after proving their last spend.</p>
  <div class=card>
    <ol class=steps>
      <li class=now>Create your group wallet. A passkey (Face ID or fingerprint) holds it; nobody else, including us, can move your money.</li>
      <li>Add USD₮ on Celo to the wallet.</li>
      <li>Set your limits and switch the agent on.</li>
    </ol>
    <label>Group name</label><input id=name placeholder="e.g. Nightshift Labs" maxlength=80>
    <p><button id=go>Create wallet with passkey</button></p><div id=out class=msg></div>
    <p class=muted style="font-size:.85rem">Already set up on this device? <a href=# id=back>Unlock with your passkey</a></p>
  </div>`;
  wireOpenElsewhere();
  const go = $<HTMLButtonElement>("#go");
  go.onclick = busy(go, $("#out"), async () => {
    const name = $<HTMLInputElement>("#name").value.trim();
    if (!name) throw new Error("Enter your group name");
    const w = await client.createPasskeyWallet({ name: `Imprest · ${name}` });
    admin = { wallet: { address: w.address }, signer: w.signer };
    if (w.signer.credential.kind === "webauthn") saveCred(w.address, w.signer.credential as Cred);
    const biz = await api("/api/businesses", { method: "POST", body: JSON.stringify({ name, wallet: w.address }) });
    store.token = biz.ownerToken;
    store.wallet = w.address;
    await render();
  });
  $("#back").onclick = async (e) => {
    e.preventDefault();
    try {
      await unlock();
    } catch (err: any) {
      $("#out").className = "msg bad";
      $("#out").textContent = plainError(err);
      return;
    }
    store.wallet = admin!.wallet.address;
    $("#out").textContent = store.token ? "Unlocked." : "This device doesn't have your owner link. Open Imprest on the device you set it up on.";
    if (store.token) render();
  };
}

/** Copy (with a select-the-text fallback), a QR of the plain address (every wallet and exchange reads it), and balance polling. */
function wireFunding(wallet: string, usdt: bigint, celo: number) {
  const addr = $("#fundAddr");
  const copy = $<HTMLButtonElement>("#copyAddr");
  const selectAddr = () => {
    const r = document.createRange();
    r.selectNodeContents(addr);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  };
  addr.onclick = selectAddr;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(wallet);
      copy.textContent = "Copied ✓";
    } catch {
      selectAddr();
      document.execCommand?.("copy");
      copy.textContent = "Selected: tap Copy";
    }
    setTimeout(() => (copy.textContent = "Copy address"), 2500);
  };
  const show = $<HTMLButtonElement>("#showQr");
  const box = $("#qrBox");
  show.onclick = async () => {
    if (!box.hidden) return void ((box.hidden = true), (show.textContent = "Show QR code"));
    const QRCode = (await import("qrcode")).default;
    const qr = await QRCode.toDataURL(wallet, { margin: 1, width: 440 });
    box.innerHTML = `<img src="${qr}" width=220 height=220 alt="QR code of the group wallet address ${esc(wallet)}"><p class=muted style="font-size:.85rem;margin:.4rem 0 0">Scan from any Celo wallet or exchange withdrawal screen. Pick the <b>Celo</b> network.</p>`;
    box.hidden = false;
    show.textContent = "Hide QR code";
  };
  // Balances refresh by themselves while this page is open.
  const timer = setInterval(async () => {
    if (!document.body.contains(addr)) return clearInterval(timer);
    try {
      const [u, c] = await Promise.all([
        pub.readContract({ address: TOKENS.USDT, abi: erc20, functionName: "balanceOf", args: [wallet as Address] }),
        pub.getBalance({ address: wallet as Address }),
      ]);
      if (u !== usdt || Math.abs(Number(c) / 1e18 - celo) > 0.001) { clearInterval(timer); render(); }
    } catch {}
  }, 10000);
}

async function fundAndActivateView(me: any) {
  const usdt = await pub.readContract({ address: TOKENS.USDT, abi: erc20, functionName: "balanceOf", args: [me.business.wallet] });
  const celo = Number(await pub.getBalance({ address: me.business.wallet })) / 1e18;
  const v2 = me.business.version === 2;
  const lookup = () =>
    v2
      ? pub.readContract({ address: cfg.teamFactory, abi: teamFactoryAbi, functionName: "teamOf", args: [me.business.wallet] })
      : pub.readContract({ address: cfg.factory, abi: factoryAbi, functionName: "policyOf", args: [me.business.wallet] });
  const policy = me.business.policy ?? (await lookup());
  const cur = v2 ? "$" : "₦";
  // A team still on an older group contract (from before swaps moved into the wallet) moves to the current one.
  const latest = v2 && cfg.teamFactory ? await pub.readContract({ address: cfg.teamFactory, abi: teamFactoryAbi, functionName: "teamOf", args: [me.business.wallet] }) : null;
  const hasPolicy = !/^0x0+$/.test(policy);
  const outdated = v2 && hasPolicy && latest != null && getAddress(latest) !== getAddress(policy as Address);
  app.innerHTML = `
  <h1>${esc(me.business.name)}</h1>
  ${outdated ? `<div class="imp-note imp-note--warn" style="margin-bottom:1rem">There's a newer group contract: payouts in other currencies need it. Your wallet, CELO and USD₮ stay as they are; you'll add your members again. <button class=ghost id=upgrade>Move to the new group contract</button></div>` : ""}
  ${v2 ? "" : `<div class="imp-note imp-note--warn" style="margin-bottom:1rem">This store was set up on the old naira rules. Switch it to group rules: limits in dollars, each member paid in their own currency. Your wallet and its CELO stay as they are. <button class=ghost id=upgrade>Switch to group rules</button></div>`}
  <div class=card>
    <ol class=steps>
      <li class=done>Group wallet created. Send CELO <b>on the Celo network</b> to this address:
        <div class=fundbox>
          <code class="mono fundaddr" id=fundAddr>${esc(me.business.wallet)}</code>
          <p class=fundbtns><button type=button id=copyAddr>Copy address</button> <button type=button class=ghost id=showQr>Show QR code</button></p>
          <div id=qrBox hidden></div>
        </div>
        <span class=muted style="font-size:.85rem">Only send on Celo. Tokens sent on another network (Ethereum, Tron, BNB…) won't arrive. Balances update here by themselves.</span></li>
      <li class="${celo >= 25 ? "done" : "now"}">Add <b>30 CELO</b> <span class=muted>(about $1.70)</span>. A one-time setup cost, with room to spare for later fees.
        <details class=why><summary>What it covers</summary>Two Altana key registrations, yours and the agent's, at $0.50 each, plus network fees: about 22 CELO. The rest stays in your wallet.</details>
        Balance: <b>${celo.toFixed(2)} CELO</b> <a href=# id=refresh>refresh</a></li>
      <li class="${celo >= 25 ? "now" : ""}">Set your limits and switch the agent on.</li>
      <li>Add the group's USD₮ float, any time after. Members are paid from it. ${usdt > 0n ? `Balance now: <b>${fromUnits(usdt).toFixed(2)} USD₮</b>` : "You'll find the address and QR code on your group page."}</li>
    </ol>
    <div class=row>
      <div><label>Most the whole group can draw in a day (${cur})</label><input id=floatCap type=number value=${v2 ? 200 : 100000} min=1></div>
      <div><label>${v2 ? "Most USD₮ the agent may move in a day" : "Most USD₮ the agent may convert in a day"}</label><input id=usdtCap type=number value=100 min=1>${v2 ? `<span class=muted style="font-size:.8rem;display:block;margin-top:.25rem">Also caps, at today's rate, how much returned money in each currency it can swap back to USD₮.</span>` : ""}</div>
      <div><label>Ask me before paying more than (${cur})</label><input id=approve type=number value=${me.business.approvalOver}></div>
      <div><label>Agent key lasts</label><select id=keyDays><option value=7>7 days</option><option value=30 selected>30 days</option><option value=90>90 days</option></select></div>
    </div>
    <p><button id=go ${celo >= 25 || hasPolicy ? "" : "disabled"}>${hasPolicy ? "Switch the agent on" : "Create limits and switch the agent on"}</button></p>
    <div id=out class=msg></div>
    <p class=muted style="font-size:.85rem">${v2 ? "This creates your group's spending rules on Celo, lets them pay members from your USD₮ float (swapped by Textile into each member's own currency), and gives the agent a key (for as long as you choose above) that can only pay and close advances through those rules." : "This creates your petty cash rules on Celo, lets them pay out cNGN from your wallet, and gives the agent a key (for as long as you choose above) that can only convert USD₮ (up to your daily cap) and pay staff through those rules."} You can switch it off any time.</p>
  </div>`;
  $("#refresh").onclick = (e) => (e.preventDefault(), render());
  wireFunding(me.business.wallet, usdt, celo);
  const up = document.querySelector<HTMLButtonElement>("#upgrade");
  if (up) up.onclick = busy(up, $("#out"), async () => {
    await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ upgrade: true }) });
    await render();
  });
  const go = $<HTMLButtonElement>("#go");
  go.onclick = busy(go, $("#out"), async () => {
    const floatCap = Number($<HTMLInputElement>("#floatCap").value);
    const usdtCap = Number($<HTMLInputElement>("#usdtCap").value);
    const keyDays = [7, 30, 90].includes(Number($<HTMLSelectElement>("#keyDays").value)) ? Number($<HTMLSelectElement>("#keyDays").value) : 30;
    await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ approvalOver: Number($<HTMLInputElement>("#approve").value) }) });
    let p = policy as Address;
    // The rules contract pays members out of the wallet: v2 in USD₮ or any team currency, v1 in cNGN.
    const payTokens = v2 ? TEAM_TOKENS : [TOKENS.cNGN];
    const approveAll = (to: Address) => payTokens.map((t) => ({ to: t, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [to, 2n ** 255n] }) }));
    if (!hasPolicy) {
      const f = v2 ? { address: cfg.teamFactory, abi: teamFactoryAbi } : { address: cfg.factory, abi: factoryAbi };
      // One passkey tap for "create the rules" and "let them pay": the factory deploys with CREATE, so the new
      // contract's address follows from the factory's nonce. If someone else's team lands first, the guess is
      // wrong and the approvals below run again for the real address. A wrong guess is harmless: a team
      // contract can only pull from the wallet that created it (its immutable float).
      const nonce = await pub.getTransactionCount({ address: f.address });
      const guess = getContractAddress({ from: f.address, nonce: BigInt(nonce) });
      await exec([{ to: f.address, data: encodeFunctionData({ abi: f.abi, functionName: "create", args: [units(floatCap)] }) }, ...approveAll(guess)], NATIVE_TOKEN as Address);
      p = (await lookup()) as Address;
    }
    // Checked every time, so a retry after a half-finished setup (or a wrong guess above) still approves.
    const missing: Address[] = [];
    for (const t of payTokens) {
      const allowance = await pub.readContract({ address: t, abi: erc20, functionName: "allowance", args: [me.business.wallet, p] });
      if (allowance < 2n ** 200n) missing.push(t);
    }
    if (missing.length) await exec(missing.map((t) => ({ to: t, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [p, 2n ** 255n] }) })), NATIVE_TOKEN as Address);
    const a = await unlock();
    // Today's rates turn the one USD₮ cap into a cap for each payout currency (for swapping returns back).
    const rates: Record<string, number | null> = v2 ? ((await api("/api/me/rates", { token: store.token }).catch(() => null))?.perUsd ?? {}) : {};
    // If the returns permissions are ever refused, switch on without them: returns then need the owner's passkey.
    let withReturns = v2;
    const grantOnce = (key: { address: Address; publicKey: `0x${string}` }) => client.grantSession({
      wallet: a.wallet,
      signer: a.signer,
      sessionSigner: agentSigner(key),
      permissions: agentPermissions(p, usdtCap, v2, withReturns ? rates : {}),
      expiry: Math.floor(Date.now() / 1000) + keyDays * 86400,
      // Setup is paid in CELO, so a team can switch the agent on before its USD₮ float arrives.
      feeToken: NATIVE_TOKEN as Address,
      x402Tokens: [TOKENS.USDT], // bills: lets the agent's key sign USD₮ payments to billers, inside the same daily cap
    });
    const grant = async (key: { address: Address; publicKey: `0x${string}` }) => {
      try {
        const r: any = await grantOnce(key);
        if (r?.status === "granted" || !withReturns || /already registered/i.test(JSON.stringify(r ?? ""))) return r;
        throw new Error(JSON.stringify(r?.legs ?? r ?? "").slice(0, 300));
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        if (!withReturns || /already registered/i.test(msg) || !/permission|spend|token|limit|selector|call|invalid/i.test(msg)) throw e;
        console.warn("[grant] returns permissions refused, switching on without them:", msg.slice(0, 300));
        withReturns = false;
        return grantOnce(key);
      }
    };
    // A key revoked earlier can't be registered again: get the agent a fresh one and grant that instead.
    const reused = (x: unknown) => /already registered/i.test(x instanceof Error ? x.message : JSON.stringify(x ?? ""));
    let session: any = await grant(me.sessionKey).catch((e) => (reused(e) ? null : Promise.reject(e)));
    if (!session || (session.status !== "granted" && reused(session))) {
      const fresh = await api("/api/me/new-key", { method: "POST", token: store.token });
      session = await grant(fresh.sessionKey);
    }
    if (session.status !== "granted") throw new Error("Granting the agent's key failed. Try again.");
    const ids = (session as any).agentIdentities as { agentId?: string }[] | undefined;
    const agentId = ids?.find((x) => x?.agentId)?.agentId ?? null;
    await api("/api/me/session", { method: "POST", token: store.token, body: JSON.stringify({ session: serializeSession(session), agentId }) });
    await render();
  });
}

// ------------------------------------------------------------------ dashboard

/** The owner renames the group (members, the bot and the proof page show the new name). */
function wireRename(me: any) {
  const form = $<HTMLFormElement>("#renameForm");
  const open = (on: boolean) => {
    form.hidden = !on;
    $("#teamName").hidden = on;
    if (on) $<HTMLInputElement>("#newName").focus();
  };
  $("#rename").onclick = () => open(true);
  $("#renameCancel").onclick = () => open(false);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>("#newName").value.trim();
    const out = $("#renameOut");
    if (!name) return void ((out.className = "msg bad"), (out.textContent = "The group name can't be empty."));
    try {
      await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ name }) });
      await render();
    } catch (err: any) {
      out.className = "msg bad";
      out.textContent = err?.message ?? String(err);
    }
  };
  void me;
}

/**
 * Payout currencies sitting in the group wallet are money members sent back. The agent swaps them to USD₮
 * when its key allows (keys granted since returns were added); older keys can't, so the owner swaps them
 * here with the passkey: one tap, Textile's price for the whole balance.
 */
async function showReturns(me: any) {
  const card = document.querySelector<HTMLElement>("#returnsCard");
  if (!card) return;
  const bals = await Promise.all(LOCAL.map(async (l) => ({ ...l, bal: await pub.readContract({ address: l.address, abi: erc20, functionName: "balanceOf", args: [me.business.wallet] }).catch(() => 0n) })));
  const held = bals.filter((b) => b.bal > 0n);
  if (!held.length) return;
  const auto: string[] = me.business.agentSwapsBack ?? [];
  card.hidden = false;
  $("#returnsBody").innerHTML = `<p class=muted>Members sent these back. The float is kept in USD₮, so they're swapped back on Textile.</p>
    <ul class=returnslist>${held
      .map((b) => {
        const n = Number(b.bal) / 10 ** b.decimals;
        return `<li><b>${esc(money(b.code, Math.round(n * 100) / 100))}</b> ${
          auto.includes(b.code)
            ? `<span class=muted>· the agent swaps this back by itself</span>`
            : `<button type=button class=ghost data-swapback="${b.code}">Swap to USD₮</button>`
        }</li>`;
      })
      .join("")}</ul>
    ${held.some((b) => !auto.includes(b.code)) ? `<p class=muted style="font-size:.82rem">Your agent's key is from before returns were added, so swapping back needs your passkey. Under about $1, Textile won't swap it yet; it goes with the next return.</p>` : ""}`;
  document.querySelectorAll<HTMLButtonElement>("[data-swapback]").forEach((btn) => {
    btn.onclick = busy(btn, $("#returnsOut"), async () => {
      const code = btn.dataset.swapback!;
      const q = await api("/api/me/swap-back", { method: "POST", token: store.token, body: JSON.stringify({ currency: code }) });
      const hash = await exec(q.calls.map((c: any) => ({ to: c.to, data: c.data, value: BigInt(c.value) })));
      await api("/api/me/swap-back/done", { method: "POST", token: store.token, body: JSON.stringify({ rfqId: q.rfqId, tx: hash }) }).catch(() => {});
      $("#returnsOut").className = "msg ok";
      $("#returnsOut").textContent = `Swapped ${money(code, q.sell)} for ${money("USDT", Math.round(q.usd * 100) / 100)} USD₮.`;
      setTimeout(render, 2500);
    });
  });
}

/** One line on how a closed advance was settled (members, owner and statements say the same thing). */
function settleText(r: any, amt: (r: any, n: number) => string): string {
  if (r.status === "retired" && r.receipt_amount === 0 && !r.settle) return "returned in full";
  if (r.pays_back) return "paid back to the member";
  const base = `receipt ${amt(r, r.receipt_claimed ?? r.receipt_amount)}`;
  if (r.settle === "forgiven") return `${base} · ${amt(r, r.settle_amount)} forgiven`;
  if (r.settle === "owed") return `${base} · ${amt(r, r.settle_amount)} owed by the member`;
  if (r.settle === "owed_to_member") return `${base} · ${amt(r, r.settle_amount)} ${r.paid_back_by ? "paid back to" : "owed to"} the member`;
  return base;
}

/** Receipt reviews (amount + what happens to the difference), pay-backs and forgiving change. */
function wireSettling() {
  const out = () => $("#needOut");
  const post = async (path: string, body: unknown, btn: HTMLButtonElement) => {
    btn.disabled = true;
    out().className = "msg";
    out().textContent = "Working…";
    try {
      const r = await api(path, { method: "POST", token: store.token, body: JSON.stringify(body) });
      out().className = r.ok === false ? "msg bad" : "msg";
      out().textContent = r.message ?? (r.forgiven ? "Forgiven." : "Done.");
      setTimeout(render, 1800);
    } catch (e: any) {
      out().className = "msg bad";
      out().textContent = e.message;
      btn.disabled = false;
    }
  };
  document.querySelectorAll<HTMLElement>(".imp-ow-rcpt").forEach((box) => {
    const adv = Number(box.dataset.adv);
    const code = box.dataset.cur!;
    const m = (n: number) => money(code, Math.round(n * 100) / 100);
    const input = box.querySelector<HTMLInputElement>(".rcptSpent")!;
    const what = box.querySelector<HTMLElement>(".rcptWhat")!;
    const btn = box.querySelector<HTMLButtonElement>("[data-accept]")!;
    let remainder: "owe" | "forgive" = "owe";
    const show = () => {
      const n = Number(input.value);
      if (!(input.value !== "" && n >= 0)) {
        what.textContent = "Type what they spent.";
        btn.disabled = true;
        return;
      }
      btn.disabled = false;
      if (n < adv - 0.005) {
        const rest = adv - n;
        what.innerHTML = `${esc(m(rest))} left over: <label><input type=radio name="rem${box.dataset.rid}" value=owe ${remainder === "owe" ? "checked" : ""}> they send it back</label> <label><input type=radio name="rem${box.dataset.rid}" value=forgive ${remainder === "forgive" ? "checked" : ""}> forgive it</label>`;
        what.querySelectorAll<HTMLInputElement>("input[type=radio]").forEach((x) => (x.onchange = () => ((remainder = x.value as any), show())));
        btn.textContent = `Accept ${m(n)} · ${remainder === "owe" ? `they owe ${m(rest)}` : `forgive ${m(rest)}`}`;
      } else if (n > adv + 0.005) {
        what.textContent = `More than the advance: the group will owe them ${m(n - adv)}.`;
        btn.textContent = `Accept ${m(n)} · we owe them ${m(n - adv)}`;
      } else {
        what.textContent = "Closes the advance exactly.";
        btn.textContent = `Accept ${m(n)}`;
      }
    };
    input.oninput = show;
    show();
    btn.onclick = () => post(`/api/me/requests/${box.dataset.rid}/receipt`, { yes: true, spent: Number(input.value), remainder }, btn);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-payback]").forEach((b) => (b.onclick = () => post(`/api/me/requests/${b.dataset.payback}/payback`, {}, b)));
  document.querySelectorAll<HTMLButtonElement>("[data-forgive]").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.sure !== "1") {
        b.dataset.sure = "1";
        b.textContent = "Tap again to forgive";
        return;
      }
      void post(`/api/me/staff/${b.dataset.forgive}/forgive`, {}, b);
    };
  });
}

const ICON = (d: string) => `<svg width=22 height=22 viewBox="0 0 24 24" fill=none stroke=currentColor stroke-width=2 stroke-linecap=round stroke-linejoin=round aria-hidden=true>${d}</svg>`;
const TABS = [
  { id: "home", label: "Home", icon: ICON('<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>') },
  { id: "needs", label: "Needs you", icon: ICON('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/>') },
  { id: "members", label: "Members", icon: ICON('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.5 3.6 5.2"/>') },
  { id: "activity", label: "Activity", icon: ICON('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>') },
  { id: "settings", label: "Settings", icon: ICON('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>') },
];
/** The open tab, from ?tab= (so a link or the back button lands on it); kept across redraws. */
const tabNow = () => {
  const t = new URLSearchParams(location.search).get("tab") ?? "home";
  return TABS.some((x) => x.id === t) ? t : "home";
};
function showTab(t: string) {
  document.querySelectorAll<HTMLElement>(".imp-ow-main > section[data-tab]").forEach((s) => (s.hidden = s.dataset.tab !== t));
  document.querySelectorAll<HTMLElement>(".imp-ow-tabs [data-tab-link]").forEach((a) =>
    a.dataset.tabLink === t ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"),
  );
  const label = TABS.find((x) => x.id === t)?.label;
  document.title = `${label && t !== "home" ? `${label} · ` : ""}Owner · Imprest`;
}
function wireTabs() {
  showTab(tabNow());
  document.querySelectorAll<HTMLAnchorElement>("[data-tab-link]").forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      const t = a.dataset.tabLink!;
      if (t !== tabNow()) history.pushState(null, "", t === "home" ? location.pathname : `?tab=${t}`);
      showTab(t);
      window.scrollTo({ top: 0 });
    };
  });
  // A link to the wallet card (e.g. "address and QR code") opens Home first.
  document.querySelectorAll<HTMLAnchorElement>('a[href="#teamWallet"]').forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      history.pushState(null, "", location.pathname);
      showTab("home");
      document.getElementById("teamWallet")?.scrollIntoView({ behavior: "smooth" });
    };
  });
}
window.addEventListener("popstate", () => {
  if (document.querySelector(".imp-ow-tabs")) showTab(tabNow());
});

/** What the dashboard shows that can change from Telegram: requests, receipts, money owed either way. */
function boardState(me: any): string {
  return JSON.stringify([
    me.requests.map((r: any) => [r.id, r.status, r.settle ?? null, r.receipt_amount ?? null]),
    me.staff.map((s: any) => [s.id, s.active, s.owed ?? null, s.owedToThem ?? null]),
  ]);
}

/**
 * New requests and receipts arrive from Telegram while the dashboard is open: check every 15 seconds
 * (and when the tab comes back) and redraw, unless the owner is typing in a field.
 */
let watcher: ReturnType<typeof setInterval> | undefined;
function watchForChanges(me: any) {
  if (watcher) clearInterval(watcher);
  const seen = boardState(me);
  const check = async () => {
    if (document.hidden) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const now = await api("/api/me", { token: store.token }).catch(() => null);
    if (now?.requests && boardState(now) !== seen) {
      clearInterval(watcher);
      render();
    }
  };
  watcher = setInterval(check, 15_000);
  document.onvisibilitychange = () => void (document.hidden || check());
}

async function dashboardView(me: any) {
  const [usdt, cngn] = await Promise.all([TOKENS.USDT, TOKENS.cNGN].map((t) => pub.readContract({ address: t, abi: erc20, functionName: "balanceOf", args: [me.business.wallet] })));
  const celoBal = await pub.getBalance({ address: me.business.wallet });
  const v2 = me.business.version === 2;
  const latestTeam = v2 && cfg.teamFactory ? await pub.readContract({ address: cfg.teamFactory, abi: teamFactoryAbi, functionName: "teamOf", args: [me.business.wallet] }).catch(() => null) : null;
  const floatCap = fromUnits(
    v2
      ? await pub.readContract({ address: me.business.policy, abi: teamAbi, functionName: "teamDailyCap" })
      : await pub.readContract({ address: me.business.policy, abi: policyAbi, functionName: "floatDailyCap" }),
  );
  // Limits and the float are in dollars on v2; each advance is in the member's own currency.
  const cash = v2 ? usd : naira;
  // Each request in its own currency (rows from before a switch to group rules are naira).
  const amt = (r: any, n: number) => money(r.currency ?? "cNGN", n);
  const dollars = (r: any) => (v2 && r.currency && r.currency !== "USDT" && r.usd_cost != null ? ` <span class=muted>≈ ${usd(r.usd_cost)}</span>` : "");
  const cost = (r: any) => (v2 ? (r.currency ? (r.usd_cost ?? 0) : 0) : r.amount);
  const ids = await erc8004AgentCount(CELO, me.business.wallet).catch(() => 0n);
  const agentLink = me.business.agentId
    ? `Agent <b>#${esc(me.business.agentId)}</b> · <a href="${esc(agentPageUrl(42220, me.business.agentId) ?? "#")}" target=_blank>view on 8004scan</a>`
    : ids > 0n
      ? `Registered (${ids} identity) · <a href="https://explorer.altana.network/" target=_blank>Altana explorer</a>`
      : "Not registered yet.";
  const open = me.requests.filter((r: any) => r.status === "paid");
  const month = new Date().toISOString().slice(0, 7);
  const since = Math.floor(Date.now() / 86_400_000) * 86_400;
  const paidToday = me.requests.filter((r: any) => (r.paid_at ?? 0) >= since).reduce((n: number, r: any) => n + cost(r), 0);
  const daysLeft = me.business.keyExpiry ? Math.floor((me.business.keyExpiry - Date.now() / 1000) / 86400) : null;
  const needs = me.requests.filter((r: any) => r.status === "pending_approval" || r.status === "review");
  // Over-spends the owner accepted: the group owes the member, paid back with one tap.
  const owedToThem = me.staff.flatMap((s: any) => (s.owedToThem ?? []).map((o: any) => ({ ...o, name: s.name })));
  watchForChanges(me);
  const pct = floatCap > 0 ? Math.min(100, Math.round((paidToday / floatCap) * 100)) : 0;
  const waiting = needs.length + owedToThem.length;
  const latest = me.requests.slice(0, 3);
  app.innerHTML = `
  <div class=imp-ow-shell>
  <nav class=imp-ow-tabs aria-label="Owner sections">${TABS.map(
    (t) => `<a href="?tab=${t.id}" data-tab-link="${t.id}">${t.icon}<span>${t.label}</span>${t.id === "needs" && waiting ? `<b class=imp-ow-badge aria-label="${waiting} waiting">${waiting}</b>` : ""}</a>`,
  ).join("")}</nav>
  <div class=imp-ow-main>
  <div class="imp-ow-head"><div><p class="imp-eyebrow" style="margin:0">Owner · <button type=button class=linkbtn id=rename aria-label="Rename the group">Rename</button></p><h1 id=teamName>${esc(me.business.name)}</h1>
    <form id=renameForm hidden class=renameform><input id=newName maxlength=80 value="${esc(me.business.name)}" aria-label="Group name"> <button>Save</button> <button type=button class=ghost id=renameCancel>Cancel</button><div id=renameOut class=msg></div></form></div>
    <span class="imp-stamp imp-stamp--${me.business.live ? "on" : "off"}">${me.business.live ? `Agent on${daysLeft != null ? ` · ${Math.max(0, daysLeft)} days left` : ""}` : "Agent off"}</span></div>
  <section data-tab=home>
  ${v2 && latestTeam != null && getAddress(latestTeam) !== getAddress(me.business.policy) ? `<p class="imp-note imp-note--warn">There's a newer group contract: payouts in other currencies need it. Press <b>Revoke the agent now</b> in Settings, then <b>Move to the new group contract</b>. Your wallet and USD₮ stay as they are.</p>` : ""}
  ${usdt === 0n ? `<p class="imp-note imp-note--warn"><b>Add your group's USD₮ float to start paying members.</b> Send USD₮ on the Celo network to the group wallet: <a href="#teamWallet">address and QR code</a>. Members' requests wait until it arrives.</p>` : ""}
  ${daysLeft != null && daysLeft <= 3 ? `<p class="imp-note imp-note--warn">The agent's key ${daysLeft <= 0 ? "has expired" : `expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`}. Revoke it and switch the agent on again to keep payouts running.</p>` : ""}
  <div class="imp-ow-top">
    <div class="imp-floatcard imp-ow-float">
      <small>Float</small>
      <p class="imp-money imp-ow-float__sum">${fromUnits(usdt).toFixed(2)} USD₮</p>
      <small>${v2 ? "Paid out in each member's currency · " : `${naira(fromUnits(cngn))} cNGN ready to pay · `}${(Number(celoBal) / 1e18).toFixed(2)} CELO for fees</small>
      <div class="imp-ow-meter"><div style="width:${pct}%"></div></div>
      <small>${cash(paidToday)} of ${cash(floatCap)} group cap paid out today</small>
    </div>
    <div class="imp-ow-kpis">
      <div><small>Open advances</small><b>${open.length}</b><span>${cash(open.reduce((s: number, r: any) => s + cost(r), 0))} waiting for receipts</span></div>
      <a href="?tab=needs" data-tab-link=needs class=imp-ow-kpilink><small>Needs you</small><b>${waiting}</b><span>${waiting ? "tap to open" : "nothing waiting"}</span></a>
      <div><small>${v2 ? "Members" : "Staff"}</small><b>${me.staff.filter((s: any) => s.active).length}</b><span>${v2 ? "in the group" : "on the petty cash list"}</span></div>
    </div>
  </div>
  ${waiting ? `<a class="card imp-ow-needsum" href="?tab=needs" data-tab-link=needs>
    <span class=imp-ow-needsum__h><b class=imp-ow-badge>${waiting}</b> <b>Needs you</b> <span>Open →</span></span>
    ${needs.slice(0, 3).map((r: any) => `<span class=imp-ow-needsum__i>${r.status === "review" ? `<b>${esc(r.staff_name)}</b> sent a receipt for the ${amt(r, r.amount)} ${esc(r.purpose)} advance` : `<b>${esc(r.staff_name)}</b> asks for ${amt(r, r.amount)} for ${esc(r.purpose)}`}</span>`).join("")}
    ${owedToThem.slice(0, Math.max(0, 3 - needs.length)).map((o: any) => `<span class=imp-ow-needsum__i>The group owes <b>${esc(o.name)}</b> ${esc(money(o.currency, o.amount))}</span>`).join("")}
  </a>` : ""}
  ${v2 ? `<div class=card id=returnsCard hidden><h2>Returned money</h2><div id=returnsBody></div><div id=returnsOut class=msg aria-live=polite></div></div>` : ""}
  <div class=card>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem"><h2 style="margin:0">Latest</h2><a href="?tab=activity" data-tab-link=activity>All activity →</a></div>
    ${latest.map((r: any) => `<p class=imp-ow-latest><span>${esc(r.staff_name)} · ${amt(r, r.amount)} · ${esc(r.purpose)}</span><span class="pill ${esc(r.status)}">${esc(r.status.replace("_", " "))}</span></p>`).join("") || `<p class=muted style="margin:.5rem 0 0">Nothing yet.</p>`}
  </div>
  <div class=card id=teamWallet>
    <h2>${v2 ? "Group wallet" : "Store wallet"}</h2>
    <p class=muted>Your float lives here. Top it up with USD₮ <b>on the Celo network</b>, from an exchange or any Celo wallet. Tokens sent on another network (Ethereum, Tron, BNB…) won't arrive. Only your passkey can move it.</p>
    <div class=fundbox>
      <code class="mono fundaddr" id=fundAddr>${esc(me.business.wallet)}</code>
      <p class=fundbtns><button type=button id=copyAddr>Copy address</button> <button type=button class=ghost id=showQr>Show QR code</button> <a class="btn ghost" href="https://celoscan.io/address/${esc(me.business.wallet)}" target=_blank>View on Celoscan</a></p>
      <div id=qrBox hidden></div>
    </div>
    <span class=muted style="font-size:.85rem">Rules contract: <a class=mono href="https://celoscan.io/address/${esc(me.business.policy)}" target=_blank>${short(me.business.policy)}</a></span>
  </div>
  </section>
  <section data-tab=needs>
  <div class="card imp-ow-needs">
    <h2>Needs you</h2>
    ${
      needs.length
        ? needs
            .map(
              (r: any) =>
                r.status === "review"
                  ? `<div class="imp-ow-need imp-ow-rcpt" data-rid="${r.id}" data-adv="${r.amount}" data-cur="${esc(r.currency ?? (v2 ? "USDT" : "cNGN"))}">
          <div><b>${esc(r.staff_name)} · receipt for the ${amt(r, r.amount)} advance</b> <span class=muted>${esc(r.purpose)}</span><br>
          <span class="muted" style="font-size:.875rem">${r.receipt_amount != null ? `They say they spent <b>${amt(r, r.receipt_amount)}</b>. ` : ""}${esc(r.review_reason ?? "")} ${r.receipt_path ? `<a href="/receipt/${esc(store.token)}/${r.id}" target=_blank>See the photo</a>` : ""}${r.rejections ? ` · rejected ${r.rejections}× before` : ""}</span>
          <div class=rcptform><label>Spent <input type=number step="0.01" min=0 class=rcptSpent value="${r.receipt_amount ?? ""}" aria-label="Amount spent"></label>
            <span class=rcptWhat aria-live=polite></span></div></div>
          <div class="imp-ow-need__btns"><button data-accept="${r.id}">Accept</button>
          <button class=ghost data-no="${r.id}" data-what=receipt>Reject</button></div></div>`
                  : `<div class="imp-ow-need">
          <div><b>${esc(r.staff_name)} · ${amt(r, r.amount)}</b>${dollars(r)} <span class=muted>${esc(r.purpose)}</span><br>
          <span class="muted" style="font-size:.875rem">Above your ${cash(me.business.approvalOver)} approval amount.</span></div>
          <div class="imp-ow-need__btns"><button data-yes="${r.id}" data-what=decision>Approve ${amt(r, r.amount)}</button>
          <button class=ghost data-no="${r.id}" data-what=decision>Decline</button></div></div>`,
            )
            .join("")
        : owedToThem.length ? "" : `<p class=muted style="margin:0">Nothing waiting. Big requests and receipt photos show up here and on your Telegram.</p>`
    }
    ${owedToThem
      .map(
        (o: any) => `<div class="imp-ow-need"><div><b>The group owes ${esc(o.name)} ${esc(money(o.currency, o.amount))}</b> <span class=muted>over-spend on ${esc(o.purpose)}, accepted by you</span></div>
          <div class="imp-ow-need__btns"><button data-payback="${o.requestId}">Pay it back now</button></div></div>`,
      )
      .join("")}
    <div id=needOut class=msg aria-live=polite></div>
  </div>
  </section>
  <section data-tab=settings>
  <div class=card><h2>Proof you accept</h2>
    <p class=muted>What members must send to close an advance. Sending unused money back always works.</p>
    <select id=proofKind style="max-width:28rem">
      <option value=any>Either a receipt photo or a payment's transaction hash</option>
      <option value=photo>Receipt photo only (a hash could be a payment to a friend)</option>
      <option value=hash>Transaction hash only (paid to the vendor from their wallet)</option>
    </select><div id=proofOut class=msg></div></div>
  ${me.business.ai?.available ? `<div class=card><h2>AI helper</h2>
    <p class=muted>Members can write to the Telegram bot in their own words ("I need 20 dollars for hosting", "it came to 5.40"). The AI only works out what they mean; every request still needs their Yes, your limits and your rules, and receipt photos still come to you. Their messages and receipt photos are read by Groq to do this.</p>
    <label class=aiToggle><input type=checkbox id=aiChat ${me.business.ai.on ? "checked" : ""}> Use the AI helper for this group</label><div id=aiOut class=msg></div></div>` : ""}
  <div class=card>
    <h2>Get approvals on Telegram</h2>
    <p class=muted>Open this once on your phone so the agent can ask you before large payments and tell you about every payment.</p>
    <a class=btn href="${esc(me.business.ownerLink)}" target=_blank>Connect my Telegram</a>
    <a class="btn ghost" href="/report/${esc(store.token)}/${month}" target=_blank>This month's ${v2 ? "spending" : "petty cash"} book</a>
    <p class=muted style="font-size:.85rem;margin-top:.8rem">Open this dashboard on another device: <button class=ghost data-copy="${esc(`${location.origin}/owner.html#owner=${store.token}&wallet=${me.business.wallet}`)}">Copy private dashboard link</button> Keep it private: it shows your books (it can't move money; that needs your passkey).</p>
  </div>
  <div class=card>
    <h2>Settings</h2>
    <div class=row>
      <div><label>Ask me before paying more than (${v2 ? "$" : "₦"})</label><input id=setApprove type=number min=0 value="${me.business.approvalOver}"></div>
      <div><label>Most the whole group can draw in a day (${v2 ? "$" : "₦"})</label><input id=setCap type=number min=0 value="${floatCap}"></div>
    </div>
    <p><button id=saveSettings>Save settings</button></p><div id=setOut class=msg></div>
    <p class=muted style="font-size:.82rem">The daily group cap is enforced by your rules contract on Celo (passkey needed to change it). The approval amount is checked by the agent before paying.</p>
  </div>
  <div class=card>
    <h2>Agent identity</h2>
    <p class=muted>Your ${v2 ? "group" : "store"} wallet is listed as an agent on Celo's ERC-8004 registry, so anyone can look it up before dealing with it.</p>
    <p>${agentLink}</p>
    ${!me.business.agentId && ids === 0n ? `<p><button id=reg8004>Register on ERC-8004</button> <span class=muted style="font-size:.85rem">One passkey tap, a few cents in USD₮.</span></p><div id=regOut class=msg></div>` : ""}
  </div>
  ${cfg.bills ? `<div class=card>
    <h2>Bills: airtime and light</h2>
    <p class=muted>Staff can buy airtime and prepaid electricity from the Telegram menu. The float pays the biller directly through AbaPay in USD₮, inside the same limits, approval amount and daily USD₮ cap as cash. The biller's confirmation is the receipt.</p>
    <div id=billsBox class=muted>Checking…</div><div id=billsOut class=msg></div>
  </div>` : ""}
  <div class=card>
    <h2>Move money out</h2>
    <p class=muted>Send from the group wallet to any Celo address, e.g. your own wallet. Needs your passkey.</p>
    <p style="font-size:.95rem">In the wallet: <b>${fromUnits(usdt).toFixed(4)} USD₮</b> · <b>${naira(fromUnits(cngn))} cNGN</b> · <b>${(Number(celoBal) / 1e18).toFixed(4)} CELO</b></p>
    <div class=row>
      <div><label>Token</label><select id=wToken><option value=USDT>USD₮</option><option value=cNGN>cNGN</option><option value=CELO>CELO</option></select></div>
      <div><label>Amount <a href=# id=wMax>Max</a></label><input id=wAmt type=number min=0 step=any placeholder="e.g. 1.5"></div>
      <div><label>To address</label><input id=wTo placeholder="0x…"></div>
    </div>
    <p><button id=wGo>Send</button></p><div id=wOut class=msg></div>
    <p class=muted style="font-size:.82rem">The network fee is paid in CELO when the wallet has some, otherwise in USD₮.</p>
  </div>
  <div class=card>
    <h2>Switch the agent off</h2>
    <p class=muted>Revokes the agent's key on Celo in one transaction. It can't convert or pay anything after this. Your money stays in your wallet.</p>
    <button class=danger id=revoke ${me.business.live ? "" : "disabled"}>Revoke the agent now</button><div id=revOut class=msg></div>
  </div>
  </section>
  <section data-tab=members>
  <div class=card>
    <h2>${v2 ? "Members" : "Staff"}</h2>
    <table><thead><tr><th>Name</th><th>Wallet</th>${v2 ? "<th>Usually paid in</th>" : ""}<th>Per request</th><th>Per day</th><th>Change owed</th><th>Telegram</th><th></th></tr></thead><tbody>
    ${me.staff
      .filter((s: any) => s.active)
      .map(
        (s: any) => `<tr><td>${esc(s.name)}</td><td class=mono>${short(s.wallet)}</td>${v2 ? `<td>${esc(CURRENCIES[s.currency ?? "USDT"]?.name ?? s.currency)}</td>` : ""}<td>${cash(s.per_request)}</td><td>${cash(s.daily)}</td><td>${(s.owed ?? []).length ? `<b style="color:var(--warn)">${(s.owed as any[]).map((o) => (v2 ? money(o.currency, o.amount) : naira(o.amount))).join(" + ")}</b> <button class="ghost sm" data-forgive="${s.id}">Forgive</button>` : "—"}</td>
        <td>${s.linked ? "linked · " : ""}<button class=ghost data-copy="${esc(s.inviteLink)}">Copy Telegram invite</button>
          <button class=ghost data-copy="${esc(location.origin + s.webLink)}">Copy web link</button></td>
        <td><button class=ghost data-edit='${esc(JSON.stringify({ name: s.name, wallet: s.wallet, per: s.per_request, day: s.daily, currency: s.currency }))}'>Edit limits</button>
          <button class=danger data-remove="${s.id}" data-wallet="${esc(s.wallet)}">Remove</button></td></tr>`,
      )
      .join("") || `<tr><td colspan=8 class=muted>${v2 ? "No members yet. Add the first one below." : "No staff yet."}</td></tr>`}
    </tbody></table>
    <h2 style="margin-top:1.2rem" id=formTitle>Add someone</h2>
    <div class=row>
      <div><label>Name</label><input id=sName placeholder="e.g. Ana"></div>
      <div><label>Their Celo wallet</label><input id=sWallet placeholder="0x…"></div>
      ${v2 ? `<div><label>Usually paid in</label><select id=sCur>${Object.entries(CURRENCIES).map(([c, x]) => `<option value=${c}>${x.name} · ${x.country}</option>`).join("")}</select><span class=muted style="font-size:.8rem;display:block;margin-top:.25rem">Their default. They can pick another currency on any request.</span></div>` : ""}
      <div><label>Max per request (${v2 ? "$" : "₦"})</label><input id=sPer type=number value=${v2 ? 25 : 10000}></div>
      <div><label>Max per day (${v2 ? "$" : "₦"})</label><input id=sDay type=number value=${v2 ? 50 : 20000}></div>
    </div>
    <div id=more></div>
    <p class=muted id=moreHint style="font-size:.85rem;margin:.4rem 0 0">Adding several people? Fill in a row for each and sign once.</p>
    <p><button type=button class=ghost id=addRow>+ Add another person</button> <button id=add>Add and set their limits on Celo</button></p><div id=addOut class=msg></div>
  </div>
  </section>
  <section data-tab=activity>
  <div class=card>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap"><h2 style="margin:0">Recent requests</h2>
      <div><a class="btn ghost" href="/statement/${esc(store.token)}" target=_blank>All payouts (PDF)</a> <a class="btn ghost" href="/records/${esc(store.token)}.csv" download>Spreadsheet (CSV)</a></div></div>
    <table><thead><tr><th>When</th><th>Who</th><th>For</th><th>Amount</th><th>Status</th><th>Onchain</th></tr></thead><tbody>
    ${me.requests
      .map(
        (r: any) => `<tr><td>${new Date(r.created_at * 1000).toLocaleString("en-NG", { dateStyle: "short", timeStyle: "short" })}</td><td>${esc(r.staff_name)}</td>
        <td>${esc(r.purpose)} <span class=muted>(${esc(r.category)})</span></td><td>${amt(r, r.amount)}${dollars(r)}${r.receipt_amount != null ? `<br><span class=muted>${settleText(r, amt)}</span>` : ""}</td>
        <td><span class="pill ${esc(r.status)}">${esc(r.status.replace("_", " "))}</span></td>
        <td>${txLink(r.pay_tx, "paid")} ${txLink(r.retire_tx, "retired", true)} <a href="/slip/${esc(store.token)}/${r.id}" target=_blank>receipt</a> ${r.receipt_path ? `<a href="/receipt/${esc(store.token)}/${r.id}" target=_blank>photo</a>` : ""}</td></tr>`,
      )
      .join("") || `<tr><td colspan=6 class=muted>Nothing yet.</td></tr>`}
    </tbody></table>
  </div>
  </section>
  </div></div>`;
  wireTabs();

  wireFunding(me.business.wallet, usdt, Number(celoBal) / 1e18);
  wireRename(me);
  const proofSel = document.querySelector<HTMLSelectElement>("#proofKind");
  if (proofSel) {
    proofSel.value = me.business.proof ?? "any";
    proofSel.onchange = async () => {
      try {
        await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ proof: proofSel.value }) });
        $("#proofOut").className = "msg ok";
        $("#proofOut").textContent = proofSel.value === "photo" ? "Saved. Members must send a photo of the receipt." : proofSel.value === "hash" ? "Saved. Members must send the payment's transaction hash." : "Saved. Members can send either.";
      } catch (e: any) {
        $("#proofOut").className = "msg bad";
        $("#proofOut").textContent = e.message;
      }
    };
  }
  const aiBox = document.querySelector<HTMLInputElement>("#aiChat");
  if (aiBox)
    aiBox.onchange = async () => {
      try {
        await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ aiChat: aiBox.checked }) });
        $("#aiOut").className = "msg ok";
        $("#aiOut").textContent = aiBox.checked ? "On. Members can write in their own words." : "Off. The bot uses its buttons and plain parser only.";
      } catch (e: any) {
        $("#aiOut").className = "msg bad";
        $("#aiOut").textContent = e.message;
      }
    };
  if (v2) void showReturns(me);
  document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) => {
    b.onclick = async () => {
      const label = b.textContent;
      await navigator.clipboard.writeText(b.dataset.copy!);
      b.textContent = "Copied";
      setTimeout(() => (b.textContent = label), 1500);
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach((b) => {
    b.onclick = () => {
      const p = JSON.parse(b.dataset.edit!);
      $<HTMLInputElement>("#sName").value = p.name;
      $<HTMLInputElement>("#sWallet").value = p.wallet;
      $<HTMLInputElement>("#sWallet").readOnly = true;
      $<HTMLInputElement>("#sPer").value = String(p.per);
      $<HTMLInputElement>("#sDay").value = String(p.day);
      if (v2 && p.currency) $<HTMLSelectElement>("#sCur").value = p.currency;
      $("#formTitle").textContent = `Edit ${p.name}'s limits`;
      $("#add").textContent = "Save new limits on Celo";
      $("#addRow").hidden = true;
      $("#moreHint").hidden = true;
      $("#more").replaceChildren();
      $("#formTitle").scrollIntoView({ behavior: "smooth" });
    };
  });
  // Several people at once: one row each, all set on Celo in ONE batch, so the owner signs once.
  const add = $<HTMLButtonElement>("#add");
  const curOptions = v2 ? Object.entries(CURRENCIES).map(([c, x]) => `<option value=${c}>${x.name} · ${x.country}</option>`).join("") : "";
  const relabel = () => {
    const n = 1 + document.querySelectorAll("#more .imp-ow-person").length;
    if (!$<HTMLInputElement>("#sWallet").readOnly) add.textContent = n > 1 ? `Add ${n} people and set their limits (one passkey)` : "Add and set their limits on Celo";
  };
  $<HTMLButtonElement>("#addRow").onclick = () => {
    const row = document.createElement("div");
    row.className = "row imp-ow-person";
    row.innerHTML = `<div><label>Name</label><input class=pName placeholder="e.g. Tolu"></div>
      <div><label>Their Celo wallet</label><input class=pWallet placeholder="0x…"></div>
      ${v2 ? `<div><label>Usually paid in</label><select class=pCur>${curOptions}</select></div>` : ""}
      <div><label>Max per request (${v2 ? "$" : "₦"})</label><input class=pPer type=number value="${$<HTMLInputElement>("#sPer").value}"></div>
      <div><label>Max per day (${v2 ? "$" : "₦"})</label><input class=pDay type=number value="${$<HTMLInputElement>("#sDay").value}"></div>
      <div style="align-self:end"><button type=button class="ghost sm" aria-label="Remove this row">✕</button></div>`;
    if (v2) row.querySelector<HTMLSelectElement>(".pCur")!.value = $<HTMLSelectElement>("#sCur").value;
    row.querySelector<HTMLButtonElement>("button")!.onclick = () => (row.remove(), relabel());
    $("#more").appendChild(row);
    relabel();
    row.querySelector<HTMLInputElement>(".pName")!.focus();
  };
  add.onclick = busy(add, $("#addOut"), async () => {
    const people = [
      { name: $<HTMLInputElement>("#sName").value, wallet: $<HTMLInputElement>("#sWallet").value, per: $<HTMLInputElement>("#sPer").value, day: $<HTMLInputElement>("#sDay").value, cur: v2 ? $<HTMLSelectElement>("#sCur").value : undefined },
      ...[...document.querySelectorAll<HTMLElement>("#more .imp-ow-person")].map((r) => ({
        name: r.querySelector<HTMLInputElement>(".pName")!.value,
        wallet: r.querySelector<HTMLInputElement>(".pWallet")!.value,
        per: r.querySelector<HTMLInputElement>(".pPer")!.value,
        day: r.querySelector<HTMLInputElement>(".pDay")!.value,
        cur: v2 ? r.querySelector<HTMLSelectElement>(".pCur")!.value : undefined,
      })),
    ].filter((p, i) => i === 0 || p.name.trim() || p.wallet.trim()); // ignore extra rows left empty
    // Check every row before anything is saved or signed.
    const seen = new Set<string>();
    const bodies = people.map((p, i) => {
      const who = p.name.trim() || `Row ${i + 1}`;
      if (!p.name.trim()) throw new Error(`${who}: add a name.`);
      let wallet: Address;
      try {
        wallet = getAddress(p.wallet.trim());
      } catch {
        throw new Error(`${who}: that wallet address doesn't look right. It should start with 0x and be 42 characters.`);
      }
      if (seen.has(wallet.toLowerCase())) throw new Error(`${who}: that wallet is already in the list.`);
      seen.add(wallet.toLowerCase());
      const perRequest = Number(p.per), daily = Number(p.day);
      if (!(perRequest > 0) || !(daily > 0)) throw new Error(`${who}: set both limits above 0.`);
      if (perRequest > daily) throw new Error(`${who}: the per-request limit can't be more than the daily limit.`);
      return { name: p.name.trim(), wallet: wallet.toLowerCase(), perRequest, daily, maxOpen: 1, ...(v2 ? { currency: p.cur } : {}) };
    });
    for (const body of bodies) await api("/api/me/staff", { method: "POST", token: store.token, body: JSON.stringify(body) });
    await exec(
      bodies.map((body) => ({
        to: me.business.policy,
        data: v2
          ? encodeFunctionData({ abi: teamAbi, functionName: "setMember", args: [getAddress(body.wallet), units(body.perRequest), units(body.daily), body.maxOpen] })
          : encodeFunctionData({ abi: policyAbi, functionName: "setStaff", args: [getAddress(body.wallet), units(body.perRequest), units(body.daily), body.maxOpen] }),
      })),
    );
    await render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach((b) => {
    b.onclick = busy(b, $("#addOut"), async () => {
      await exec([{ to: me.business.policy, data: v2 ? encodeFunctionData({ abi: teamAbi, functionName: "removeMember", args: [b.dataset.wallet as Address] }) : encodeFunctionData({ abi: policyAbi, functionName: "removeStaff", args: [b.dataset.wallet as Address] }) }]);
      await api(`/api/me/staff/${b.dataset.remove}`, { method: "DELETE", token: store.token });
      await render();
    });
  });
  // Fee in CELO when there's some (so tokens can be sent in full), else in USD₮.
  const feeInCelo = celoBal > 50_000_000_000_000_000n; // > 0.05 CELO
  const maxOf = (token: string): number => {
    if (token === "USDT") return Math.max(0, fromUnits(usdt) - (feeInCelo ? 0 : 0.02));
    if (token === "cNGN") return fromUnits(cngn);
    const celo = Number(celoBal) / 1e18;
    return Math.max(0, celo - (fromUnits(usdt) > 0.02 ? 0 : 0.05));
  };
  $("#wMax").onclick = (e) => {
    e.preventDefault();
    const t = $<HTMLSelectElement>("#wToken").value;
    $<HTMLInputElement>("#wAmt").value = String(Math.floor(maxOf(t) * 1e6) / 1e6);
  };
  const reg = document.querySelector<HTMLButtonElement>("#reg8004");
  if (reg)
    reg.onclick = busy(reg, $("#regOut"), async () => {
      const a = await unlock();
      const r = await client.registerAgentIdentity({
        wallet: a.wallet,
        signer: a.signer,
        identity: {
          name: `Imprest · ${me.business.name}`,
          description: "Group spending agent: pays each member in their own stablecoin from a USD₮ float, inside limits set on chain, and closes every advance against proof of the spend.",
          endpoint: location.origin,
        },
        feeToken: TOKENS.USDT,
      });
      if (r.status === "registered") {
        await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ agentId: r.agentId }) });
        return render();
      }
      if (r.status === "skipped" && r.reason === "already-registered") return render();
      throw new Error(`Registration didn't go through: ${"reason" in r ? r.reason : r.status}. Try again.`);
    });
  const saveSettings = $<HTMLButtonElement>("#saveSettings");
  saveSettings.onclick = busy(saveSettings, $("#setOut"), async () => {
    const approvalOver = Number($<HTMLInputElement>("#setApprove").value);
    const cap = Number($<HTMLInputElement>("#setCap").value);
    await api("/api/me", { method: "PATCH", token: store.token, body: JSON.stringify({ approvalOver }) });
    if (cap !== floatCap) {
      await exec([{ to: me.business.policy, data: v2 ? encodeFunctionData({ abi: teamAbi, functionName: "setTeamDailyCap", args: [units(cap)] }) : encodeFunctionData({ abi: policyAbi, functionName: "setFloatDailyCap", args: [units(cap)] }) }]);
    }
    $("#setOut").className = "msg";
    $("#setOut").textContent = "Saved.";
  });
  const wGo = $<HTMLButtonElement>("#wGo");
  wGo.onclick = busy(wGo, $("#wOut"), async () => {
    const token = $<HTMLSelectElement>("#wToken").value;
    const amount = Number($<HTMLInputElement>("#wAmt").value);
    const to = getAddress($<HTMLInputElement>("#wTo").value.trim());
    if (!(amount > 0)) throw new Error("Enter an amount");
    if (amount > maxOf(token) + 1e-9) throw new Error(`That's more than the wallet can send (max ${maxOf(token)})`);
    if (to.toLowerCase() === me.business.wallet.toLowerCase()) throw new Error("That's the store wallet itself");
    let hash: string;
    if (token === "CELO") {
      hash = await exec([{ to, value: BigInt(Math.round(amount * 1e6)) * 1_000_000_000_000n, data: "0x" }], fromUnits(usdt) > 0.02 ? TOKENS.USDT : (NATIVE_TOKEN as Address));
    } else {
      const addr = token === "USDT" ? TOKENS.USDT : TOKENS.cNGN;
      hash = await exec([{ to: addr, data: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [to, units(amount)] }) }], feeInCelo ? (NATIVE_TOKEN as Address) : TOKENS.USDT);
    }
    $("#wOut").className = "msg";
    $("#wOut").innerHTML = `Sent. ${txLink(hash, "View on Celoscan")} <a href=# onclick="location.reload()">Refresh balances</a>`;
  });
  // Bills need the agent's key to be allowed to sign USD₮ payment authorisations (ERC-1271, checked by the token).
  void (async () => {
    const box = $("#billsBox");
    if (!box) return;
    if (!me.business.live) return (box.textContent = "Switch the agent on first.");
    const stored = await api("/api/me/session-json", { token: store.token }).catch(() => null);
    if (!stored) return (box.textContent = "Switch the agent on first.");
    const session = deserializeSession(stored, agentSigner(me.sessionKey));
    const checkers = await approvedSignatureCheckers(pub as any, me.business.wallet, keyHashForSessionOrKey(session)).catch(() => [] as readonly Address[]);
    if (checkers.some((c) => c.toLowerCase() === TOKENS.USDT.toLowerCase())) return (box.innerHTML = "<b>✓ On.</b> Staff see 📱 Buy airtime and 💡 Pay for light in /menu.");
    box.innerHTML = `<button id=billsOn>Enable bills</button> <span style="font-size:.85rem">One passkey confirmation.</span>`;
    const btn = $<HTMLButtonElement>("#billsOn");
    btn.onclick = busy(btn, $("#billsOut"), async () => {
      const a = await unlock();
      const r = await client.approveSignatureChecker({ wallet: a.wallet, signer: a.signer, session, checker: TOKENS.USDT, feeToken: TOKENS.USDT });
      if (r.status !== "CONFIRMED") throw new Error("That didn't go through. Try again.");
      box.innerHTML = "<b>✓ On.</b> Staff see 📱 Buy airtime and 💡 Pay for light in /menu.";
    });
  })();
  wireSettling();
  document.querySelectorAll<HTMLButtonElement>("[data-yes],[data-no]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.yes ?? btn.dataset.no;
      const out = $("#needOut");
      btn.disabled = true;
      out.className = "msg";
      out.textContent = "Working…";
      try {
        const r = await api(`/api/me/requests/${id}/${btn.dataset.what}`, { method: "POST", token: store.token, body: JSON.stringify({ yes: btn.dataset.yes != null }) });
        out.className = r.ok ? "msg" : "msg bad";
        out.textContent = r.message;
        setTimeout(render, 1800);
      } catch (e: any) {
        out.className = "msg bad";
        out.textContent = e.message;
        btn.disabled = false;
      }
    };
  });
  const rev = $<HTMLButtonElement>("#revoke");
  rev.onclick = busy(rev, $("#revOut"), async () => {
    const a = await unlock();
    const stored = await api("/api/me/session-json", { token: store.token });
    const session = deserializeSession(stored, agentSigner(me.sessionKey));
    const res = await client.revokeSession({ wallet: a.wallet, signer: a.signer, session });
    await api("/api/me/revoked", { method: "POST", token: store.token, body: JSON.stringify({ hash: res.transactionHash ?? null }) });
    await render();
  });
}

// "/owner.html#owner=<token>&wallet=<address>" opens this dashboard on another device or domain.
{
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("owner")) {
    store.token = h.get("owner")!;
    if (h.get("wallet")) store.wallet = h.get("wallet")!;
    history.replaceState(null, "", location.pathname);
  }
}

async function render() {
  cfg ??= await api("/config.json");
  if (!store.token) return setupView();
  const me = await api("/api/me", { token: store.token });
  if (!me.business.live) return fundAndActivateView(me);
  return dashboardView(me);
}

render().catch((e) => (app.innerHTML = `<p class="msg bad">${esc(e.message)}</p>`));
