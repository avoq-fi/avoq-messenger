import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import { buildProvider, freshLoginRequired } from "../src/oidc.js";
import { interactionRoutes } from "../src/routes/interaction.js";
import { portalRoutes } from "../src/routes/portal.js";
import {
  INVALID_INVITE,
  INVALID_INVITE_AT_START,
  INVITE_FAILS,
  TOO_MANY_INVITE_FAILURES,
  beta,
  createInvites,
  inviteStartCheck,
  parseCap,
  recordSignup,
  resetInviteFailures,
  signUp,
  signUpFrom,
} from "../src/beta.js";
import { config } from "../src/config.js";
import { createUser, db, linkIdentity, setUsername } from "../src/db.js";
import { handleTelegramUpdate, hashTelegramUser, startTelegramLogin, type TgUpdate } from "../src/auth/telegramLogin.js";

const accounts = () => (db.prepare("SELECT COUNT(*) c FROM users").get() as { c: number }).c;
const usesLeft = (code: string) => (db.prepare("SELECT uses_left FROM beta_invites WHERE code = ?").get(code) as { uses_left: number }).uses_left;
const form = (o: Record<string, string>, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  body: new URLSearchParams(o).toString(),
});

// ---------------------------------------------------------------- caps from the environment

test("caps: empty means no cap, a whole number is taken, anything else stops the start instead of switching the cap off", () => {
  assert.equal(parseCap("X", undefined), 0);
  assert.equal(parseCap("X", ""), 0);
  assert.equal(parseCap("X", " 500 "), 500);
  assert.equal(parseCap("X", "0"), 0);
  for (const bad of ["5oo", "abc", "-1", "1.5", "1e3", "NaN", "Infinity", "0x10"]) {
    assert.throws(() => parseCap("BETA_MAX_ACCOUNTS", bad), /BETA_MAX_ACCOUNTS must be a whole number/, bad);
  }
});

// ---------------------------------------------------------------- invite use is taken atomically

test("invite: the last use admits exactly one account, the next sign-up is refused and creates nothing", () => {
  const saved = { ...beta };
  try {
    beta.capPerDay = 0;
    beta.maxAccounts = Math.max(1, accounts());
    while (accounts() < beta.maxAccounts) createUser();
    const [code] = createInvites(1, 1, "atomic");

    const first = signUp(code, createUser);
    assert.equal(first.ok, true);
    assert.equal(usesLeft(code), 0);

    const before = accounts();
    let created = 0;
    const second = signUp(code, () => {
      created++;
      return createUser();
    });
    assert.deepEqual(second, { ok: false, reason: INVALID_INVITE });
    assert.equal(created, 0, "no account is made for a refused sign-up");
    assert.equal(accounts(), before);
    assert.equal(usesLeft(code), 0, "never below zero");
  } finally {
    Object.assign(beta, saved);
  }
});

test("invite: a use that another writer took between the check and the write refuses the sign-up and rolls the account back", () => {
  const saved = { ...beta };
  try {
    beta.capPerDay = 0;
    beta.maxAccounts = Math.max(1, accounts());
    while (accounts() < beta.maxAccounts) createUser();
    const [code] = createInvites(1, 1, "race");
    // the other writer: the use disappears after `admit` read it. A trigger plays the second process here.
    db.exec(`CREATE TEMP TRIGGER steal BEFORE UPDATE ON beta_invites WHEN NEW.code = '${code}' AND OLD.uses_left = 1 BEGIN SELECT RAISE(IGNORE); END`);
    try {
      const before = accounts();
      let created = 0;
      const r = signUp(code, () => {
        created++;
        return createUser();
      });
      assert.deepEqual(r, { ok: false, reason: INVALID_INVITE }, "changes !== 1 is a refusal");
      assert.equal(created, 0);
      assert.equal(accounts(), before);
    } finally {
      db.exec("DROP TRIGGER steal");
    }
    // recordSignup, kept for other callers, has the same guard
    db.prepare("UPDATE beta_invites SET uses_left = 0 WHERE code = ?").run(code);
    assert.throws(() => recordSignup(createUser(), code), /not valid or has been used up/);
  } finally {
    Object.assign(beta, saved);
  }
});

