// Records the real Imprest web app (this repo's build) with the real on-chain data of Ph0enix Stores.
// The API and RPC answers are replays of what Celo mainnet and the live server returned on 3 Dec 2026.
// Usage: node film-record.cjs <clip>   clips: ask | prove | owner | fiddle | proof | stills
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const D = "/root/film/data";
const OUT = "/root/film/rec";
const BASE = "http://localhost:4173";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (s) => Buffer.from(s).toString("hex");

const proof = JSON.parse(fs.readFileSync(`${D}/proof.json`, "utf8"));
const tags = JSON.parse(fs.readFileSync(`${D}/tags.json`, "utf8"));
const fiddle = JSON.parse(fs.readFileSync(`${D}/fiddle.json`, "utf8"));

const WALLET = "0x2aD342e0E8BcEAA2e4E31A29250b0b5800de52a0";
const TEAM = "0x50a8e937b4864d60820d50c226f08528e05d2540";
const JAMES = "0x82B812C09dede4aE2D440b56cd4c4727C5C5c92A";
const PAY = "0x67a865ab32e7bbb0c3f6e4c844798aaf37135511e58fc73b41752cb7b299bf38";
const RETIRE = "0xfcf8be05dbce35d9f701905d88a5fbdb66d763fa45ac0dcb25694fa92e24e535";
const VENDOR = "0xb9c9ea390cfc8573e0ed72ced9c768fcbc99db723695eb9d42d83399373b3e21";
const WBRL = { address: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0", decimals: 18 };
const OLD = { id: 1, amount: 1500, currency: null, usd_cost: null, purpose: "feeding", category: "other", status: "retired", receipt_amount: 1500, pay_tx: "0x16e0279093a193087542d2afc3bb08fa46f5c394de233b02210d5b7c1937e973", retire_tx: "0x63edfac18ceed3deb51cfb93a538129f1bc098e7c624f61915042eee6b38e1f3", created_at: 1796261370, bill: 0 };
const NOW = 1796289480; // when James asked (3 Dec 2026, real)

// ---------------------------------------------------------------- member page states
const member = (stage) => {
  const base = { name: "James", business: "Ph0enix Stores", perRequest: 25, daily: 50, changeOwed: 0, storeWallet: WALLET, staffWallet: JAMES, version: 2, currency: "wBRL", token: WBRL };
  const paid = { id: 2, amount: 5.7, currency: "wBRL", usd_cost: 1.015283, purpose: "domain", category: "utilities", paid_at: NOW + 21, pay_tx: PAY, created_at: NOW, bill: 0 };
  if (stage === 0) return { ...base, leftToday: 50, open: [], history: [OLD] };
  if (stage === 1) return { ...base, leftToday: 48.98, open: [paid], history: [{ ...paid, status: "paid", receipt_amount: null, retire_tx: null }, OLD] };
  return { ...base, leftToday: 48.98, open: [], history: [{ ...paid, status: "retired", receipt_amount: 5.7, retire_tx: RETIRE }, OLD] };
};

// ---------------------------------------------------------------- owner dashboard
const owner = {
  business: { id: 1, name: "Ph0enix Stores", wallet: WALLET, policy: TEAM, approvalOver: 50, version: 2, live: true, keyExpiry: NOW + 89 * 86400 + 3600, agentId: "10224", ownerLink: "https://t.me/ImprestBot" },
  staff: [
    { id: 1, name: "James", wallet: JAMES, per_request: 25, daily: 50, max_open: 1, active: 1, currency: "wBRL", linked: 1, changeOwed: 0, inviteLink: "https://t.me/ImprestBot", webLink: "/staff.html" },
    { id: 2, name: "Ana", wallet: "0x7a11e5d0000000000000000000000000000a0a01", per_request: 60, daily: 120, max_open: 1, active: 1, currency: "wBRL", linked: 0, changeOwed: 0, inviteLink: "https://t.me/ImprestBot", webLink: "/staff.html" },
  ],
  requests: [
    { id: 3, staff_name: "Ana", amount: 300, currency: "wBRL", usd_cost: 53.43, purpose: "venue deposit", category: "repairs", status: "pending_approval", created_at: NOW + 1200, receipt_amount: null, pay_tx: null, retire_tx: null },
    { id: 2, staff_name: "James", amount: 5.7, currency: "wBRL", usd_cost: 1.015283, purpose: "domain", category: "utilities", status: "retired", created_at: NOW, paid_at: NOW + 21, receipt_amount: 5.7, pay_tx: PAY, retire_tx: RETIRE },
    { ...OLD, staff_name: "James" },
  ],
};

// ---------------------------------------------------------------- JSON-RPC replay (balances as read on 3 Dec 2026)
const word = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
function rpc(m) {
  const r = (result) => ({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "eth_chainId") return r("0xa4ec");
  if (m.method === "eth_blockNumber") return r("0x507c0b0");
  if (m.method === "eth_getBalance") return r("0x" + (7362046388392607255n).toString(16));
  if (m.method === "eth_getTransactionByHash") {
    const h = m.params[0].toLowerCase();
    const has = Object.entries(tags).find(([k]) => k.toLowerCase() === h);
    return r({ hash: h, input: "0x" + hex("imprest") + (has && has[1] ? hex("celo_9bf0687adf2f") : "") });
  }
  if (m.method === "eth_call") {
    const { to, data } = m.params[0];
    const sel = data.slice(0, 10);
    const t = to.toLowerCase();
    if (sel === "0x70a08231") {
      if (t === "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e") return r(word(578974)); // USD₮ 0.578974
      if (t === "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432") return r(word(1)); // ERC-8004: 1 identity
      return r(word(0));
    }
    if (sel === "0x76d7b1d5") return r(word(200_000_000)); // teamDailyCap $200
    if (sel === "0xb3f72662") return r("0x" + TEAM.slice(2).toLowerCase().padStart(64, "0")); // teamOf
    return r(word(0));
  }
  return r(null);
}

async function wire(page, opts = {}) {
  let stage = 0;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postData();
    if (req.method() === "POST" && body && body.includes('"jsonrpc"')) {
      const m = JSON.parse(body);
      const res = Array.isArray(m) ? m.map(rpc) : rpc(m);
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(res) });
    }
    if (url.origin !== BASE) return route.abort();
    const p = url.pathname;
    const json = (o, delay = 0) => wait(delay).then(() => route.fulfill({ contentType: "application/json", body: JSON.stringify(o) }));
    if (p === "/config.json") return json({ factory: "0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC", teamFactory: "0xa369d07abcbe52f7f4a0749f16ce6c68d16c43ea", bot: "ImprestBot", bills: false });
    if (p === "/api/proof") return json(proof);
    if (p === "/api/me") return json(owner);
    if (p.startsWith("/api/demo/fiddle/")) return json({ demo: true, store: "Demo team", steps: fiddle[p.split("/").pop()] }, 700);
    if (p === "/api/staff/james/rate") return json({ currency: "wBRL", perUsd: 5.7 / 1.015283 }, 400);
    if (p === "/api/staff/james/ask") {
      stage = 1;
      return json({ ok: true, status: "paid", tx: PAY, message: "Sent R$5.70 wBRL for domain. When you've paid for it, send me that payment's transaction hash (or a photo of the receipt)." }, 2400);
    }
    if (p === "/api/staff/james/retire-tx") {
      stage = 2;
      return json({ ok: true, status: "retired", tx: RETIRE, message: "Retired. Thank you." }, 2000);
    }
    if (p === "/api/staff/james") return json(member(opts.stage ?? stage));
    return route.continue();
  });
}

