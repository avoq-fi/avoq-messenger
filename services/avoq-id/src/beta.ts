/**
 * Public beta waiting room: new phone-based accounts are admitted in waves (500 → 5,000 → 20,000 → open).
 *
 * - `BETA_SIGNUP_CAP_PER_DAY` (env, 0 = unlimited): how many new accounts without an invite may be created per
 *   UTC day. Above the cap the sign-in page says the beta is full for today instead of failing.
 * - `BETA_MAX_ACCOUNTS` (env, 0 = unlimited): hard ceiling on the number of accounts (the wave size).
 * - Invite codes (`beta_invites`, created by the operator through /admin) bypass both limits while they have uses left.
 * - Wallets that hold a +696 number are never gated: presale participants are the reason the beta exists.
 */
import { randomBytes } from "node:crypto";
import { db, now } from "./db.js";

db.exec(`
CREATE TABLE IF NOT EXISTS beta_invites (
  code TEXT PRIMARY KEY,
  uses_left INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS beta_signups (
  user_id TEXT PRIMARY KEY,
  day TEXT NOT NULL,              -- UTC date YYYY-MM-DD
  invite TEXT                     -- 'invite' when the account came in with an invite code, else NULL (never the code)
);
CREATE INDEX IF NOT EXISTS beta_signups_day ON beta_signups(day);
`);

// Migration: every code counts its own sign-ups (`used`, aggregate only), and the per-account record keeps
// just "came in with an invite", not which code: an influencer code must not tell anyone which channel brought whom.
{
  const cols = (db.prepare("PRAGMA table_info(beta_invites)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("used")) {
    db.exec("ALTER TABLE beta_invites ADD COLUMN used INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE beta_invites SET used = (SELECT COUNT(*) FROM beta_signups s WHERE s.invite = beta_invites.code)");
  }
  if (!cols.includes("disabled_at")) db.exec("ALTER TABLE beta_invites ADD COLUMN disabled_at INTEGER");
  db.exec("UPDATE beta_signups SET invite = 'invite' WHERE invite IS NOT NULL AND invite <> 'invite'");
}

export class InviteError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/**
 * A cap from the environment: empty or unset means 0 (no cap), anything else must be a whole number of 0 or more.
 * A typo ("5oo", "1e3x") stops the service at start instead of silently switching the waiting room off.
 */
export function parseCap(name: string, raw: string | undefined): number {
  const v = (raw ?? "").trim();
  if (v === "") return 0;
  if (!/^\d{1,9}$/.test(v)) throw new Error(`${name} must be a whole number of 0 or more, got "${v}"`);
  return Number(v);
}

export const beta = {
  capPerDay: parseCap("BETA_SIGNUP_CAP_PER_DAY", process.env.BETA_SIGNUP_CAP_PER_DAY),
  maxAccounts: parseCap("BETA_MAX_ACCOUNTS", process.env.BETA_MAX_ACCOUNTS),
};

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function signupsToday(): number {
  return (db.prepare("SELECT COUNT(*) c FROM beta_signups WHERE day = ? AND invite IS NULL").get(today()) as { c: number }).c;
}

export function totalAccounts(): number {
  return (db.prepare("SELECT COUNT(*) c FROM users").get() as { c: number }).c;
}

/**
 * The stored code for what a person typed, or null. The AVOQ- prefix is printed in front of the field, so it may be
 * there, missing, or typed without its hyphen; letter case, spaces and the long dashes phone keyboards insert do not matter.
 */
export function inviteValid(code: string | undefined): string | null {
  const c = (code ?? "").replace(/\s+/g, "").replace(/[\u2010-\u2015\u2212]/g, "-").toUpperCase();
  if (!c) return null;
  const candidates = [c, `AVOQ-${c}`, ...(c.startsWith("AVOQ") ? [`AVOQ-${c.slice(4)}`] : [])];
  const usable = db.prepare("SELECT 1 FROM beta_invites WHERE code = ? AND uses_left > 0");
  return candidates.find((x) => usable.get(x)) ?? null;
}

/** A cap is set: the sign-in forms carry the invite field. */
export function inviteEnabled(): boolean {
  return beta.capPerDay > 0 || beta.maxAccounts > 0;
}

/** No open seat right now (wave full or today's quota used): a new account needs an invite, existing accounts still sign in. */
export function waveClosed(): boolean {
  return (beta.maxAccounts > 0 && totalAccounts() >= beta.maxAccounts) || (beta.capPerDay > 0 && signupsToday() >= beta.capPerDay);
}

export const INVALID_INVITE = "That invite code is not valid or has been used up.";

// ---------------------------------------------------------------- wrong invite codes: their own limit
// The start forms answer "valid or not" before any Telegram or SMS step, so wrong codes are counted on their own, per
// address, apart from the general limits of those routes. Only failures count, and only wrong codes are ever refused
// by this limit: a valid code always passes, so people behind a shared address (mobile carrier NAT, Tor exits) are
// never locked out by someone else's guesses. Generated codes carry 64 random bits, which no address can guess.
export const INVITE_FAILS = { perIp: 5, windowSeconds: 3600 };
export const TOO_MANY_INVITE_FAILURES = "Too many invalid invite codes. Please wait an hour and try again, or leave the field empty if you already have an account.";
const inviteFails = new Map<string, { count: number; resetAt: number }>();
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of inviteFails) if (v.resetAt < t) inviteFails.delete(k);
}, 60_000).unref();

