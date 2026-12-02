import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import express from "express";
import cookieParser from "cookie-parser";
import { portalRoutes } from "../src/routes/portal.js";
import { config } from "../src/config.js";
import { createSession, createUser, db, setUsername, userExists } from "../src/db.js";

const cookieFor = (sid: string) => `avoq_portal=${sid}.${createHmac("sha256", config.secrets.sessionKey).update(sid).digest("base64url")}`;
const nowSec = () => Math.floor(Date.now() / 1000);

async function serve(fn: (base: string) => Promise<void>) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(cookieParser());
  app.use(portalRoutes());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    server.close();
  }
}

function signedInUser(ageSeconds: number, ttl = 30 * 60): { userId: string; sid: string } {
  const userId = createUser();
  setUsername(userId, `portal${Math.floor(Math.random() * 1e9)}`);
  const sid = createSession(userId, ttl);
  // a session that started `ageSeconds` ago
  db.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").run(nowSec() + ttl - ageSeconds, sid);
  return { userId, sid };
}

test("portal session: 30 minutes at most, older long sessions are no longer accepted", async () => {
  await serve(async (base) => {
    const fresh = signedInUser(60);
    const ok = await fetch(`${base}/portal`, { headers: { cookie: cookieFor(fresh.sid) }, redirect: "manual" });
    assert.equal(ok.status, 200);

    // a 7-day session made before the change
    const legacy = signedInUser(60, 7 * 24 * 3600);
    const old = await fetch(`${base}/portal`, { headers: { cookie: cookieFor(legacy.sid) }, redirect: "manual" });
    assert.equal(old.status, 302);
    assert.equal(old.headers.get("location"), "/portal/login");

    // a 30-minute session that ran out
    const expired = signedInUser(31 * 60);
    const gone = await fetch(`${base}/portal`, { headers: { cookie: cookieFor(expired.sid) }, redirect: "manual" });
    assert.equal(gone.status, 302);
  });
});

test("portal session: deleting the account needs a sign-in from the last ten minutes", async () => {
  await serve(async (base) => {
    const stale = signedInUser(15 * 60);
    const refused = await fetch(`${base}/portal/account/delete`, {
      method: "POST",
      headers: { cookie: cookieFor(stale.sid), "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=DELETE",
      redirect: "manual",
    });
    assert.equal(refused.status, 302);
    assert.equal(refused.headers.get("location"), "/portal/login");
    assert.equal(userExists(stale.userId), true, "nothing was deleted");
    assert.match(refused.headers.get("set-cookie") ?? "", /avoq_portal=;/, "the stale sign-in is dropped");

    const fresh = signedInUser(2 * 60);
    const done = await fetch(`${base}/portal/account/delete`, {
      method: "POST",
      headers: { cookie: cookieFor(fresh.sid), "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=DELETE",
      redirect: "manual",
    });
    assert.equal(done.status, 200);
    assert.equal(userExists(fresh.userId), false);
  });
});

test("portal session: linking a wallet needs a fresh sign-in too (JSON gets 401)", async () => {
  await serve(async (base) => {
    const stale = signedInUser(15 * 60);
    const r = await fetch(`${base}/portal/wallet/verify`, {
      method: "POST",
      headers: { cookie: cookieFor(stale.sid), "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ message: "x", signature: "0x" }),
    });
    assert.equal(r.status, 401);
  });
});

test("trust proxy: only the local reverse proxy may set the client address", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /app\.set\("trust proxy", "loopback"\)/);
  assert.ok(!/app\.set\("trust proxy", true\)/.test(src));
});
