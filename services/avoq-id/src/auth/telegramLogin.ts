/**
 * Sign-in through our own Telegram bot: free, and no phone number is ever stored.
 *
 *   1. The sign-in page asks for a one-time start token and shows the link t.me/<bot>?start=<token>.
 *   2. The user opens it; the bot receives "/start <token>" in a private chat and replies with a 6-digit code.
 *   3. The user types the code on the page; the account is the HMAC of the Telegram user id (pepper is secret).
 *
 * Why a code and not "tap to confirm": a confirm-in-Telegram link can be sent to a victim, who would then sign the
 * attacker's browser into the victim's account. The code only ever appears in the Telegram of the person signing in
 * and has to be typed into the page that asked for it.
 *
 * Stored: the HMAC of the start token, the HMAC of the code, the HMAC of the Telegram user id, timestamps, attempts.
 * Not stored: the token itself, the code, the Telegram user id, chat id, username, name or phone number.
 * The bot talks to Telegram by long polling (getUpdates), so the service needs no public webhook.
 */
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { db, now } from "../db.js";

db.exec(`
CREATE TABLE IF NOT EXISTS tg_logins (
  token_hash TEXT PRIMARY KEY,   -- HMAC of the start token; the token itself lives only in the page and the t.me link
  expires_at INTEGER NOT NULL,   -- the start link
  tg_hash TEXT,                  -- HMAC of the Telegram user id, set when the bot answers
  code_hash TEXT,                -- HMAC of the 6-digit code
  code_expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tg_codes_sent (
  tg_hash TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tg_codes_sent_user ON tg_codes_sent(tg_hash, sent_at);
`);

export class TelegramLoginError extends Error {}

const tc = config.telegramLogin;

/** Enabled when the bot token and its @username are configured (or in development, for the local fake bot). */
export function telegramLoginEnabled(): boolean {
  return (!!tc.botToken && !!tc.botUsername) || config.devMode;
}

function mac(label: string, value: string): string {
  return createHmac("sha256", config.secrets.phonePepper).update(`${label}:${value}`).digest("hex");
}

/** The identity value stored for a Telegram account: never the raw id. */
export function hashTelegramUser(tgUserId: number | string): string {
  return mac("tg-user", String(tgUserId));
}

const TOKEN_RE = /^[A-Za-z0-9_-]{24}$/;

/** Step 1: a fresh start token for one sign-in attempt (Telegram allows [A-Za-z0-9_-], up to 64 characters). */
export function startTelegramLogin(): { token: string; link: string; expiresAt: number } {
  const token = randomBytes(18).toString("base64url"); // 24 characters
  const expiresAt = now() + tc.linkTtlSeconds;
  db.prepare("INSERT INTO tg_logins (token_hash, expires_at) VALUES (?, ?)").run(mac("tg-start", token), expiresAt);
  sweepTelegramLogins();
  return { token, link: telegramLink(token), expiresAt };
}

/** The t.me deep link for a start token (also used to re-render step 2 after a wrong code). */
export function telegramLink(token: string): string {
  return `https://t.me/${tc.botUsername || "avoq_dev_bot"}?start=${encodeURIComponent(token)}`;
}

/** The start token can still lead to a sign-in: its link, or the code already sent for it, has not expired. */
export function telegramLoginPending(token: string): boolean {
  if (!TOKEN_RE.test(token)) return false;
  return !!db.prepare("SELECT 1 FROM tg_logins WHERE token_hash = ? AND COALESCE(code_expires_at, expires_at) >= ?").get(mac("tg-start", token), now());
}

/**
 * Deletes what has expired: start links past their 10 minutes (and any code on them past its 5 minutes) and code
 * request records older than 2 hours. Runs on every new sign-in and hourly from index.ts, so "deleted after it
 * expires" in the privacy policy holds even when nobody signs in.
 */
export function sweepTelegramLogins(): { links: number; records: number } {
  const t = now();
  const links = db.prepare("DELETE FROM tg_logins WHERE expires_at < ? AND (code_expires_at IS NULL OR code_expires_at < ?)").run(t, t).changes;
  const records = db.prepare("DELETE FROM tg_codes_sent WHERE sent_at < ?").run(t - 7200).changes;
  return { links, records };
}

/** Minimal shape of a Telegram Bot API update; anything else is ignored. */
export interface TgUpdate {
  update_id: number;
  message?: { text?: string; date?: number; chat?: { id: number; type?: string }; from?: { id: number; is_bot?: boolean } };
}

export type TgSend = (chatId: number, text: string) => Promise<void>;

/**
 * Replies that are not a code (help, expired link, too many codes) are limited: 3 per Telegram account per 10 minutes
 * and 300 a minute in total. Someone who floods the bot with junk gets silence after that, and cannot use up
 * Telegram's sending limit that real sign-in codes need. The key is the account's hash, held in memory only.
 */
