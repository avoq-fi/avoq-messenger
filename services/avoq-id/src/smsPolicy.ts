/**
 * Cost and abuse policy around sign-in codes (public beta).
 *
 * - Allowed countries: `SMS_ALLOWED_COUNTRIES` = comma-separated ISO 3166-1 alpha-2 codes (empty = every country).
 *   Mapped to E.164 calling codes below; the longest matching prefix decides (so +1 and +1242 are distinct).
 * - Hard daily budget: `SMS_DAILY_BUDGET_CENTS` (0 = unlimited) with `SMS_COST_CENTS` per attempt (default 1 =
 *   Telegram Gateway list price per delivered code; attempts are counted, refunds are not, so the budget is conservative).
 *   The counter lives in `sms_daily` (UTC day), independent of the short-lived `sms_sends` rows.
 * - Global throughput: `SMS_GLOBAL_PER_MINUTE` (default 60) across all users, so a flood cannot burn the budget in seconds.
 * - Cloudflare Turnstile: `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET`. Unset = no challenge (local development).
 *   `TURNSTILE_SECRET=stub` accepts only the token "stub-ok" without any network call (automated local tests).
 *   Keys belong to the project's Cloudflare account and are set on the host, never in git.
 */
import { db, now } from "./db.js";

db.exec(`
CREATE TABLE IF NOT EXISTS sms_daily (
  day TEXT PRIMARY KEY,           -- UTC YYYY-MM-DD
  attempts INTEGER NOT NULL
);
`);

export const smsPolicy = {
  allowedCountries: (process.env.SMS_ALLOWED_COUNTRIES ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean),
  dailyBudgetCents: Number(process.env.SMS_DAILY_BUDGET_CENTS ?? "0"),
  costCents: Number(process.env.SMS_COST_CENTS ?? "1"),
  globalPerMinute: Number(process.env.SMS_GLOBAL_PER_MINUTE ?? "60"),
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY ?? "",
  turnstileSecret: process.env.TURNSTILE_SECRET ?? "",
};

/** ISO 3166-1 alpha-2 -> E.164 calling code(s). NANP members share +1 and are told apart by area prefix. */
export const CALLING_CODES: Record<string, string[]> = {
  US: ["1"], CA: ["1"], PR: ["1787", "1939"], BS: ["1242"], BB: ["1246"], JM: ["1876"], TT: ["1868"], DO: ["1809", "1829", "1849"],
  GB: ["44"], IE: ["353"], FR: ["33"], DE: ["49"], AT: ["43"], CH: ["41"], LI: ["423"], NL: ["31"], BE: ["32"], LU: ["352"],
  ES: ["34"], PT: ["351"], IT: ["39"], MT: ["356"], GR: ["30"], CY: ["357"], DK: ["45"], SE: ["46"], NO: ["47"], FI: ["358"],
  IS: ["354"], EE: ["372"], LV: ["371"], LT: ["370"], PL: ["48"], CZ: ["420"], SK: ["421"], HU: ["36"], SI: ["386"],
  HR: ["385"], BA: ["387"], RS: ["381"], ME: ["382"], MK: ["389"], AL: ["355"], XK: ["383"], RO: ["40"], BG: ["359"],
  MD: ["373"], UA: ["380"], GE: ["995"], AM: ["374"], AZ: ["994"], TR: ["90"], IL: ["972"], AE: ["971"], SA: ["966"],
  QA: ["974"], KW: ["965"], BH: ["973"], OM: ["968"], JO: ["962"], EG: ["20"], MA: ["212"], TN: ["216"], ZA: ["27"],
  NG: ["234"], KE: ["254"], GH: ["233"], IN: ["91"], PK: ["92"], BD: ["880"], LK: ["94"], NP: ["977"], SG: ["65"],
  MY: ["60"], TH: ["66"], VN: ["84"], PH: ["63"], ID: ["62"], JP: ["81"], KR: ["82"], TW: ["886"], HK: ["852"],
  AU: ["61"], NZ: ["64"], MX: ["52"], BR: ["55"], AR: ["54"], CL: ["56"], CO: ["57"], PE: ["51"], UY: ["598"],
  KZ: ["7"], RU: ["7"], BY: ["375"],
};

