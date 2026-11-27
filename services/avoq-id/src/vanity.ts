/**
 * T9 / E.161 vanity words for +696 numbers.
 *
 * Letters map to the digits of a standard phone keypad (ABC=2, DEF=3, GHI=4, JKL=5, MNO=6, PQRS=7, TUV=8, WXYZ=9).
 * The canonical, unique key is always the 11-digit number; words are an input convenience and an optional display
 * label (several words can map to the same number, so a word is never a key).
 */
import { MIN_ID, NATIONAL_MOD, PREFIX, format, isValidId } from "./numbers.js";

const KEYPAD: Record<string, string> = {
  A: "2", B: "2", C: "2", D: "3", E: "3", F: "3", G: "4", H: "4", I: "4", J: "5", K: "5", L: "5",
  M: "6", N: "6", O: "6", P: "7", Q: "7", R: "7", S: "7", T: "8", U: "8", V: "8", W: "9", X: "9", Y: "9", Z: "9",
};

/** "INFINITY" -> "46346489"; digits pass through; anything else -> null. */
export function lettersToDigits(word: string): string | null {
  let out = "";
  for (const ch of word.toUpperCase()) {
    if (/[0-9]/.test(ch)) out += ch;
    else if (KEYPAD[ch]) out += KEYPAD[ch];
    else return null;
  }
  return out;
}

export type VanityParse = { id: bigint; national: string; word: string | null };

/**
 * Accepts what a user may type for a +696 number: "+696 4634 6489", "69646346489", "INFINITY", "AVOQ2026",
 * "+696 INFINITY", "696-AVOQ-2026". Letters are translated keypad-style; the national part must end up as 8 digits.
 */
export function parseVanityInput(input: string): VanityParse | null {
  let s = input.trim().toUpperCase().replace(/[\s().-]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("00" + PREFIX.toString())) s = s.slice(2);
  if (s.startsWith(PREFIX.toString()) && s.length === 11) s = s.slice(3);
  if (s.length !== 8 || !/^[A-Z0-9]{8}$/.test(s)) return null;
  const national = lettersToDigits(s);
  if (!national) return null;
  const id = MIN_ID + BigInt(national);
  if (!isValidId(id)) return null;
  const word = /[A-Z]/.test(s) ? s : null;
  return { id, national, word };
}

/** A label is valid for a number when it is 8 keypad characters that map exactly onto the national digits. */
export function isValidLabel(label: string): boolean {
  return /^[A-Z0-9]{8}$/.test(label) && /[A-Z]/.test(label);
}

export function labelMatches(label: string, id: bigint): boolean {
  if (!isValidLabel(label)) return false;
  const national = ((id - MIN_ID) % NATIONAL_MOD).toString().padStart(8, "0");
  return lettersToDigits(label) === national;
}

/** Display form: "+696 4634 6489 · INFINITY" */
export function formatWithLabel(id: bigint, label?: string | null): string {
  return label ? `${format(id)} · ${label}` : format(id);
}

/**
 * Holder mark shown in front of a +696 display name in the messenger ("✦ +696 4634 6489 · INFINITY").
 * Display names are set only by Avoq ID (Tuwunel `lock_displayname`), and usernames cannot contain the mark
 * or start with 696, so the mark is a reliable visual difference between holders and @username accounts
 * on every client without client patches. Digit-based directory search ignores it.
 */
export const HOLDER_MARK = "\u2726";
export function holderDisplayName(id: bigint, label?: string | null): string {
  return `${HOLDER_MARK} ${formatWithLabel(id, label)}`;
}

/**
 * Numbers held back for the project. Mirrored on-chain (`AvoqNumbers.reserved`, set by the governor): the contract is
 * what actually blocks them; this list gives instant answers and reasons in the portal.
 */
export const RESERVED: ReadonlyMap<bigint, string> = new Map<bigint, string>([
  [MIN_ID + 46346489n, "INFINITY"], // +696 4634 6489 INFINITY
  [MIN_ID + 28672867n, "AVOQAVOQ"], // +696 2867 2867 AVOQAVOQ
  [MIN_ID + 28670000n, "AVOQ0000"], // +696 2867 0000 AVOQ0000
  [MIN_ID + 28670001n, "AVOQ0001"], // +696 2867 0001 AVOQ0001
  [MIN_ID + 28670696n, "AVOQ0696"], // +696 2867 0696 AVOQ0696
  [MIN_ID + 28672026n, "AVOQ2026"], // +696 2867 2026 AVOQ2026
  [MIN_ID + 28678326n, "AVOQTEAM"], // +696 2867 8326 AVOQTEAM
  [MIN_ID + 28674357n, "AVOQHELP"], // +696 2867 4357 AVOQHELP
  [MIN_ID + 28676397n, "AVOQNEWS"], // +696 2867 6397 AVOQNEWS
  [MIN_ID + 28672428n, "AVOQCHAT"], // +696 2867 2428 AVOQCHAT
  [MIN_ID + 28677233n, "AVOQSAFE"], // +696 2867 7233 AVOQSAFE
  [MIN_ID + 28677277n, "AVOQPASS"], // +696 2867 7277 AVOQPASS
  [MIN_ID + 63342425n, "OFFICIAL"], // +696 6334 2425 OFFICIAL
  [MIN_ID + 73287489n, "SECURITY"], // +696 7328 7489 SECURITY
  [MIN_ID + 77372537n, "PRESALES"], // +696 7737 2537 PRESALES
  [MIN_ID + 78776781n, "SUPPORT1"], // +696 7877 6781 SUPPORT1
  [MIN_ID + 23646000n, "ADMIN000"], // +696 2364 6000 ADMIN000
  [MIN_ID + 87327879n, "TREASURY"], // +696 8732 7879 TREASURY
  [MIN_ID + 36863377n, "FOUNDERS"], // +696 3686 3377 FOUNDERS
  [MIN_ID + 0n, "AVOQ official"], // +696 0000 0000
  [MIN_ID + 1n, "AVOQ official"], // +696 0000 0001
  [MIN_ID + 6960696n, "AVOQ official"], // +696 0696 0696
]);

export function reservedReason(id: bigint): string | null {
  return RESERVED.get(id) ?? null;
}