const REPLY_WINDOW_MS = 600_000;
const REPLY_MAX_PER_USER = 3;
const REPLY_MAX_PER_MINUTE = 300;
const replyLog = new Map<string, number[]>();
let replyMinute = { start: 0, count: 0 };

function mayReply(tgHash: string): boolean {
  const t = Date.now();
  if (t - replyMinute.start >= 60_000) replyMinute = { start: t, count: 0 };
  const mine = (replyLog.get(tgHash) ?? []).filter((x) => t - x < REPLY_WINDOW_MS);
  if (mine.length >= REPLY_MAX_PER_USER || replyMinute.count >= REPLY_MAX_PER_MINUTE) {
    replyLog.set(tgHash, mine);
    return false;
  }
  mine.push(t);
  replyLog.set(tgHash, mine);
  replyMinute.count++;
  if (replyLog.size > 20_000) for (const [k, v] of replyLog) if (!v.some((x) => t - x < REPLY_WINDOW_MS)) replyLog.delete(k);
  return true;
}

/** Tests only: forget who was answered. */
export function resetTelegramReplyLimit(): void {
  replyLog.clear();
  replyMinute = { start: 0, count: 0 };
}

const HELP =
  "This bot only sends AVOQ sign-in codes.\n\nTo sign in, open the AVOQ sign-in page, choose Telegram, and tap the button there. It brings you back here with a code.";

/**
 * Step 2 (bot side): answers "/start <token>" with a code. Private chats only; other messages get a short help text,
 * group chats and other bots are ignored. Returns what happened, for logs and tests (never the code).
 */
export async function handleTelegramUpdate(u: TgUpdate, send: TgSend): Promise<"code" | "help" | "expired" | "busy" | "ignored"> {
  const m = u.message;
  if (!m || !m.chat || !m.from || m.from.is_bot || m.chat.type !== "private") return "ignored";
  // After downtime Telegram hands over queued messages: anything older than a start link's lifetime is stale.
  if (m.date && m.date < now() - tc.linkTtlSeconds) return "ignored";
  const text = (m.text ?? "").trim();
  const match = /^\/start(?:@\w+)?\s+(\S+)$/.exec(text);
  const tgHash = hashTelegramUser(m.from.id);
  // a reply that is not a code: sent only while this account and the bot as a whole are under the reply limit
  const reply = async (t: string) => {
    if (mayReply(tgHash)) await send(m.chat!.id, t);
  };
  if (!match || !TOKEN_RE.test(match[1])) {
    if (text.startsWith("/start") || text.startsWith("/help")) await reply(HELP);
    return text.startsWith("/") ? "help" : "ignored";
  }
  const tokenHash = mac("tg-start", match[1]);
  const row = db.prepare("SELECT expires_at, tg_hash FROM tg_logins WHERE token_hash = ?").get(tokenHash) as
    | { expires_at: number; tg_hash: string | null }
    | undefined;
  // One start link belongs to one Telegram account: a second account that opens it gets nothing.
  if (!row || row.expires_at < now() || (row.tg_hash && row.tg_hash !== tgHash)) {
    await reply("This sign-in link has expired. Go back to the AVOQ sign-in page and start again.");
    return "expired";
  }
  const hourAgo = now() - 3600;
  const recent = db.prepare("SELECT COUNT(*) c FROM tg_codes_sent WHERE tg_hash = ? AND sent_at > ?").get(tgHash, hourAgo) as { c: number };
  if (recent.c >= tc.maxCodesPerUserPerHour) {
    await reply("Too many sign-in codes in the last hour. Please wait a while and try again.");
    return "busy";
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare("UPDATE tg_logins SET tg_hash = ?, code_hash = ?, code_expires_at = ?, attempts = 0 WHERE token_hash = ?").run(
    tgHash,
    mac("tg-code", code),
    now() + tc.codeTtlSeconds,
    tokenHash,
  );
  db.prepare("INSERT INTO tg_codes_sent (tg_hash, sent_at) VALUES (?, ?)").run(tgHash, now());
  db.prepare("DELETE FROM tg_codes_sent WHERE sent_at < ?").run(hourAgo - 3600);
  await send(
    m.chat.id,
    `Your AVOQ sign-in code: ${code}\n\nIt expires in 5 minutes. Type it on the AVOQ page you came from.\nNever share it with anyone. AVOQ will never ask you for it.`,
  );
  return "code";
}

/** Step 3 (page side): checks the code typed for a start token. Returns the Telegram identity hash; single use. */
export function verifyTelegramLogin(token: string, code: string): string {
  if (!TOKEN_RE.test(token)) throw new TelegramLoginError("This sign-in has expired. Start again.");
  const tokenHash = mac("tg-start", token);
  const row = db.prepare("SELECT tg_hash, code_hash, code_expires_at, attempts FROM tg_logins WHERE token_hash = ?").get(tokenHash) as
    | { tg_hash: string | null; code_hash: string | null; code_expires_at: number | null; attempts: number }
    | undefined;
  if (!row) throw new TelegramLoginError("This sign-in has expired. Start again.");
  if (!row.code_hash || !row.tg_hash) throw new TelegramLoginError("Open the Telegram link first: the bot sends you the code.");
  if ((row.code_expires_at ?? 0) < now()) {
    db.prepare("DELETE FROM tg_logins WHERE token_hash = ?").run(tokenHash);
    throw new TelegramLoginError("Code expired. Start again.");
  }
  if (row.attempts >= tc.maxAttempts) {
    db.prepare("DELETE FROM tg_logins WHERE token_hash = ?").run(tokenHash);
    throw new TelegramLoginError("Too many wrong attempts. Start again.");
  }
  const want = Buffer.from(row.code_hash);
  const got = Buffer.from(/^\d{6}$/.test(code) ? mac("tg-code", code) : "x".repeat(want.length));
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    db.prepare("UPDATE tg_logins SET attempts = attempts + 1 WHERE token_hash = ?").run(tokenHash);
    throw new TelegramLoginError("Wrong code.");
  }
  // Consume atomically: only the request whose DELETE removed this exact code row signs in.
  const used = db.prepare("DELETE FROM tg_logins WHERE token_hash = ? AND code_hash = ?").run(tokenHash, row.code_hash);
  if (used.changes !== 1) throw new TelegramLoginError("This sign-in has expired. Start again.");
  return row.tg_hash;
}

