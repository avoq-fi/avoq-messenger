/**
 * Short number holds: the portal's half of the anti front-running rule.
 *
 * Every mint path needs an allocator signature binding wallet, number and kind. The portal signs a number only
 * while it holds it for that wallet:
 *   - a hold lasts HOLD_SECONDS (2 minutes) and the signature's deadline equals the hold's end, so a pending
 *     transaction cannot be copied by a bot for the same number (the bot gets no signature while the hold runs);
 *   - a wallet has at most ONE active hold at any time;
 *   - a hold that ends unused puts only THAT number on a COOLDOWN_SECONDS (10 minutes) cooldown for THAT wallet;
 *     the wallet may ask for any other number at once;
 *   - a number held by another wallet is refused until that hold ends or is used.
 */
import { db, now, numberOwner } from "./db.js";

export const HOLD_SECONDS = 120;
export const COOLDOWN_SECONDS = 600;

db.exec(`
CREATE TABLE IF NOT EXISTS number_holds (
  number TEXT PRIMARY KEY,          -- 11 digits
  wallet TEXT NOT NULL,             -- lowercase address
  user_id TEXT NOT NULL,
  kind INTEGER NOT NULL,            -- contract kind code (1 ordinary, 2 premium, 3 paid, 4 chosen, 5 paid chosen, 6 chosen with premium looks)
  expires_at INTEGER NOT NULL,      -- equals the signature deadline
  used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS number_holds_wallet ON number_holds(wallet);
CREATE TABLE IF NOT EXISTS hold_cooldowns (
  wallet TEXT NOT NULL,
  number TEXT NOT NULL,
  until INTEGER NOT NULL,
  PRIMARY KEY (wallet, number)
);
`);

export class HoldError extends Error {}

type HoldRow = { number: string; wallet: string; user_id: string; kind: number; expires_at: number; used: number };

/** Ends holds whose time is up. A hold that was not used (number not owned by its wallet) leaves a cooldown. */
export function sweepHolds(t = now()): void {
  const ended = db.prepare("SELECT * FROM number_holds WHERE expires_at < ?").all(t) as HoldRow[];
  const cool = db.prepare(
    "INSERT INTO hold_cooldowns (wallet, number, until) VALUES (?, ?, ?) ON CONFLICT(wallet, number) DO UPDATE SET until = excluded.until",
  );
  const del = db.prepare("DELETE FROM number_holds WHERE number = ?");
  for (const h of ended) {
    const minted = numberOwner(h.number) === h.wallet;
    if (!h.used && !minted) cool.run(h.wallet, h.number, h.expires_at + COOLDOWN_SECONDS);
    del.run(h.number);
  }
  db.prepare("DELETE FROM hold_cooldowns WHERE until < ?").run(t);
}

/**
 * Takes a hold on `number` for `wallet` and returns its end, which the caller uses as the signature deadline.
 * Asking again for the same number and kind while the hold runs returns the same deadline (idempotent).
 */
export function takeHold(wallet: string, userId: string, number: string, kind: number, t = now()): bigint {
  wallet = wallet.toLowerCase();
  sweepHolds(t);
  const mine = db.prepare("SELECT * FROM number_holds WHERE wallet = ? AND expires_at >= ? AND used = 0").get(wallet, t) as
    | HoldRow
    | undefined;
  if (mine) {
    if (mine.number === number && mine.kind === kind) return BigInt(mine.expires_at);
    throw new HoldError(
      `This wallet is already claiming +${fmt(mine.number)} for ${mine.expires_at - t} more seconds. Finish that, or wait until it ends.`,
    );
  }
  const cd = db.prepare("SELECT until FROM hold_cooldowns WHERE wallet = ? AND number = ? AND until >= ?").get(wallet, number, t) as
    | { until: number }
    | undefined;
  if (cd) {
    throw new HoldError(
      `You let +${fmt(number)} expire a moment ago. You can try it again in ${Math.ceil((cd.until - t) / 60)} min, or pick another number now.`,
    );
  }
  const other = db.prepare("SELECT expires_at FROM number_holds WHERE number = ? AND expires_at >= ? AND used = 0").get(number, t) as
    | { expires_at: number }
    | undefined;
  if (other) throw new HoldError(`Someone is claiming +${fmt(number)} right now. Try again in ${other.expires_at - t} seconds.`);
  const end = t + HOLD_SECONDS;
  db.prepare(
    `INSERT INTO number_holds (number, wallet, user_id, kind, expires_at, used) VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(number) DO UPDATE SET wallet = excluded.wallet, user_id = excluded.user_id, kind = excluded.kind,
       expires_at = excluded.expires_at, used = 0`,
  ).run(number, wallet, userId, kind, end);
  return BigInt(end);
}

/** True if another wallet (or this one) is in the middle of claiming the number. */
export function isHeld(number: string, t = now()): boolean {
  return !!db.prepare("SELECT 1 FROM number_holds WHERE number = ? AND expires_at >= ? AND used = 0").get(number, t);
}

/** After a confirmed transaction: the holds of these numbers were used (no cooldown when they end). */
export function markHoldsUsed(numbers: string[]): void {
  const u = db.prepare("UPDATE number_holds SET used = 1 WHERE number = ?");
  for (const n of numbers) u.run(n);
}

export function activeHoldCount(t = now()): number {
  return (db.prepare("SELECT COUNT(*) c FROM number_holds WHERE expires_at >= ? AND used = 0").get(t) as { c: number }).c;
}

function fmt(n: string): string {
  return `${n.slice(0, 3)} ${n.slice(3, 7)} ${n.slice(7)}`;
}