test("invite: an account whose creation fails gives the use back", () => {
  const [code] = createInvites(1, 1, "rollback");
  assert.throws(() =>
    signUp(code, () => {
      throw new Error("identity already linked");
    }),
  );
  assert.equal(usesLeft(code), 1);
});

// ---------------------------------------------------------------- wrong codes have their own limit

test("wrong invite codes: five per address, then wrong codes get no answer for the hour; a valid code and an empty field always pass", () => {
  resetInviteFailures();
  const ip = "203.0.113.7";
  const [code] = createInvites(1, 5, "limit");
  assert.equal(inviteStartCheck(code, ip), null, "a valid code costs nothing");
  for (let i = 0; i < INVITE_FAILS.perIp; i++) assert.equal(inviteStartCheck(`AVOQ-GUESS${i}`, ip), INVALID_INVITE_AT_START);
  assert.equal(inviteStartCheck("AVOQ-GUESS99", ip), TOO_MANY_INVITE_FAILURES);
  assert.equal(inviteStartCheck(code, ip), null, "a valid code is never locked out by someone else's guesses on a shared address");
  assert.equal(inviteStartCheck("", ip), null, "existing accounts sign in with an empty field");
  assert.equal(inviteStartCheck(undefined, ip), null);
  // the verify step shares the limit for wrong codes and makes no account; a valid code still signs up
  const before = accounts();
  assert.deepEqual(signUpFrom(ip, "AVOQ-WRONG0000000000", createUser), { ok: false, reason: TOO_MANY_INVITE_FAILURES });
  assert.equal(accounts(), before);
  const ok = signUpFrom(ip, code, createUser);
  assert.equal(ok.ok, true);
  assert.equal(accounts(), before + 1);
  assert.equal(usesLeft(code), 4);
  // another address in another network is not affected
  assert.equal(inviteStartCheck(code, "198.51.100.9"), null);
  resetInviteFailures();
});

test("wrong invite codes: no network-wide lock, other addresses of a busy network keep their own budget", () => {
  resetInviteFailures();
  const [code] = createInvites(1, 1, "cgnat");
  for (let i = 0; i < 40; i++) {
    assert.equal(inviteStartCheck("AVOQ-NOPE0000", `192.0.2.${i + 1}`), INVALID_INVITE_AT_START);
  }
  assert.equal(inviteStartCheck("AVOQ-NOPE0000", "192.0.2.200"), INVALID_INVITE_AT_START, "a new address in the same /24 is not cut off");
  assert.equal(inviteStartCheck(code, "192.0.2.201"), null);
  assert.match(code, /^AVOQ-[0-9A-F]{16}$/, "generated codes carry 64 random bits");
  resetInviteFailures();
});

test("wrong invite codes over HTTP: the start route stops answering valid-or-not after the limit", async () => {
  resetInviteFailures();
  const saved = { ...beta };
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(portalRoutes());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    beta.maxAccounts = accounts() + 100;
    const [code] = createInvites(1, 1, "http-limit");
    for (let i = 0; i < INVITE_FAILS.perIp; i++) {
      const r = await fetch(`${base}/portal/login/telegram/start`, form({ invite: `AVOQ-BAD${i}` }));
      assert.equal(r.status, 400);
      assert.match(await r.text(), /not valid or has been used up/);
    }
    const blocked = await fetch(`${base}/portal/login/telegram/start`, form({ invite: "AVOQ-BAD99" }));
    assert.equal(blocked.status, 400);
    const html = await blocked.text();
    assert.match(html, /Too many invalid invite codes/);
    assert.ok(!html.includes("/telegram/verify"), "no bot step for a wrong code past the limit");
    const valid = await fetch(`${base}/portal/login/telegram/start`, form({ invite: code }));
    assert.equal(valid.status, 200, "a valid code still reaches the bot step");
    assert.match(await valid.text(), /\/telegram\/verify/);
    const empty = await fetch(`${base}/portal/login/telegram/start`, form({ invite: "" }));
    assert.equal(empty.status, 200);
  } finally {
    Object.assign(beta, saved);
    server.close();
    resetInviteFailures();
  }
});