/**
 * Development only, without a real bot: plays the bot's part for a start token and returns the code it would send,
 * so the whole flow can be clicked through locally (the page shows the code, like the console SMS transport).
 */
export async function devBotCode(token: string, fakeTelegramUserId = 700_000_000 + randomInt(0, 99_999_999)): Promise<string | undefined> {
  if (!config.devMode || tc.botToken) return undefined;
  let text = "";
  await handleTelegramUpdate(
    { update_id: 0, message: { text: `/start ${token}`, chat: { id: fakeTelegramUserId, type: "private" }, from: { id: fakeTelegramUserId } } },
    async (_chat, t) => void (text = t),
  );
  return /code: (\d{6})/.exec(text)?.[1];
}

/** Erasure: what a deleted account leaves behind in the bot tables (only hashes keyed by the Telegram identity). */
export function forgetTelegramUser(tgHash: string): void {
  db.prepare("DELETE FROM tg_codes_sent WHERE tg_hash = ?").run(tgHash);
  db.prepare("DELETE FROM tg_logins WHERE tg_hash = ?").run(tgHash);
}

// ---------------------------------------------------------------- the bot loop (long polling, no webhook)

const API = (method: string) => `https://api.telegram.org/bot${tc.botToken}/${method}`;

async function sendMessage(chatId: number, text: string): Promise<void> {
  const r = await fetch(API("sendMessage"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  if (!r.ok) throw new Error(`telegram sendMessage ${r.status}`);
}

let running = false;

/** Starts polling when a real bot token is configured. The update offset survives restarts (sync_state). */
export function startTelegramLoginBot(): void {
  if (running || !tc.botToken || !tc.botUsername) {
    if (!tc.botToken) console.log(`[tg-login] bot polling off (no TELEGRAM_LOGIN_BOT_TOKEN)${config.devMode ? "; dev mode shows the code on the page" : ""}`);
    return;
  }
  running = true;
  const getOffset = () => Number((db.prepare("SELECT value FROM sync_state WHERE key = 'tg_login_offset'").get() as { value: string } | undefined)?.value ?? "0");
  const setOffset = (v: number) =>
    db.prepare("INSERT INTO sync_state (key, value) VALUES ('tg_login_offset', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(v));
  let backoff = 1000;
  const loop = async () => {
    for (;;) {
      try {
        const r = await fetch(API("getUpdates"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ offset: getOffset(), timeout: 30, allowed_updates: ["message"] }),
          signal: AbortSignal.timeout(40_000),
        });
        if (!r.ok) throw new Error(`getUpdates ${r.status}`); // 409 = a webhook is set or another poller runs
        const j = (await r.json()) as { ok: boolean; result: TgUpdate[] };
        for (const u of j.result ?? []) {
          setOffset(u.update_id + 1); // before handling: one bad update must not block the queue forever
          try {
            const what = await handleTelegramUpdate(u, sendMessage);
            if (what !== "ignored") console.log(`[tg-login] update ${what}`);
          } catch (e) {
            console.error("[tg-login] update failed", (e as Error).message);
          }
        }
        backoff = 1000;
      } catch (e) {
        console.error("[tg-login] poll failed", (e as Error).message);
        await new Promise((res) => setTimeout(res, backoff));
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
  };
  console.log(`[tg-login] polling as @${tc.botUsername}`);
  void loop();
}
