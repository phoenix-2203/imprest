import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Address } from "viem";
import { config } from "./config.js";
import { openDb } from "./db.js";
import { liveDeps, liveSweepDeps } from "./live.js";
import { makeBot } from "./bot.js";
import { makeApi } from "./api.js";
import { rotateSessionKey, sessionPublicKey } from "./altana.js";
import { factoryAbi, publicClient, teamFactoryAbi } from "./chain.js";

const db = openDb(config.dataDir);
const engine = liveDeps(db);
const bot = makeBot(engine);
const me = await bot.api.getMe();

const app = makeApi({
  engine,
  botUsername: me.username ?? "",
  dataDir: config.dataDir,
  sessionKey: (wallet) => sessionPublicKey(wallet),
  rotateKey: (wallet) => rotateSessionKey(wallet),
  hooks: bot.hooks,
  ...(({ balanceOf, quoteSell, reportSwap }) => ({ balanceOf, quoteSell, reportSwap }))(liveSweepDeps(db)),
  teamOf: (wallet: Address) => publicClient.readContract({ address: config.teamFactory, abi: teamFactoryAbi, functionName: "teamOf", args: [wallet] }),
  policyOf: (wallet: Address) => publicClient.readContract({ address: config.factory(), abi: factoryAbi, functionName: "policyOf", args: [wallet] }),
});
app.get("/config.json", (c) => c.json({ factory: config.factory(), teamFactory: config.teamFactory, bot: me.username, bills: config.bills }));
app.use("/*", serveStatic({ root: "../web/dist" }));

// Only reachable through the reverse proxy (Caddy), never directly from outside.
serve({ fetch: app.fetch, port: config.port, hostname: process.env.HOST ?? "127.0.0.1" }, () =>
  console.log(`Imprest on 127.0.0.1:${config.port} · bot @${me.username}`),
);
// NO_BOT=1 serves the web and API only (e.g. a local dashboard while the VPS runs the bot).
{
  const { backfillSwapBacks } = await import("./onchain.js");
  const n = backfillSwapBacks(db);
  if (n) console.log(`[sweep] ${n} earlier swap-back${n === 1 ? "" : "s"} added to the public log`);
}
{
  const { x402Address } = await import("./x402.js");
  const a = x402Address();
  console.log(process.env.X402_CONFIRM === "off" ? "[x402] checks off (X402_CONFIRM=off)" : a ? `[x402] checks paid from ${a} (keep a little USD₮ there)` : "[x402] checks paid by the buy CLI");
}
if (process.env.NO_BOT !== "1") bot.start({ drop_pending_updates: true, onStart: () => console.log("bot polling") });
else console.log("bot not started (NO_BOT=1)");

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => bot.stop().finally(() => process.exit(0)));