function failKeys(ip: string | undefined): [string, number][] {
  return [[`ip:${ip ?? "unknown"}`, INVITE_FAILS.perIp]];
}

export function inviteFailuresExceeded(ip: string | undefined): boolean {
  const t = Date.now();
  return failKeys(ip).some(([k, max]) => {
    const h = inviteFails.get(k);
    return !!h && h.resetAt >= t && h.count >= max;
  });
}

export function noteInviteFailure(ip: string | undefined): void {
  const t = Date.now();
  for (const [k] of failKeys(ip)) {
    const h = inviteFails.get(k);
    if (!h || h.resetAt < t) inviteFails.set(k, { count: 1, resetAt: t + INVITE_FAILS.windowSeconds * 1000 });
    else h.count++;
  }
}

/** Test helper. */
export function resetInviteFailures(): void {
  inviteFails.clear();
}

export const INVALID_INVITE_AT_START = "That invite code is not valid or has been used up. Leave the field empty if you already have an account.";

/**
 * Checked when a sign-in starts, before any code is sent: an empty field always passes (existing accounts never need a
 * code, and new ones are decided by `admit` after the code), a typed code must exist and have uses left.
 */
export function inviteStartError(code: string | undefined): string | null {
  if (!code || !code.trim()) return null;
  return inviteValid(code) ? null : INVALID_INVITE_AT_START;
}

/**
 * `inviteStartError` with the wrong-code limit of the caller's address: used by the start routes. A valid code always
 * passes; a wrong one is counted, and past the limit the answer no longer says whether a code exists.
 */
export function inviteStartCheck(code: string | undefined, ip: string | undefined): string | null {
  if (!code || !code.trim()) return null;
  if (!inviteStartError(code)) return null;
  if (inviteFailuresExceeded(ip)) return TOO_MANY_INVITE_FAILURES;
  noteInviteFailure(ip);
  return INVALID_INVITE_AT_START;
}

export type Admission = { ok: true; invite: string | null } | { ok: false; reason: string };

/** Decide before an account is created. Pure read: nothing is consumed until `recordSignup`. */
export function admit(inviteCode?: string): Admission {
  const invite = inviteValid(inviteCode);
  if (inviteCode && !invite) return { ok: false, reason: INVALID_INVITE };
  if (invite) return { ok: true, invite };
  if (beta.maxAccounts > 0 && totalAccounts() >= beta.maxAccounts) {
    return { ok: false, reason: "The current beta wave is full. Follow the project channels for the next wave, or use an invite code." };
  }
  if (beta.capPerDay > 0 && signupsToday() >= beta.capPerDay) {
    return { ok: false, reason: "Today's beta sign-ups are used up. Please come back tomorrow (UTC), or use an invite code." };
  }
  return { ok: true, invite: null };
}

/** Consumes one use of the invite (if any) and counts the account toward today's quota. */
export function recordSignup(userId: string, invite: string | null): void {
  if (invite) {
    const taken = db.prepare("UPDATE beta_invites SET uses_left = uses_left - 1, used = used + 1 WHERE code = ? AND uses_left > 0").run(invite).changes;
    if (taken !== 1) throw new InviteError(INVALID_INVITE);
  }
  // only the fact that an invite was used (it keeps the account out of today's open quota), never which one
  db.prepare("INSERT OR IGNORE INTO beta_signups (user_id, day, invite) VALUES (?, ?, ?)").run(userId, today(), invite ? "invite" : null);
}

export type SignUp = { ok: true; userId: string } | { ok: false; reason: string };

/**
 * Admission, the invite use and the new account in one write transaction: the use is taken with a guarded UPDATE and
 * must change exactly one row, so two sign-ups racing for the last use of a code (two requests, or two processes on
 * the same database during a deploy) can never both get in. `create` makes the account and links its identity; it
 * runs only once the seat is certain, and everything rolls back if it throws.
 */