// A visible pointer (desktop) or tap dot (phone), drawn in the page so the recording shows it.
const POINTER = `
  (() => {
    const d = document.createElement('div'); d.id = '__ptr';
    d.style.cssText = 'position:fixed;z-index:2147483647;left:0;top:0;pointer-events:none;transition:transform .05s linear';
    d.innerHTML = window.__TOUCH ? '<div style="width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(11,31,23,.18);border:2px solid rgba(11,31,23,.35)"></div>'
      : '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2l16 13-7 1 4 9-3 1-4-9-6 5z" fill="#0b1f17" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    let hide; const show = (x, y) => { d.style.transform = 'translate(' + x + 'px,' + y + 'px)'; d.style.opacity = 1; if (window.__TOUCH) { clearTimeout(hide); hide = setTimeout(() => (d.style.opacity = 0), 450); } };
    addEventListener('mousemove', (e) => show(e.clientX, e.clientY), true);
    addEventListener('mousedown', (e) => { const r = document.createElement('div'); r.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;left:' + (e.clientX - 20) + 'px;top:' + (e.clientY - 20) + 'px;width:40px;height:40px;border-radius:50%;border:2px solid #0a6b57;animation:__rp .5s ease-out forwards'; document.body.appendChild(r); setTimeout(() => r.remove(), 600); }, true);
    const st = document.createElement('style'); st.textContent = '@keyframes __rp{from{transform:scale(.4);opacity:1}to{transform:scale(1.6);opacity:0}}'; document.head.appendChild(st);
    if (window.__TOUCH) d.style.opacity = 0;
    document.documentElement.appendChild(d);
  })();`;

