import Database from "better-sqlite3";
import { createHmac, randomBytes } from "node:crypto";
import { config } from "./config.js";

export const db = new Database(config.dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS identities (
  kind TEXT NOT NULL,            -- 'phone' | 'wallet' | 'telegram'
  value TEXT NOT NULL,           -- phone: HMAC(pepper, E.164); wallet: lowercase address; telegram: HMAC(pepper, user id)
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, value)
);
CREATE INDEX IF NOT EXISTS identities_user ON identities(user_id);
CREATE TABLE IF NOT EXISTS sms_codes (
  phone_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sms_sends (
  phone_hash TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS siwe_nonces (
  nonce TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS numbers (
  number TEXT PRIMARY KEY,       -- 11 digits
  owner TEXT NOT NULL,           -- lowercase address
  updated_block INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS numbers_owner ON numbers(owner);
CREATE TABLE IF NOT EXISTS reservations (
  number TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vanity_labels (
  number TEXT PRIMARY KEY,       -- the 11-digit number; label must map onto its national digits
  label TEXT NOT NULL,           -- 8 keypad characters, upper case
  user_id TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usernames (
  username TEXT PRIMARY KEY,     -- canonical lower-case, display "@username"; for accounts without a +696 number
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chain_labels (
  number TEXT PRIMARY KEY,       -- 11 digits; mirror of AvoqNumbers.labelOf (LabelSet events)
  label TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

export const now = () => Math.floor(Date.now() / 1000);

/** Lowercase hex: Matrix localparts are lowercase, so the OIDC subject must round-trip unchanged. */
export function newId(prefix = "u"): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

export function hashPhone(e164: string): string {
  return createHmac("sha256", config.secrets.phonePepper).update(e164).digest("hex");
}

export function hashCode(code: string): string {
  return createHmac("sha256", config.secrets.phonePepper).update(`code:${code}`).digest("hex");
}

// ---------------------------------------------------------------- users and identities

export type IdentityKind = "phone" | "wallet" | "telegram";

export function findUserByIdentity(kind: IdentityKind, value: string): string | undefined {
  const row = db
    .prepare("SELECT user_id FROM identities WHERE kind = ? AND value = ?")
    .get(kind, value) as { user_id: string } | undefined;
  return row?.user_id;
}

export function createUser(): string {
  const id = newId("u");
  db.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run(id, now());
  return id;
}

export function linkIdentity(kind: IdentityKind, value: string, userId: string): void {
  db.prepare(
    "INSERT INTO identities (kind, value, user_id, created_at) VALUES (?, ?, ?, ?)",
  ).run(kind, value, userId, now());
}

export function userExists(id: string): boolean {
  return !!db.prepare("SELECT 1 FROM users WHERE id = ?").get(id);
}

export function walletsOf(userId: string): string[] {
  return (
    db.prepare("SELECT value FROM identities WHERE kind = 'wallet' AND user_id = ?").all(userId) as {
      value: string;
    }[]
  ).map((r) => r.value);
}

export function hasPhone(userId: string): boolean {
  return !!db.prepare("SELECT 1 FROM identities WHERE kind = 'phone' AND user_id = ?").get(userId);
}

export function hasTelegram(userId: string): boolean {
  return !!db.prepare("SELECT 1 FROM identities WHERE kind = 'telegram' AND user_id = ?").get(userId);
}

// ---------------------------------------------------------------- usernames

export function usernameOf(userId: string): string | undefined {
  const r = db.prepare("SELECT username FROM usernames WHERE user_id = ?").get(userId) as { username: string } | undefined;
  return r?.username;
}

export function usernameTaken(username: string): boolean {
  return !!db.prepare("SELECT 1 FROM usernames WHERE username = ?").get(username);
}

/** Sets or renames the user's username. Returns false when the name belongs to someone else. */
export function setUsername(userId: string, username: string): boolean {
  const owner = db.prepare("SELECT user_id FROM usernames WHERE username = ?").get(username) as { user_id: string } | undefined;
  if (owner && owner.user_id !== userId) return false;
  db.prepare("DELETE FROM usernames WHERE user_id = ?").run(userId);
  db.prepare("INSERT INTO usernames (username, user_id, created_at) VALUES (?, ?, ?)").run(username, userId, now());
  return true;
}

/** Accounts without a +696 number need a username before they can use the messenger. */
export function needsUsername(userId: string): boolean {
  if (usernameOf(userId)) return false;
  return numbersOwnedBy(walletsOf(userId)).length === 0;
}

// ---------------------------------------------------------------- numbers index

export function numbersOwnedBy(addresses: string[]): string[] {
  if (addresses.length === 0) return [];
  const q = `SELECT number FROM numbers WHERE owner IN (${addresses.map(() => "?").join(",")}) ORDER BY number`;
  return (db.prepare(q).all(...addresses.map((a) => a.toLowerCase())) as { number: string }[]).map(
    (r) => r.number,
  );
}

export function upsertNumber(number: string, owner: string, block: number): void {
  db.prepare(
    `INSERT INTO numbers (number, owner, updated_block) VALUES (?, ?, ?)
     ON CONFLICT(number) DO UPDATE SET owner = excluded.owner, updated_block = excluded.updated_block
     WHERE excluded.updated_block >= numbers.updated_block`,
  ).run(number, owner.toLowerCase(), block);
}

export function numberOwner(number: string): string | undefined {
  const r = db.prepare("SELECT owner FROM numbers WHERE number = ?").get(number) as
    | { owner: string }
    | undefined;
  return r?.owner;
}

export function getSync(key: string): string | undefined {
  const r = db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as { value: string } | undefined;
  return r?.value;
}

export function setSync(key: string, value: string): void {
  db.prepare("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  );
}

// ---------------------------------------------------------------- reservations

export function reserve(number: string, userId: string, kind: number, ttl: number): boolean {
  db.prepare("DELETE FROM reservations WHERE expires_at < ?").run(now());
  try {
    db.prepare("INSERT INTO reservations (number, user_id, kind, expires_at) VALUES (?, ?, ?, ?)").run(
      number,
      userId,
      kind,
      now() + ttl,
    );
    return true;
  } catch {
    return false;
  }
}

export function isReserved(number: string): boolean {
  return !!db.prepare("SELECT 1 FROM reservations WHERE number = ? AND expires_at >= ?").get(number, now());
}

// ---------------------------------------------------------------- portal sessions

export function createSession(userId: string, ttl = 7 * 24 * 3600): string {
  const id = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(id, userId, now() + ttl);
  return id;
}

/** Seconds left on a session, or undefined when there is none (or it has run out). */
export function sessionSecondsLeft(id: string | undefined): number | undefined {
  if (!id) return undefined;
  const r = db.prepare("SELECT expires_at FROM sessions WHERE id = ? AND expires_at >= ?").get(id, now()) as { expires_at: number } | undefined;
  return r ? r.expires_at - now() : undefined;
}

export function sessionUser(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const r = db.prepare("SELECT user_id FROM sessions WHERE id = ? AND expires_at >= ?").get(id, now()) as
    | { user_id: string }
    | undefined;
  return r?.user_id;
}

export function destroySession(id: string): void {
  db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
}

// ---------------------------------------------------------------- vanity labels (display only; the number stays the key)
export function setVanityLabel(number: string, label: string | null, userId: string): void {
  if (label === null) db.prepare("DELETE FROM vanity_labels WHERE number = ?").run(number);
  else
    db.prepare(
      `INSERT INTO vanity_labels (number, label, user_id, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(number) DO UPDATE SET label = excluded.label, user_id = excluded.user_id, updated_at = excluded.updated_at`,
    ).run(number, label, userId, now());
}

/** Mirror of the on-chain word (`AvoqNumbers.labelOf`), written by the event indexer. */
export function setChainLabel(number: string, label: string | null): void {
  if (label) db.prepare("INSERT INTO chain_labels (number, label) VALUES (?, ?) ON CONFLICT(number) DO UPDATE SET label = excluded.label").run(number, label);
  else db.prepare("DELETE FROM chain_labels WHERE number = ?").run(number);
}

/** The word shown with a number. The chain is the source of truth; the old portal-only table is only a
 *  fallback for numbers minted before words moved on chain (none on mainnet). */
export function vanityLabel(number: string): string | null {
  const c = db.prepare("SELECT label FROM chain_labels WHERE number = ?").get(number) as { label: string } | undefined;
  if (c) return c.label;
  return legacyVanityLabel(number);
}

function legacyVanityLabel(number: string): string | null {
  const r = db.prepare("SELECT label FROM vanity_labels WHERE number = ?").get(number) as { label: string } | undefined;
  return r?.label ?? null;
}

/** Ends the OIDC provider's browser sessions of an account (so a portal sign-out also signs the messenger login out). */
export function endOidcSessions(userId: string): number {
  return db.prepare("DELETE FROM oidc WHERE model = 'Session' AND payload LIKE ?").run(`%"accountId":"${userId}"%`).changes;
}
