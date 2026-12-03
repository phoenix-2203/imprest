import { decodeEventLog, parseAbi, type Address, type Hex } from "viem";
import type { DatabaseSync } from "node:sqlite";
import { publicClient, TOKENS, fromUnits } from "./chain.js";
import { now, type Business, type Staff } from "./db.js";

const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

export type Transfer = { from: Address; to: Address; amount: number; logIndex: number };

/** cNGN transfers inside one transaction, with the block time. */
/** Transfers of one token in a transaction (cNGN by default), amounts in whole units. */
export async function cngnTransfersIn(hash: Hex, token: Address = TOKENS.cNGN, decimals = 6): Promise<{ transfers: Transfer[]; time: number; ok: boolean }> {
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  const transfers: Transfer[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== token.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: transferAbi, data: log.data, topics: log.topics });
      transfers.push({ from: ev.args.from, to: ev.args.to, amount: Number(ev.args.value) / 10 ** decimals, logIndex: log.logIndex });
    } catch {}
  }
  return { transfers, time: Number(block.timestamp), ok: receipt.status === "success" };
}

/**
 * Change returned: cNGN sent from a staff wallet back to the store wallet. Scans new blocks since
 * the last scan and records each return once.
 */
export async function scanChangeReturns(db: DatabaseSync, b: Business): Promise<{ staff: Staff; amount: number; hash: string }[]> {
  db.exec(`CREATE TABLE IF NOT EXISTS change_returns (hash TEXT, log_index INTEGER, business_id INTEGER, staff_id INTEGER, amount REAL, created_at INTEGER, PRIMARY KEY (hash, log_index));
           CREATE TABLE IF NOT EXISTS scan_state (business_id INTEGER PRIMARY KEY, last_block INTEGER)`);
  const staff = db.prepare("SELECT * FROM staff WHERE business_id = ?").all(b.id) as Staff[];
  if (!staff.length) return [];
  const latest = await publicClient.getBlockNumber();
  const state = db.prepare("SELECT last_block FROM scan_state WHERE business_id = ?").get(b.id) as { last_block: number } | undefined;
  const from = state ? BigInt(state.last_block) + 1n : latest - 5000n;
  if (from > latest) return [];
  const to = from + 9000n < latest ? from + 9000n : latest;
  const logs = await publicClient.getLogs({
    address: TOKENS.cNGN,
    event: transferAbi[0],
    args: { from: staff.map((s) => s.wallet as Address), to: b.wallet as Address },
    fromBlock: from,
    toBlock: to,
  });
  const found: { staff: Staff; amount: number; hash: string }[] = [];
  for (const log of logs) {
    const s = staff.find((x) => x.wallet.toLowerCase() === String(log.args.from).toLowerCase());
    if (!s) continue;
    const amount = fromUnits(log.args.value!);
    const r = db
      .prepare("INSERT OR IGNORE INTO change_returns (hash, log_index, business_id, staff_id, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(log.transactionHash, log.logIndex, b.id, s.id, amount, now());
    if (r.changes) found.push({ staff: s, amount, hash: log.transactionHash });
  }
  db.prepare("INSERT INTO scan_state (business_id, last_block) VALUES (?, ?) ON CONFLICT (business_id) DO UPDATE SET last_block = excluded.last_block").run(b.id, Number(to));
  return found;
}

/** Change a staff member still owes: receipt change minus what they've sent back. */
export function changeOwed(db: DatabaseSync, staffId: number): number {
  db.exec("CREATE TABLE IF NOT EXISTS change_returns (hash TEXT, log_index INTEGER, business_id INTEGER, staff_id INTEGER, amount REAL, created_at INTEGER, PRIMARY KEY (hash, log_index))");
  const due = (db.prepare("SELECT COALESCE(SUM(amount - receipt_amount),0) AS d FROM requests WHERE staff_id = ? AND status = 'retired'").get(staffId) as { d: number }).d;
  const back = (db.prepare("SELECT COALESCE(SUM(amount),0) AS r FROM change_returns WHERE staff_id = ?").get(staffId) as { r: number }).r;
  return Math.max(0, Math.round((due - back) * 100) / 100);
}

/** Records a change return straight from its transaction hash (the staff page calls this right after sending). */
export async function recordReturnTx(db: DatabaseSync, b: Business, s: Staff, hash: Hex): Promise<number> {
  db.exec("CREATE TABLE IF NOT EXISTS change_returns (hash TEXT, log_index INTEGER, business_id INTEGER, staff_id INTEGER, amount REAL, created_at INTEGER, PRIMARY KEY (hash, log_index))");
  const { transfers, ok } = await cngnTransfersIn(hash);
  if (!ok) return 0;
  let total = 0;
  for (const t of transfers) {
    if (t.from.toLowerCase() !== s.wallet.toLowerCase() || t.to.toLowerCase() !== b.wallet.toLowerCase()) continue;
    const r = db
      .prepare("INSERT OR IGNORE INTO change_returns (hash, log_index, business_id, staff_id, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(hash, t.logIndex, b.id, s.id, t.amount, now());
    if (r.changes) total += t.amount;
  }
  return total;
}
