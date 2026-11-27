import { db, now } from "./db.js";
import { adminCommand, SERVER } from "./matrixAdmin.js";
// tables touched below are created by these modules
import "./oidcAdapter.js";
import "./beta.js";
import "./holds.js";
import "./display.js";
import { forgetTelegramUser } from "./auth/telegramLogin.js";

/**
 * Permanent account deletion (GDPR erasure), started by the user in the portal.
 *
 * 1. Avoq ID forgets the account at once, in one transaction: the phone hash and every linked wallet, the username,
 *    sessions, OIDC grants and tokens, pending codes and send records for that phone hash, holds, reservations and the
 *    beta sign-up row. Kept: public chain mirrors (number owners, keypad words: anyone can read them on chain) and
 *    daily counters without identities.
 * 2. The Matrix account on the homeserver is deactivated through the homeserver's admin room by a dedicated admin
 *    account (Tuwunel has no admin HTTP API): profile name and avatar removed, every room left, every device and token
 *    revoked, login blocked forever. If that is not possible right now, only the Matrix user id (an opaque
 *    "@u_<hex>:server", nothing else) waits in a queue and is retried every 10 minutes; /admin shows the queue.
 *
 * The +696 NFT itself stays in the owner's wallet: it is not Avoq ID data and nobody but the owner can move it.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS matrix_deactivations (
  matrix_user TEXT PRIMARY KEY,  -- "@u_<hex>:server", the only thing kept after an account is deleted, until done
  queued_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
`);

export function matrixUserOf(userId: string): string {
  return `@${userId}:${SERVER()}`;
}

/** Removes everything Avoq ID knows about the account. Returns what was removed, as counts only. */
export function deleteAccountData(userId: string): { identities: number; wallets: string[] } {
  const run = db.transaction(() => {
    const ids = db.prepare("SELECT kind, value FROM identities WHERE user_id = ?").all(userId) as { kind: string; value: string }[];
    const phones = ids.filter((i) => i.kind === "phone").map((i) => i.value);
    const wallets = ids.filter((i) => i.kind === "wallet").map((i) => i.value);
    for (const p of phones) {
      db.prepare("DELETE FROM sms_codes WHERE phone_hash = ?").run(p);
      db.prepare("DELETE FROM sms_sends WHERE phone_hash = ?").run(p);
    }
    for (const w of wallets) db.prepare("DELETE FROM hold_cooldowns WHERE wallet = ?").run(w);
    for (const t of ids.filter((i) => i.kind === "telegram")) forgetTelegramUser(t.value);
    db.prepare("DELETE FROM number_holds WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM reservations WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM vanity_labels WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM usernames WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM display_prefs WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM beta_signups WHERE user_id = ?").run(userId);
    // every OIDC row of the account (sessions, grants, codes, access and refresh tokens) names it as accountId
    db.prepare("DELETE FROM oidc WHERE payload LIKE ?").run(`%"accountId":"${userId}"%`);
    db.prepare("DELETE FROM identities WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    db.prepare(
      "INSERT INTO matrix_deactivations (matrix_user, queued_at) VALUES (?, ?) ON CONFLICT(matrix_user) DO NOTHING",
    ).run(matrixUserOf(userId), now());
    return { identities: ids.length, wallets };
  });
  return run();
}

/** Sends "!admin users deactivate" to the admin room and waits for the server's confirmation (up to ~10 s). */
export async function deactivateMatrixUser(matrixUser: string): Promise<{ ok: boolean; error?: string }> {
  if (!/^@u_[0-9a-f]{16}:[a-z0-9.:-]+$/.test(matrixUser)) return { ok: false, error: "unexpected user id" };
  // "does not exist / not found": nothing left to deactivate
  return adminCommand(`users deactivate ${matrixUser}`, matrixUser, /has been deactivated|does not exist|not found/i);
}

/** Works through the queue: done entries leave it, failed ones stay with the error (no personal data in it). */
export async function processMatrixDeactivations(): Promise<{ done: number; pending: number }> {
  const rows = db.prepare("SELECT matrix_user FROM matrix_deactivations ORDER BY queued_at LIMIT 20").all() as { matrix_user: string }[];
  let done = 0;
  for (const { matrix_user } of rows) {
    const r = await deactivateMatrixUser(matrix_user);
    if (r.ok) {
      db.prepare("DELETE FROM matrix_deactivations WHERE matrix_user = ?").run(matrix_user);
      done++;
    } else {
      db.prepare("UPDATE matrix_deactivations SET attempts = attempts + 1, last_error = ? WHERE matrix_user = ?").run(r.error ?? "", matrix_user);
    }
  }
  return { done, pending: pendingMatrixDeactivations() };
}

export function pendingMatrixDeactivations(): number {
  return (db.prepare("SELECT COUNT(*) c FROM matrix_deactivations").get() as { c: number }).c;
}

export function startMatrixDeactivationWorker(): void {
  setInterval(() => void processMatrixDeactivations().catch((e) => console.warn("[delete] queue run failed", (e as Error).message)), 10 * 60_000).unref();
}
