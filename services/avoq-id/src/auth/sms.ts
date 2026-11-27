import { randomInt } from "node:crypto";
import { config } from "../config.js";
import { db, hashCode, hashPhone, now } from "../db.js";
import { TelegramGatewaySms, TwilioSms } from "./smsProviders.js";
import { budgetAllows, countryAllowed, globalRateAllows, recordAttempt } from "../smsPolicy.js";

export interface SmsProvider {
  send(e164: string, text: string): Promise<void>;
}

/** Development transport: prints the code to the server log; nothing leaves the machine. */
class ConsoleSms implements SmsProvider {
  async send(e164: string, text: string): Promise<void> {
    console.log(`[sms:console] to ${e164}: ${text}`);
  }
}

function must(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

export function smsProvider(): SmsProvider {
  switch (config.sms.provider) {
    case "console":
      if (!config.devMode) throw new Error("SMS_PROVIDER=console is allowed only with AVOQ_ID_DEV=1");
      return new ConsoleSms();
    case "telegram-gateway":
      return new TelegramGatewaySms(must("TELEGRAM_GATEWAY_TOKEN"));
    case "twilio":
      return new TwilioSms(must("TWILIO_ACCOUNT_SID"), must("TWILIO_AUTH_TOKEN"), must("TWILIO_FROM"));
    case "none":
      throw new Error("SMS_PROVIDER=none: phone sign-in is switched off");
    default:
      throw new Error(`unknown SMS_PROVIDER ${config.sms.provider}`);
  }
}

/** Whether phone codes can actually be delivered here (a provider with credentials, or the console in development). */
export function smsAvailable(): boolean {
  switch (config.sms.provider) {
    case "console":
      return config.devMode;
    case "telegram-gateway":
      return !!process.env.TELEGRAM_GATEWAY_TOKEN;
    case "twilio":
      return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
    default:
      return false;
  }
}

/** Strict E.164: '+' then 8 to 15 digits, first digit 1-9. */
export function normalizePhone(input: string): string | null {
  const s = input.replace(/[\s().-]/g, "");
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
  return s;
}

export class SmsError extends Error {}

export async function startSms(phoneInput: string): Promise<{ phone: string; devCode?: string }> {
  const phone = normalizePhone(phoneInput);
  if (!phone) throw new SmsError("Enter a phone number in international format, like +447700900123.");
  if (!countryAllowed(phone)) throw new SmsError("The beta is not open for phone numbers from this country yet.");
  const ph = hashPhone(phone);
  const hourAgo = now() - 3600;
  const sent = db.prepare("SELECT COUNT(*) c FROM sms_sends WHERE phone_hash = ? AND sent_at > ?").get(ph, hourAgo) as {
    c: number;
  };
  if (sent.c >= config.sms.maxPerPhonePerHour) throw new SmsError("Too many codes requested. Try again later.");
  if (!budgetAllows()) throw new SmsError("Sign-in codes are paused for today (daily limit reached). Please try again tomorrow.");
  if (!globalRateAllows()) throw new SmsError("Too many sign-ins right now. Please try again in a minute.");

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare(
    `INSERT INTO sms_codes (phone_hash, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
     ON CONFLICT(phone_hash) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
  ).run(ph, hashCode(code), now() + config.sms.codeTtlSeconds);
  db.prepare("INSERT INTO sms_sends (phone_hash, sent_at) VALUES (?, ?)").run(ph, now());
  db.prepare("DELETE FROM sms_sends WHERE sent_at < ?").run(hourAgo - 3600);

  recordAttempt();
  await smsProvider().send(phone, `Your AVOQ code is ${code}. It expires in 5 minutes.`);
  return { phone, devCode: config.devMode && config.sms.provider === "console" ? code : undefined };
}

/** Returns the phone hash on success; throws SmsError otherwise. The code is single use. */
export function verifySms(phoneInput: string, code: string): string {
  const phone = normalizePhone(phoneInput);
  if (!phone) throw new SmsError("Invalid phone number.");
  const ph = hashPhone(phone);
  const row = db.prepare("SELECT code_hash, expires_at, attempts FROM sms_codes WHERE phone_hash = ?").get(ph) as
    | { code_hash: string; expires_at: number; attempts: number }
    | undefined;
  if (!row || row.expires_at < now()) throw new SmsError("Code expired. Request a new one.");
  if (row.attempts >= config.sms.maxAttempts) {
    db.prepare("DELETE FROM sms_codes WHERE phone_hash = ?").run(ph);
    throw new SmsError("Too many wrong attempts. Request a new code.");
  }
  if (!/^\d{6}$/.test(code) || hashCode(code) !== row.code_hash) {
    db.prepare("UPDATE sms_codes SET attempts = attempts + 1 WHERE phone_hash = ?").run(ph);
    throw new SmsError("Wrong code.");
  }
  db.prepare("DELETE FROM sms_codes WHERE phone_hash = ?").run(ph);
  return ph;
}
