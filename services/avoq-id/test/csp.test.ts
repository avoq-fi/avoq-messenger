import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { contentSecurityPolicy } from "../src/csp.js";
import { legalRoutes } from "../src/routes/legal.js";
import { page } from "../src/views.js";

async function serve(app: express.Express, fn: (base: string) => Promise<void>) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

function appWithPages() {
  const app = express();
  app.use(contentSecurityPolicy());
  app.get("/page", (_req, res) => res.type("html").send(page("T", "<p>x</p>", "console.log(1)")));
  app.get("/own", (_req, res) => res.set("content-security-policy", "default-src 'none'").type("html").send(page("T", "<p>x</p>", "1")));
  app.get("/json", (_req, res) => res.json({ ok: true }));
  app.use(legalRoutes());
  return app;
}

test("CSP: HTML pages get a nonce policy with only self and Turnstile, every script tag carries the nonce", async () => {
  await serve(appWithPages(), async (base) => {
    const r = await fetch(`${base}/page`);
    const csp = r.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
    assert.ok(nonce, "policy has a nonce");
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self' 'nonce-[^']+' https:\/\/challenges\.cloudflare\.com;/);
    assert.match(csp, /frame-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(!/unsafe-inline'[^;]*;/.test(csp.split("; ").find((d) => d.startsWith("script-src")) + ";"), "no unsafe-inline for scripts");
    assert.ok(!/cloudflareinsights|unsafe-eval/.test(csp), "no analytics beacon, no eval");
    const html = await r.text();
    const tags = html.match(/<script[^>]*>/g) ?? [];
    assert.ok(tags.length > 0);
    for (const t of tags) assert.ok(t.includes(`nonce="${nonce}"`), t);
    const again = (await fetch(`${base}/page`)).headers.get("content-security-policy");
    assert.notEqual(again, csp, "a fresh nonce per response");
  });
});

test("CSP: a route's own policy wins, non-HTML responses get none", async () => {
  await serve(appWithPages(), async (base) => {
    assert.equal((await fetch(`${base}/own`)).headers.get("content-security-policy"), "default-src 'none'");
    assert.equal((await fetch(`${base}/json`)).headers.get("content-security-policy"), null);
  });
});

test("privacy and beta pages: Telegram bot sign-in only, no phone sign-in wording, Wave 1 Private Beta title", async () => {
  await serve(appWithPages(), async (base) => {
    const privacy = await (await fetch(`${base}/privacy`)).text();
    assert.ok(!/if you sign in by phone|phone or Telegram hash|Telegram Gateway/i.test(privacy), "no phone sign-in wording");
    assert.match(privacy, /keyed hash \(HMAC-SHA256\) of your Telegram user ID/);
    assert.match(privacy, /@AvoqIdBot/);
    const beta = await (await fetch(`${base}/beta`)).text();
    assert.match(beta, /<h1>AVOQ Wave 1 Private Beta<\/h1>/);
    assert.ok(!/public beta/i.test(beta));
  });
});