test("phone sign-in: the typed invite survives a wrong code on the plain HTML form", async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(portalRoutes());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const r = await fetch(`${base}/portal/login/sms/verify`, form({ phone: "+447700900123", code: "000000", invite: "AVOQ-KEEPME01" }));
    assert.equal(r.status, 400);
    assert.match(await r.text(), /name="invite" value="AVOQ-KEEPME01"/);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- every authorization request needs a new sign-in

test("fresh login: only the request that just obtained a login passes the check", () => {
  assert.equal(freshLoginRequired({ oidc: {} }), true, "a new request, whatever session the browser holds");
  assert.equal(freshLoginRequired({ oidc: { result: {} } }), true);
  assert.equal(freshLoginRequired({ oidc: { result: { login: { accountId: "u1" } } } }), false);
});

/** A browser: keeps cookies per path like one, follows redirects by hand so every hop can be inspected. */
class Browser {
  private jar: { name: string; value: string; path: string; persistent: boolean }[] = [];
  constructor(private base: string) {}
  private cookieHeader(path: string): string {
    return this.jar.filter((c) => path.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join("; ");
  }
  private store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const path = attrs.find((a) => a.toLowerCase().startsWith("path="))?.slice(5) ?? "/";
      const expires = attrs.find((a) => a.toLowerCase().startsWith("expires="))?.slice(8);
      const persistent = !!expires || attrs.some((a) => a.toLowerCase().startsWith("max-age="));
      this.jar = this.jar.filter((c) => !(c.name === name && c.path === path));
      if (value !== "" && !(expires && new Date(expires).getTime() < Date.now())) this.jar.push({ name, value, path, persistent });
    }
  }
  sessionCookies() {
    return this.jar.filter((c) => c.name.startsWith("_session"));
  }
  async request(pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(pathOrUrl, this.base);
    const res = await fetch(`${this.base}${url.pathname}${url.search}`, {
      ...init,
      redirect: "manual",
      headers: { ...(init.headers as Record<string, string>), cookie: this.cookieHeader(url.pathname) },
    });
    this.store(res);
    return res;
  }
  /** Follows redirects on our own server; stops at a page (200) or at a redirect that leaves it (the client's redirect_uri). */
  async follow(pathOrUrl: string, init: RequestInit = {}): Promise<{ res: Response; leftTo?: URL; path: string }> {
    let res = await this.request(pathOrUrl, init);
    let path = new URL(pathOrUrl, this.base).pathname;
    for (let hop = 0; hop < 10 && res.status >= 300 && res.status < 400; hop++) {
      const to = new URL(res.headers.get("location")!, this.base);
      if (to.origin === new URL(config.tuwunel.redirectUri).origin && to.pathname === new URL(config.tuwunel.redirectUri).pathname) return { res, leftTo: to, path };
      path = to.pathname;
      res = await this.request(`${to.pathname}${to.search}`);
    }
    return { res, path };
  }
}

