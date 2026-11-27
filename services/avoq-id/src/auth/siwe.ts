import { createSiweMessage, generateSiweNonce, parseSiweMessage } from "viem/siwe";
import { config } from "../config.js";
import { db, now } from "../db.js";
import { publicClient } from "../chain.js";

export class SiweError extends Error {}

/** Issue a nonce and the exact message the wallet must sign. */
export function newSiweMessage(address: `0x${string}`, purpose: string): { message: string; nonce: string } {
  db.prepare("DELETE FROM siwe_nonces WHERE expires_at < ?").run(now());
  const nonce = generateSiweNonce();
  db.prepare("INSERT INTO siwe_nonces (nonce, expires_at) VALUES (?, ?)").run(nonce, now() + config.siwe.nonceTtlSeconds);
  const message = createSiweMessage({
    address,
    chainId: config.chain.chainId,
    domain: config.siwe.domain,
    nonce,
    uri: `${config.issuer}/${purpose}`,
    version: "1",
    statement: config.siwe.statement,
    issuedAt: new Date(),
    expirationTime: new Date(Date.now() + config.siwe.nonceTtlSeconds * 1000),
  });
  return { message, nonce };
}

/** Verify a signed SIWE message. Returns the lowercase address. Nonce is single use. Supports ERC-1271 wallets. */
export async function verifySiwe(message: string, signature: `0x${string}`, purpose: string): Promise<string> {
  const parsed = parseSiweMessage(message);
  if (!parsed.address || !parsed.nonce) throw new SiweError("Malformed sign-in message.");
  if (parsed.domain !== config.siwe.domain) throw new SiweError("Sign-in message is for a different site.");
  if (parsed.uri !== `${config.issuer}/${purpose}`) throw new SiweError("Sign-in message is for a different action.");
  if (parsed.chainId !== config.chain.chainId) throw new SiweError("Wrong network in the sign-in message.");
  const used = db.prepare("DELETE FROM siwe_nonces WHERE nonce = ? AND expires_at >= ?").run(parsed.nonce, now());
  if (used.changes !== 1) throw new SiweError("Sign-in message expired. Try again.");
  const ok = await publicClient.verifySiweMessage({ message, signature });
  if (!ok) throw new SiweError("Signature does not match the wallet.");
  return parsed.address.toLowerCase();
}
