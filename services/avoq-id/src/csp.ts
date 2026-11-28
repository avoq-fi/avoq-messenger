import { randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

/** The only third party a page of ours may load: the Cloudflare Turnstile check on the code request form. */
const TURNSTILE = "https://challenges.cloudflare.com";

/**
 * Default Content-Security-Policy for every HTML page of the service. Scripts run only from our origin, from Turnstile,
 * or inline with the per-response nonce, so anything injected on the way (an edge analytics beacon, a stray inline
 * script) is refused. Styles stay inline-friendly: the pages carry their own <style> block and style attributes.
 * form-action is left out on purpose: the sign-in form ends in an OIDC redirect chain to the apps, which form-action
 * would cut in some browsers.
 */
export function cspPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' ${TURNSTILE}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    `frame-src 'self' ${TURNSTILE}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** Gives every script tag of an HTML document the nonce. Pages escape user text, so a literal "<script" is always ours. */
export function addNonce(html: string, nonce: string): string {
  return html.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
}

/**
 * Express middleware: for HTML documents sent with res.send, adds the nonce to their scripts and sets the default CSP.
 * Routes that set their own policy first (the markets widget, the number card) keep theirs untouched.
 */
export function contentSecurityPolicy() {
  return (_req: Request, res: Response, next: NextFunction) => {
    const send = res.send.bind(res);
    res.send = ((body?: unknown) => {
      if (typeof body === "string" && !res.getHeader("content-security-policy") && /^\s*<!doctype html/i.test(body)) {
        const nonce = randomBytes(16).toString("base64");
        res.setHeader("content-security-policy", cspPolicy(nonce));
        return send(addNonce(body, nonce));
      }
      return send(body as never);
    }) as Response["send"];
    next();
  };
}