test("fresh login end to end: a browser that signed in before gets the login page again, never the old account", async () => {
  const provider = buildProvider();
  const app = express();
  app.set("trust proxy", true);
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(interactionRoutes(provider));
  app.use(provider.callback());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const tgUser = 710_000_001;
  const userId = createUser();
  linkIdentity("telegram", hashTelegramUser(tgUser), userId);
  setUsername(userId, `fresh${Date.now() % 1_000_000}`);
  const botCode = async (token: string) => {
    const sent: string[] = [];
    const upd: TgUpdate = { update_id: 1, message: { text: `/start ${token}`, chat: { id: tgUser, type: "private" }, from: { id: tgUser } } };
    await handleTelegramUpdate(upd, async (_c: number, t: string) => void sent.push(t));
    return /code: (\d{6})/.exec(sent.at(-1) ?? "")![1];
  };
  const authUrl = (state: string) =>
    `/auth?${new URLSearchParams({ client_id: config.tuwunel.clientId, response_type: "code", redirect_uri: config.tuwunel.redirectUri, scope: "openid profile", state, nonce: `n-${state}` })}`;
  const sessionsOf = () => (db.prepare("SELECT COUNT(*) c FROM oidc WHERE model = 'Session' AND payload LIKE ?").get(`%"accountId":"${userId}"%`) as { c: number }).c;

  try {
    const browser = new Browser(base);

    // 1. first sign-in: login page, Telegram code, back to the homeserver with a code
    const first = await browser.follow(authUrl("one"));
    assert.equal(first.res.status, 200);
    assert.match(first.path, /^\/interaction\//);
    assert.match(await first.res.text(), /Continue with Telegram/);
    const token = startTelegramLogin().token;
    const done = await browser.follow(`${first.path}/telegram/verify`, form({ token, invite: "", code: await botCode(token) }));
    assert.ok(done.leftTo, "the sign-in ends at the homeserver's callback");
    assert.equal(done.leftTo!.searchParams.get("state"), "one");
    const code = done.leftTo!.searchParams.get("code");
    assert.ok(code);

    // the browser holds no sign-in it could present later: the provider session cookie is not persistent
    assert.ok(browser.sessionCookies().every((c) => !c.persistent), "no remembered session cookie");

    // 2. the same browser (same cookies) starts again, as after a duress wipe of the app: it must be asked to sign in
    const again = await browser.follow(authUrl("two"));
    assert.equal(again.leftTo, undefined, "no code is issued from the old browser session");
    assert.equal(again.res.status, 200);
    assert.match(again.path, /^\/interaction\//);
    const page = await again.res.text();
    assert.match(page, /Continue with Telegram/, "the login page, not a silent sign-in");

    // prompt=none (silent sign-in) is refused as well
    const silent = await browser.follow(`${authUrl("three")}&prompt=none`);
    assert.ok(silent.leftTo, "prompt=none answers at the redirect_uri");
    assert.equal(silent.leftTo!.searchParams.get("code"), null);
    assert.equal(silent.leftTo!.searchParams.get("error"), "login_required");

    // a sign-in tab closed while its user was in Telegram: the next page continues at the code field, and still asks for it
    const started = await browser.follow(`${again.path}/telegram/start`, form({ invite: "" }));
    const startedToken = /name="token" value="([\w-]{24})"/.exec(await started.res.text())![1];
    const resumed = await browser.follow(authUrl("two-b"));
    assert.equal(resumed.leftTo, undefined, "the pending step signs nobody in");
    assert.ok((await resumed.res.text()).includes(`name="token" value="${startedToken}"`), "same start link, code field open");
    const restart = await browser.follow(`${resumed.path}?tab=telegram`);
    assert.match(await restart.res.text(), /Continue with Telegram/, "Start again leaves the pending step");
    // and it stays left: the start link is still valid on the server, but this browser no longer carries it
    const afterRestart = await browser.follow(authUrl("two-b2"));
    assert.match(await afterRestart.res.text(), /Continue with Telegram/, "Start again forgets the pending step");
    const stranger = await new Browser(base).follow(authUrl("two-c"));
    assert.match(await stranger.res.text(), /Continue with Telegram/, "only the browser that started it");
    db.prepare("DELETE FROM tg_logins").run();
    assert.match(await (await browser.follow(authUrl("two-d"))).res.text(), /Continue with Telegram/, "expired: back to the first step");

    // 3. a revoked token ends what is left of the account's browser sessions
    const basic = `Basic ${Buffer.from(`${encodeURIComponent(config.tuwunel.clientId)}:${encodeURIComponent(config.tuwunel.clientSecret)}`).toString("base64")}`;
    const tokenRes = await fetch(`${base}/token`, form({ grant_type: "authorization_code", code: code!, redirect_uri: config.tuwunel.redirectUri }, { authorization: basic }));
    assert.equal(tokenRes.status, 200);
    const tokens = (await tokenRes.json()) as { access_token: string };
    assert.ok(sessionsOf() > 0, "the sign-in left a short-lived provider session");
    const revoke = await fetch(`${base}/token/revocation`, form({ token: tokens.access_token }, { authorization: basic }));
    assert.equal(revoke.status, 200);
    assert.equal(sessionsOf(), 0, "revocation removed the provider sessions of the account");
  } finally {
    server.close();
  }
});
