import type { Request, Response, NextFunction } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";

/** Fixed-window per-IP limiter for the whole service; a tighter limit guards the SMS and wallet endpoints. */
export function rateLimit(opts: { windowSeconds: number; max: number; key?: (req: Request) => string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of hits) if (v.resetAt < t) hits.delete(k);
  }, 60_000).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = opts.key ? opts.key(req) : (req.ip ?? "unknown");
    const t = Date.now();
    let h = hits.get(key);
    if (!h || h.resetAt < t) {
      h = { count: 0, resetAt: t + opts.windowSeconds * 1000 };
      hits.set(key, h);
    }
    h.count++;
    if (h.count > opts.max) {
      res.setHeader("retry-after", String(Math.ceil((h.resetAt - t) / 1000)));
      // the code boxes ask for JSON and show the message in place; `restart` ends the attempt instead of retrying
      if ((req.get("accept") ?? "").startsWith("application/json")) {
        return res.status(429).json({ error: "Too many attempts. Please wait a while and try again.", restart: true });
      }
      return res.status(429).type("text").send("Too many requests");
    }
    next();
  };
}

/** State-changing requests to the login and portal must come from our own origin (defence in depth on top of SameSite cookies). */
/**
 * POSTs must come from our own pages. Proof, in this order:
 *   1. an Origin header with a real origin: it must be ours;
 *   2. Fetch Metadata (Sec-Fetch-Site), which browsers set and page scripts cannot: it must say same-origin.
 *      Needed because the proxy sends Referrer-Policy: no-referrer, and under that policy Chrome submits a form with
 *      "Origin: null" and no Referer even on our own page;
 *   3. a Referer from our origin (older browsers without Fetch Metadata).
 * Anything else, including "Origin: null" without same-origin metadata, is refused.
 */
export function sameOriginOnly(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD") return next();
  const allowed = new URL(config.issuer).origin;
  const alsoLocal = config.devMode ? allowed.replace("localhost", "127.0.0.1") : "";
  const ours = (o: string | undefined) => !!o && (o === allowed || o === alsoLocal);
  const origin = req.get("origin");
  const site = req.get("sec-fetch-site");
  if (origin && origin !== "null") return ours(origin) ? next() : refuse(res);
  if (site) return site === "same-origin" ? next() : refuse(res);
  let refOrigin: string | undefined;
  try {
    refOrigin = req.get("referer") ? new URL(req.get("referer") as string).origin : undefined;
  } catch {
    refOrigin = undefined;
  }
  return ours(refOrigin) ? next() : refuse(res);
}

function refuse(res: Response) {
  res.status(403).json({ error: "cross-origin request refused" });
}

/** Signed, expiring value for a cookie (used for the half-finished login that still needs a username). */
export function signValue(value: string, ttlSeconds: number): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body = `${value}.${exp}`;
  const mac = createHmac("sha256", config.secrets.sessionKey).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function readSignedValue(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parts = raw.split(".");
  if (parts.length !== 3) return undefined;
  const [value, exp, mac] = parts;
  const want = createHmac("sha256", config.secrets.sessionKey).update(`${value}.${exp}`).digest("base64url");
  if (mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return undefined;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return undefined;
  return value;
}