async function glide(page, sel, steps = 18) {
  const b = await page.locator(sel).first().boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps });
  return b;
}
async function click(page, sel) {
  await glide(page, sel);
  await wait(250);
  await page.locator(sel).first().click();
}
async function smoothScroll(page, y, ms = 1600) {
  await page.evaluate(
    ([y, ms]) =>
      new Promise((res) => {
        const y0 = scrollY, t0 = performance.now();
        const f = (t) => {
          const k = Math.min(1, (t - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
          scrollTo(0, y0 + (y - y0) * e);
          k < 1 ? requestAnimationFrame(f) : res();
        };
        requestAnimationFrame(f);
      }),
    [y, ms],
  );
}

async function session(name, { width, height, touch = false, dsf = 1 }, run) {
  // Chrome's own screencast at device resolution (Playwright's recordVideo shrinks pages over 800px).
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf, colorScheme: "light" });
  await ctx.addInitScript(`window.__TOUCH=${touch};document.addEventListener('DOMContentLoaded',()=>{${POINTER}});`);
  const page = await ctx.newPage();
  const dir = `${OUT}/frames-${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const cdp = await ctx.newCDPSession(page);
  const frames = [];
  let t0 = null;
  cdp.on("Page.screencastFrame", async (f) => {
    const t = f.metadata.timestamp;
    if (t0 === null) t0 = t;
    const file = `${dir}/${String(frames.length).padStart(5, "0")}.jpg`;
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    frames.push({ file, t: t - t0 });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  const log = [];
  await wire(page, run.opts);
  await page.goto("about:blank");
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: width * dsf, maxHeight: height * dsf, everyNthFrame: 1 });
  const wall0 = Date.now();
  const mark = (e) => log.push({ e, t: (Date.now() - wall0) / 1000 });
  await run(page, mark);
  // keep the last state on screen briefly so the final frame is captured
  await page.evaluate(() => window.scrollBy(0, 0));
  await wait(400);
  await cdp.send("Page.stopScreencast");
  await ctx.close();
  await browser.close();
  // constant 30 fps: each captured frame lasts until the next one
  const end = Math.max(frames.at(-1).t + 0.5, log.at(-1).t);
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.t ?? end) - f.t).toFixed(4)}`).join("\n") + `\nfile '${frames.at(-1).file}'\n`;
  fs.writeFileSync(`${dir}/list.txt`, "ffconcat version 1.0\n" + list);
  require("child_process").execSync(
    `ffmpeg -y -loglevel error -f concat -safe 0 -i ${dir}/list.txt -vf "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p" -c:v libvpx -b:v 8M -g 1 -an ${OUT}/${name}.webm`,
  );
  // events are wall-clock from the start of the run; the screencast started at the same moment (±1 frame)
  fs.writeFileSync(`${OUT}/${name}.events.json`, JSON.stringify(log, null, 1));
  console.log(name, frames.length, "frames,", end.toFixed(1), "s |", log.map((l) => `${l.e}@${l.t.toFixed(1)}`).join(" "));
}

