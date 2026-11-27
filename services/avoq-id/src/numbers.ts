import { randomInt } from "node:crypto";

/** Mirror of the NumberClass library of the AvoqNumbers contract. The contract is the source of truth; this is for fast local checks. */
export const PREFIX = 696n;
export const NATIONAL_MOD = 100_000_000n;
export const MIN_ID = PREFIX * NATIONAL_MOD; // 69600000000
export const MAX_ID = MIN_ID + NATIONAL_MOD - 1n;

export function isValidId(id: bigint): boolean {
  return id >= MIN_ID && id <= MAX_ID;
}

export function parseNumber(input: string): bigint | null {
  const s = input.replace(/[\s+()-]/g, "");
  if (!/^\d{11}$/.test(s)) return null;
  const id = BigInt(s);
  return isValidId(id) ? id : null;
}

export function format(id: bigint): string {
  const s = id.toString();
  return `+${s.slice(0, 3)} ${s.slice(3, 7)} ${s.slice(7)}`;
}

export function randomNational(): number {
  return randomInt(0, 100_000_000);
}

/** national: 0..99,999,999 */
export function isPremium(national: number): boolean {
  if (national < 10_000) return true;
  const d = String(national).padStart(8, "0").split("").map(Number);
  if (d[4] === d[5] && d[5] === d[6] && d[6] === d[7]) return true;
  if (new Set(d).size <= 2) return true;
  if (d[0] === d[7] && d[1] === d[6] && d[2] === d[5] && d[3] === d[4]) return true;
  let asc = true, desc = true;
  for (let i = 1; i < 8; i++) {
    if (d[i] !== d[i - 1] + 1) asc = false;
    if (d[i] + 1 !== d[i - 1]) desc = false;
  }
  if (asc || desc) return true;
  if (d[2] === d[3] && d[4] === d[5] && d[6] === d[7]) return true;
  // repeated half ABCD ABCD (same as the contract's P7)
  if (d[0] === d[4] && d[1] === d[5] && d[2] === d[6] && d[3] === d[7]) return true;
  return false;
}

export function isPremiumId(id: bigint): boolean {
  return isPremium(Number(id - MIN_ID));
}
