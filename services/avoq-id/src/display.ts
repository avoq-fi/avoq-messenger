import { db, numbersOwnedBy, usernameOf, vanityLabel, walletsOf, findUserByIdentity, now } from "./db.js";
import { format } from "./numbers.js";
import { HOLDER_MARK, holderDisplayName } from "./vanity.js";
import { displayUsername } from "./username.js";
import { adminCommand, matrix, opsToken, SERVER } from "./matrixAdmin.js";

/**
 * How an account appears in the messenger, and keeping that up to date at once.
 *
 * Display choice: a +696 holder shows as the number with its word (default), the number
 * only, the word only, or their @username, always with the holder mark. Everyone else is "@username". Users cannot set
 * their own display name (Tuwunel `enable_set_displayname = false`); Avoq ID sets it at registration, on every login and,
 * through the ops admin account (admin command), right away when something changes: a new choice, a word, a username, or a number changing hands on chain.
 *
 * Ownership history: every on-chain transfer between two wallets is kept (number, from, to, time) so the messenger can
 * warn people who talked with the previous owner (see peerWarning).
 */
db.exec(`
CREATE TABLE IF NOT EXISTS display_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  mode TEXT NOT NULL              -- 'full' (number + word), 'number', 'word', 'username'
);
CREATE TABLE IF NOT EXISTS number_transfers (
  number TEXT NOT NULL,
  from_wallet TEXT NOT NULL,
  to_wallet TEXT NOT NULL,
  at INTEGER NOT NULL,            -- block time, unix seconds
  block INTEGER NOT NULL,
  log_index INTEGER NOT NULL,
  PRIMARY KEY (block, log_index)
);
CREATE INDEX IF NOT EXISTS number_transfers_number ON number_transfers(number, at);
`);

export const DISPLAY_MODES = ["full", "number", "word", "username"] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];

export function displayMode(userId: string): DisplayMode {
  const r = db.prepare("SELECT mode FROM display_prefs WHERE user_id = ?").get(userId) as { mode: DisplayMode } | undefined;
  return r?.mode ?? "full";
}

export function setDisplayMode(userId: string, mode: DisplayMode): void {
  db.prepare("INSERT INTO display_prefs (user_id, mode) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET mode = excluded.mode").run(userId, mode);
}

/** The display name Avoq ID gives this account (the OIDC `name` claim and the pushed Matrix display name). */
export function displayNameFor(userId: string): string {
  const primary = numbersOwnedBy(walletsOf(userId))[0];
  const username = usernameOf(userId);
  if (!primary) return username ? displayUsername(username) : "AVOQ user";
  const id = BigInt(primary);
  const word = vanityLabel(primary);
  switch (displayMode(userId)) {
    case "number":
      return `${HOLDER_MARK} ${format(id)}`;
    case "word":
      return word ? `${HOLDER_MARK} ${word}` : `${HOLDER_MARK} ${format(id)}`;
    case "username":
      return username ? `${HOLDER_MARK} ${displayUsername(username)}` : holderDisplayName(id, word);
    default:
      return holderDisplayName(id, word);
  }
}

// ---------------------------------------------------------------- pushing the name to the homeserver now

/**
 * Sets the Matrix display name of an account now (best effort; it is retried on the next change or login).
 * Users cannot set their own name (`enable_set_displayname = false`); the ops admin account does it with the admin
 * command `users set-profile-key`, which also updates the member event in every room. The name goes as a JSON string
 * after `--`, so digits-only names stay text and a leading "-" is never read as a flag.
 */
export async function pushDisplayName(userId: string): Promise<boolean> {
  if (!/^u_[0-9a-f]{16}$/.test(userId)) return false;
  const name = displayNameFor(userId).replace(/\s+/g, " ").trim();
  const mxid = `@${userId}:${SERVER()}`;
  const r = await adminCommand(`users set-profile-key ${mxid} displayname -- ${JSON.stringify(name)}`, mxid, /Set profile key "displayname"/);
  if (r.ok) return true;
  // Rollback path: Tuwunel 1.8.0 with our old patch has no such command but lets an admin set another user's name.
  if (/unrecognized subcommand|unexpected argument/i.test(r.error ?? "")) return pushViaProfileApi(mxid, name);
  console.warn("[display] name push failed:", r.error);
  return false;
}