const clips = {
  // Member asks R$5.70 for a domain: rate shows, dollar check, Ask, PAID.
  async ask() {
    const run = async (page, mark) => {
      await page.goto(`${BASE}/staff.html#james`);
      await page.waitForSelector("#text");
      mark("loaded");
      await wait(1800);
      await page.locator("#text").click();
      mark("type");
      await page.keyboard.type("5.70 domain", { delay: 140 });
      mark("typed");
      await wait(2200);
      await page.locator("#ask").click();
      mark("ask");
      await page.waitForSelector(".imp-st-result .imp-st-result__msg", { timeout: 15000 });
      await wait(300);
      mark("paid");
      await wait(500);
      const ry = await page.evaluate(() => { const r = document.querySelector(".imp-st-result").getBoundingClientRect(); return r.bottom + scrollY - innerHeight + 24; });
      await smoothScroll(page, ry, 900);
      mark("shown");
      await wait(4000);
      await smoothScroll(page, 0, 600);
      await page.waitForSelector("#hashForm", { timeout: 15000 });
      mark("open");
      await wait(2500);
      mark("end");
    };
    await session("ask", { width: 390, height: 844, touch: true, dsf: 2 }, run);
  },
  // The open advance: paste the vendor payment hash, RETIRED, history with the receipt link.
  async prove() {
    const run = async (page, mark) => {
      await page.goto(`${BASE}/staff.html#james`);
      await page.waitForSelector("#hashForm");
      mark("loaded");
      await wait(1600);
      await page.locator("#payHash").click();
      await page.keyboard.insertText(VENDOR);
      mark("pasted");
      await wait(1600);
      await page.locator("#hashGo").click();
      mark("check");
      await page.waitForSelector("#hashOut .imp-st-result", { timeout: 15000 });
      mark("retired");
      await wait(4500);
      await page.waitForSelector(".imp-st-hist", { timeout: 15000 });
      const y = await page.evaluate(() => document.querySelector(".imp-st-hist").getBoundingClientRect().top + scrollY - 260);
      await smoothScroll(page, y, 1400);
      mark("history");
      await wait(3000);
      mark("end");
    };
    run.opts = {};
    // starts with the paid advance open (stage 1)
    await session("prove", { width: 390, height: 844, touch: true, dsf: 2 }, async (page, mark) => {
      let first = true;
      await page.route("**/api/staff/james", (route) => {
        const st = first ? 1 : 2;
        first = false;
        route.fulfill({ contentType: "application/json", body: JSON.stringify(member(st)) });
      });
      await run(page, mark);
    });
  },
  // Owner dashboard: float, today's spend, Needs you, members, recent requests and the downloads.
  async owner() {
    await session("owner", { width: 1440, height: 900 }, async (page, mark) => {
      await page.goto(`${BASE}/owner.html#owner=film&wallet=${WALLET}`);
      await page.waitForSelector(".imp-ow-float", { timeout: 20000 });
      await page.mouse.move(900, 300);
      mark("loaded");
      await wait(2600);
      await glide(page, ".imp-ow-need__btns button");
      mark("approve-hover");
      await wait(2400);
      const ys = await page.evaluate(() => {
        const at = (s) => { const e = [...document.querySelectorAll("h2")].find((h) => h.textContent.includes(s)); return e ? e.getBoundingClientRect().top + scrollY - 90 : 0; };
        return { members: at("Members"), recent: at("Recent requests") };
      });
      await smoothScroll(page, ys.members, 1800);
      mark("members");
      await wait(2600);
      await smoothScroll(page, ys.recent, 1600);
      mark("recent");
      await wait(600);
      await glide(page, 'a[href^="/statement/"]', 24);
      mark("pdf-hover");
      await wait(2600);
      mark("end");
    });
  },
  // Landing page: try to fiddle it (real rules, demo team, nothing sent).
  async fiddle() {
    await session("fiddle", { width: 1440, height: 900 }, async (page, mark) => {
      await page.goto(`${BASE}/`);
      await page.waitForLoadState("networkidle");
      const y = await page.evaluate(() => document.querySelector("#fiddle").getBoundingClientRect().top + scrollY - 40);
      await page.evaluate((y) => scrollTo(0, y), y);
      await page.mouse.move(700, 450);
      mark("loaded");
      await wait(1200);
      for (const c of ["over", "dup", "stranger"]) {
        await click(page, `[data-case="${c}"]`);
        mark(c);
        await page.waitForSelector("#fiddleOut .imp-fiddle__verdict", { timeout: 10000 });
        await wait(c === "dup" ? 3600 : 2600);
      }
      mark("end");
    });
  },
  // Proof page: the ledger, team tests labelled, each tag checked by the browser.
  async proof() {
    await session("proof", { width: 1440, height: 900 }, async (page, mark) => {
      await page.goto(`${BASE}/proof.html`);
      await page.waitForSelector("[data-tag] .imp-tag", { timeout: 20000 });
      await page.mouse.move(1000, 200);
      mark("loaded");
      await wait(1500);
      const y = await page.evaluate(() => document.querySelector("#rows").getBoundingClientRect().top + scrollY - 200);
      await smoothScroll(page, y, 2000);
      mark("ledger");
      await wait(4000);
      mark("end");
    });
  },
  // Stills: the printable receipt and the PDF statement (server-rendered pages, real records).
  async stills() {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 });
    await wire(page);
    for (const n of ["slip", "statement"]) {
      await page.setViewportSize(n === "slip" ? { width: 700, height: 980 } : { width: 1080, height: 760 });
      await page.goto(`${BASE}/film-${n}.html`);
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: `${OUT}/${n}.png`, fullPage: n === "slip" });
    }
    await browser.close();
    console.log("stills ok");
  },
};

(async () => {
  for (const name of process.argv.slice(2)) await clips[name]();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