export function signUp(inviteCode: string | undefined, create: () => string): SignUp {
  return db.transaction((): SignUp => {
    const a = admit(inviteCode);
    if (!a.ok) return a;
    if (a.invite) {
      const taken = db.prepare("UPDATE beta_invites SET uses_left = uses_left - 1, used = used + 1 WHERE code = ? AND uses_left > 0").run(a.invite).changes;
      if (taken !== 1) return { ok: false, reason: INVALID_INVITE };
    }
    const userId = create();
    db.prepare("INSERT OR IGNORE INTO beta_signups (user_id, day, invite) VALUES (?, ?, ?)").run(userId, today(), a.invite ? "invite" : null);
    return { ok: true, userId };
  }).immediate();
}

/** `signUp` for a request: a typed wrong code counts against the caller's wrong-code limit. */
export function signUpFrom(ip: string | undefined, inviteCode: string | undefined, create: () => string): SignUp {
  const typed = !!inviteCode && inviteCode.trim() !== "";
  // a valid code always goes on to the seat check; only a wrong one meets the limit
  if (typed && !inviteValid(inviteCode) && inviteFailuresExceeded(ip)) return { ok: false, reason: TOO_MANY_INVITE_FAILURES };
  const r = signUp(typed ? inviteCode : undefined, create);
  if (!r.ok && typed && r.reason === INVALID_INVITE) noteInviteFailure(ip);
  return r;
}

export function createInvites(count: number, uses: number, note = ""): string[] {
  const codes: string[] = [];
  const ins = db.prepare("INSERT INTO beta_invites (code, uses_left, note, created_at) VALUES (?, ?, ?, ?)");
  for (let i = 0; i < count; i++) {
    // 64 random bits: not guessable from any number of addresses
    const code = `AVOQ-${randomBytes(8).toString("hex").toUpperCase()}`;
    ins.run(code, uses, note, now());
    codes.push(code);
  }
  return codes;
}

// ---------------------------------------------------------------- custom codes (e.g. one per creator channel)

/**
 * Words a custom code may not carry, so nobody can hand out "AVOQ-SUPPORT" as if it were official. Long words are
 * refused anywhere in the code (after leet folding); short ones only as a whole segment ("AVOQ-DEV" no, "AVOQ-DEVIN" yes).
 */
const INVITE_RESERVED_ANYWHERE = [
  "admin", "admn", "support", "official", "staff", "moderator", "security", "airdrop", "giveaway", "refund", "verify",
  "verified", "presale", "treasury", "founder", "helpdesk", "service", "wallet", "claim", "system",
];
const INVITE_RESERVED_SEGMENT = ["ceo", "cto", "dev", "team", "help", "supp", "mod", "ops", "sec", "root", "owner", "bot", "official"];

function fold(s: string): string {
  return s.toLowerCase().replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/8/g, "b").replace(/9/g, "g");
}

/** "channelname" or "AVOQ-CHANNELNAME" -> "AVOQ-CHANNELNAME". Throws InviteError with a message the operator can act on. */
export function normalizeCustomCode(input: string): string {
  const raw = input.trim().toUpperCase();
  const body = raw.startsWith("AVOQ-") ? raw.slice(5) : raw;
  if (!/^[A-Z0-9-]{3,24}$/.test(body) || /^-|-$|--/.test(body)) {
    throw new InviteError("Custom code: 3 to 24 characters, letters A-Z, digits and single hyphens (not at the start or end).");
  }
  const folded = fold(body);
  const segments = folded.split("-");
  const hit = INVITE_RESERVED_ANYWHERE.find((w) => folded.replace(/-/g, "").includes(w)) ?? INVITE_RESERVED_SEGMENT.find((w) => segments.includes(w));
  if (hit) throw new InviteError(`Custom code: "${hit.toUpperCase()}" looks official and is reserved.`);
  return `AVOQ-${body}`;
}

/** Creates exactly one code with a chosen text. An existing code is refused (409), never overwritten. */
export function createCustomInvite(input: string, uses: number, note = ""): string {
  const code = normalizeCustomCode(input);
  if (db.prepare("SELECT 1 FROM beta_invites WHERE code = ?").get(code)) throw new InviteError(`${code} already exists.`, 409);
  db.prepare("INSERT INTO beta_invites (code, uses_left, note, created_at) VALUES (?, ?, ?, ?)").run(code, uses, note, now());
  return code;
}

/** Stops a code at once (e.g. it leaked): no uses left; what it already brought in stays counted. */
export function disableInvite(input: string): boolean {
  const code = input.trim().toUpperCase();
  return db.prepare("UPDATE beta_invites SET uses_left = 0, disabled_at = ? WHERE code = ? AND disabled_at IS NULL").run(now(), code).changes === 1;
}

export function listInvites(): { code: string; uses_left: number; used: number; note: string; created_at: number; disabled_at: number | null }[] {
  return db.prepare("SELECT code, uses_left, used, note, created_at, disabled_at FROM beta_invites ORDER BY created_at DESC LIMIT 200").all() as never;
}
