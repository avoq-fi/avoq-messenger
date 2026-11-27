/**
 * @username for accounts that hold no +696 number (public beta and beyond).
 *
 * Rules: unique, 3 to 20 characters of [a-z0-9_], at least two letters, no run of more
 * than four digits (nothing that reads like a phone number), never starting with 696 in any spelling, and a
 * block list against impersonation of the project and its staff, matched after leet/underscore normalisation: official
 * words alone or with up to 4 extra characters, avoq/voq alone, and avoq/voq combined with any risky word anywhere.
 * The username is display only: the Matrix id stays the opaque `u_<hex>` subject, exactly like +696 numbers.
 */
import { lettersToDigits } from "./vanity.js";

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

/** Official and staff words: blocked alone and as the core of a short name (word + up to 4 characters), after folding. */
export const BLOCKED_WORDS = [
  "admin", "administrator", "root", "sysadmin", "owner", "founder", "ceo", "cto",
  "support", "helpdesk", "help", "staff", "team", "official", "mod", "moderator", "moderation",
  "security", "abuse", "verify", "verified", "verification", "billing", "payment", "payments", "wallet",
  "presale", "treasury", "governor", "allocator", "system", "service", "noreply", "notification", "notifications",
  "matrix", "element", "tuwunel", "server", "homeserver", "bot", "number", "numbers",
];

/** The project's own names: never alone. Fan names like avoqfan, avoqholder, avoqwhale are fine. */
export const BRAND_WORDS = ["avoq", "voq"];

/**
 * A brand word anywhere in the name together with any of these anywhere is blocked: this is how
 * scammers build "official" names (avoq_support, voqadmn, airdrop_avoq, av0q_refund_desk).
 */
export const BRAND_DANGER_WORDS = [
  "admin", "admn", "support", "supp", "help", "mod", "staff", "team", "official", "presale", "sale", "claim", "airdrop",
  "drop", "refund", "verify", "wallet", "safe", "treasury", "founder", "dev", "sec", "security", "news", "market", "bot",
  "ops", "pay", "desk", "care", "service", "portal", "pass", "id", "app", "chain", "numbers",
];

/** leet and separator folding so "a_v0q", "4dm1n", "supp0rt" hit the block list too. */
export function normalizeForBlocklist(name: string): string {
  return name
    .toLowerCase()
    .replace(/[_.\-]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/8/g, "b")
    .replace(/9/g, "g");
}

export class UsernameError extends Error {}

/** Returns the canonical (lower-case) username or throws UsernameError with a message for the user. */
export function validateUsername(input: string): string {
  const name = input.trim().toLowerCase();
  if (name.length < USERNAME_MIN || name.length > USERNAME_MAX) throw new UsernameError(`A username has ${USERNAME_MIN} to ${USERNAME_MAX} characters.`);
  if (!/^[a-z0-9_]+$/.test(name)) throw new UsernameError("Only letters a-z, digits and underscore.");
  if (/^_|_$|__/.test(name)) throw new UsernameError("Underscore cannot start, end or repeat.");
  if ((name.match(/[a-z]/g) ?? []).length < 2) throw new UsernameError("At least two letters.");
  if (/\d{5,}/.test(name)) throw new UsernameError("No more than four digits in a row.");
  if (/^696/.test(name)) throw new UsernameError("Usernames cannot start with 696.");
  // keypad reading: a name whose letters spell 696xxxxxxxx would look like a number in the directory
  const digits = lettersToDigits(name.replace(/_/g, "").toUpperCase());
  if (digits && /^696\d{8}/.test(digits)) throw new UsernameError("That spells a +696 number on a keypad; pick another.");
  const folded = normalizeForBlocklist(name);
  if (BRAND_WORDS.includes(folded)) throw new UsernameError("This username is reserved.");
  // avoq with only digits or a letter or two around it (avoq2026, avoq_1, xavoq) reads like a project account
  if (BRAND_WORDS.some((b) => name.replace(/[_.\-]/g, "").replace(/0/g, "o").includes(b) || folded.includes(b)) &&
      (name.replace(/[_.\-]/g, "").replace(/[0-9]/g, (d) => (d === "0" ? "o" : d)).replace(/avoq|av0q|voq/g, "").replace(/[^a-z]/g, "").length < 3)) {
    throw new UsernameError("This username is reserved.");
  }
  if (BRAND_WORDS.some((b) => folded.includes(b)) && BRAND_DANGER_WORDS.some((w) => folded.replace(/avoq|voq/g, " ").includes(w))) {
    throw new UsernameError("Names that combine AVOQ with words like support, admin or airdrop are reserved, to protect everyone from impostors.");
  }
  for (const w of BLOCKED_WORDS) {
    if (folded === w || folded.startsWith(w) && folded.length - w.length <= 4 || folded.endsWith(w) && folded.length - w.length <= 4) {
      throw new UsernameError("This username is reserved.");
    }
  }
  return name;
}

export function displayUsername(name: string): string {
  return `@${name}`;
}