/** Returns the ISO code of the number's country, or null when unknown. Longest prefix wins. */
export function countryOf(e164: string): string | null {
  const digits = e164.replace(/^\+/, "");
  let best: { iso: string; len: number } | null = null;
  for (const [iso, codes] of Object.entries(CALLING_CODES)) {
    for (const c of codes) {
      if (digits.startsWith(c) && (!best || c.length > best.len)) best = { iso, len: c.length };
    }
  }
  return best?.iso ?? null;
}

export function countryAllowed(e164: string): boolean {
  if (smsPolicy.allowedCountries.length === 0) return true;
  const iso = countryOf(e164);
  if (!iso) return false;
  // +1 is shared: when any NANP member is allowed, "US" or "CA" in the list covers plain +1 numbers
  return smsPolicy.allowedCountries.includes(iso);
}

const today = () => new Date().toISOString().slice(0, 10);

export function attemptsToday(): number {
  const r = db.prepare("SELECT attempts FROM sms_daily WHERE day = ?").get(today()) as { attempts: number } | undefined;
  return r?.attempts ?? 0;
}

export function spentTodayCents(): number {
  return attemptsToday() * smsPolicy.costCents;
}

/** True when one more attempt still fits in today's budget. */
export function budgetAllows(): boolean {
  if (smsPolicy.dailyBudgetCents <= 0) return true;
  return spentTodayCents() + smsPolicy.costCents <= smsPolicy.dailyBudgetCents;
}

export function recordAttempt(): void {
  db.prepare("INSERT INTO sms_daily (day, attempts) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET attempts = attempts + 1").run(today());
}

// global sliding minute window (in memory; the service is a single process)
const minuteStamps: number[] = [];
export function globalRateAllows(): boolean {
  const t = now();
  while (minuteStamps.length && minuteStamps[0] <= t - 60) minuteStamps.shift();
  if (minuteStamps.length >= smsPolicy.globalPerMinute) return false;
  minuteStamps.push(t);
  return true;
}

/** /24 (IPv4) or /48 (IPv6) network key for the per-network limiter. */
export function networkKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  const v4 = ip.match(/^(?:::ffff:)?(\d+\.\d+\.\d+)\.\d+$/);
  if (v4) return v4[1] + ".0/24";
  const parts = ip.split(":");
  return parts.slice(0, 3).join(":") + "::/48";
}

export const turnstileEnabled = () => smsPolicy.turnstileSiteKey !== "" && smsPolicy.turnstileSecret !== "";

/** Verifies a Turnstile token server-side. Never throws on network trouble: a failed check is a failed check. */
export async function verifyTurnstile(token: string | undefined, ip: string | undefined): Promise<boolean> {
  if (!turnstileEnabled()) return true;
  if (!token) return false;
  if (smsPolicy.turnstileSecret === "stub") return token === "stub-ok";
  try {
    const body = new URLSearchParams({ secret: smsPolicy.turnstileSecret, response: token });
    if (ip) body.set("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(8000),
    });
    const j = (await r.json()) as { success?: boolean };
    return j.success === true;
  } catch {
    return false;
  }
}

/** HTML for the phone form: the widget renders only when keys are configured. */
export function turnstileWidgetHtml(): string {
  if (!turnstileEnabled()) return "";
  if (smsPolicy.turnstileSecret === "stub") return `<input type="hidden" name="cf-turnstile-response" value="stub-ok">`;
  return `<div class="cf-turnstile" data-sitekey="${smsPolicy.turnstileSiteKey}" data-theme="dark" style="margin-top:12px"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
}