async function pushViaProfileApi(mxid: string, name: string): Promise<boolean> {
  const token = opsToken();
  if (!token) return false;
  try {
    const r = await matrix(`/_matrix/client/v3/profile/${encodeURIComponent(mxid)}/displayname`, token, {
      method: "PUT",
      body: JSON.stringify({ displayname: name }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- ownership history (filled by the chain indexer)

const ZERO = "0x0000000000000000000000000000000000000000";

/** Records a Transfer event (the mint too, from the zero address) and returns the accounts whose name changes. */
export function recordTransfer(t: { number: string; from: string; to: string; at: number; block: number; logIndex: number }): string[] {
  const from = t.from.toLowerCase(), to = t.to.toLowerCase();
  db.prepare("INSERT OR IGNORE INTO number_transfers (number, from_wallet, to_wallet, at, block, log_index) VALUES (?, ?, ?, ?, ?, ?)")
    .run(t.number, from, to, t.at, t.block, t.logIndex);
  const accounts = [findUserByIdentity("wallet", to)];
  if (from !== ZERO) accounts.push(findUserByIdentity("wallet", from));
  return accounts.filter((a): a is string => !!a);
}

export interface Ownership { since: number; transfers: number; minted: number | null }

/**
 * Public on-chain ownership record of a number, from the indexed Transfer events: since when the current owner holds it
 * and how many times it changed hands after the mint. Null while the indexer has not seen the mint yet.
 */
export function ownershipOf(number: string): Ownership | null {
  const rows = db.prepare("SELECT from_wallet, at FROM number_transfers WHERE number = ? ORDER BY block, log_index").all(number) as { from_wallet: string; at: number }[];
  if (!rows.length) return null;
  const mint = rows.find((r) => r.from_wallet === ZERO);
  const moves = rows.filter((r) => r.from_wallet !== ZERO);
  return { since: rows[rows.length - 1].at, transfers: moves.length, minted: mint?.at ?? null };
}

/** "Same owner since 21 Nov 2026 (0 transfers)" or "Last owner change: 25 Nov 2026 (2 transfers)". */
export function ownershipText(o: Ownership): string {
  const d = new Date(o.since * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return o.transfers === 0 ? `Same owner since ${d} (0 transfers)` : `Last owner change: ${d} (${o.transfers} transfer${o.transfers === 1 ? "" : "s"})`;
}

/** Etherscan page of the token, for chains Etherscan serves (none for a local chain). */
export function etherscanTokenUrl(chainId: number, contract: string, number: string): string | null {
  const host = chainId === 1 ? "etherscan.io" : chainId === 11155111 ? "sepolia.etherscan.io" : null;
  return host ? `https://${host}/nft/${contract}/${number}` : null;
}

export const WARN_DAYS = 30;

export interface NewOwner {
  number: string;
  formatted: string;
  /** when the number last came to this account from somebody else's wallet */
  since: number;
  /** every OTHER account that held the number within the window, most recent holder first */
  previousUsers: string[];
  /** the most recent of them (kept for callers that need one); undefined when Avoq ID knows none */
  previousUser: string | undefined;
}

/**
 * Numbers this account holds that changed hands within the last 30 days, with every other account that held them in
 * that window. The WHOLE window counts, not just the last transfer: a number that went seller -> some wallet -> buyer
 * still names the seller, so passing it through a wallet in between does not silence the warning. Moves between the
 * account's own wallets are not a change of hands. A holder whose account was deleted, or whose wallet was never
 * linked, stays unknown to Avoq ID (there is nobody to compare chats with).
 */
export function recentNewOwnership(userId: string, nowSec = now()): NewOwner[] {
  const wallets = walletsOf(userId);
  const own = new Set(wallets);
  const out: NewOwner[] = [];
  for (const n of numbersOwnedBy(wallets)) {
    const moves = db
      .prepare("SELECT from_wallet, to_wallet, at FROM number_transfers WHERE number = ? AND at >= ? ORDER BY block DESC, log_index DESC")
      .all(n, nowSec - WARN_DAYS * 86400) as { from_wallet: string; to_wallet: string; at: number }[];
    // wallets that gave the number away inside the window, newest first; the mint (from zero) and our own wallets are nobody else
    const others = moves.filter((t) => t.from_wallet !== ZERO && !own.has(t.from_wallet));
    if (!others.length) continue;
    const previousUsers: string[] = [];
    for (const t of others) {
      const u = findUserByIdentity("wallet", t.from_wallet);
      if (u && u !== userId && !previousUsers.includes(u)) previousUsers.push(u);
    }
    out.push({ number: n, formatted: format(BigInt(n)), since: others[0].at, previousUsers, previousUser: previousUsers[0] });
  }
  return out;
}
