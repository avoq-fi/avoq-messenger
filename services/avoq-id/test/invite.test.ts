import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import { portalRoutes } from "../src/routes/portal.js";
import { beta, createInvites, inviteStartError, inviteValid, waveClosed, INVALID_INVITE_AT_START } from "../src/beta.js";
import { createUser, db } from "../src/db.js";
import { loginPage } from "../src/views.js";

async function serve(fn: (base: string) => Promise<void>) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(portalRoutes());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
const accounts = () => (db.prepare("SELECT COUNT(*) c FROM users").get() as { c: number }).c;

test("invite field: optional extra below while seats are open, first in the form once the wave is closed", () => {
  const open = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true }, showInvite: true, inviteRequired: false });
  assert.match(open, /optional, skips the waiting list/);
  assert.ok(!open.includes("invite-only"));
  assert.ok(open.indexOf("Sign in with Telegram") < open.indexOf('name="invite"'), "optional field stays below the explanation");

  const closed = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true }, showInvite: true, inviteRequired: true });
  assert.match(closed, /Wave 1 is invite-only\.<\/b> Enter your invite code \(leave empty if you already have an account\)\./);
  assert.ok(!closed.includes("optional, skips the waiting list"));
  assert.equal((closed.match(/name="invite"/g) ?? []).length, 1, "one invite field");
  assert.ok(closed.indexOf('name="invite"') < closed.indexOf("Sign in with Telegram"), "the field leads the form");
  assert.ok(closed.indexOf('name="invite"') < closed.indexOf("Continue with Telegram"));
  assert.ok(!/name="invite"[^>]*required/.test(closed), "never required: existing accounts leave it empty");

  const none = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true } });
  assert.ok(!none.includes('name="invite"'), "no caps, no field");
});

test("inviteStartError: empty passes, unknown or used-up codes are refused, valid codes pass case-insensitively", () => {
  assert.equal(inviteStartError(undefined), null);
  assert.equal(inviteStartError(""), null);
  assert.equal(inviteStartError("   "), null);
  assert.equal(inviteStartError("AVOQ-NOPE0000"), INVALID_INVITE_AT_START);
  const [code] = createInvites(1, 1, "start-check");
  assert.equal(inviteStartError(code.toLowerCase()), null);
  // the AVOQ- prefix is printed in front of the field: typed or not, in any case, with spaces or a long dash
  const body = code.slice("AVOQ-".length);
  for (const typed of [body, body.toLowerCase(), ` ${body.slice(0, 4)} ${body.slice(4)} `, `avoq - ${body}`, `AVOQ\u2013${body}`, `avoq${body}`]) {
    assert.equal(inviteValid(typed), code, JSON.stringify(typed));
  }
  assert.equal(inviteValid("AVOQ-"), null);
  db.prepare("UPDATE beta_invites SET uses_left = 0 WHERE code = ?").run(code);
  assert.equal(inviteStartError(code), INVALID_INVITE_AT_START);
});

test("wave closed: GET shows the invite-first form, a wrong code stops before the bot, empty and valid codes reach the bot", async () => {
  const saved = { ...beta };
  try {
    beta.capPerDay = 0;
    beta.maxAccounts = Math.max(1, accounts());
    while (accounts() < beta.maxAccounts) createUser();
    assert.equal(waveClosed(), true);
    const [code] = createInvites(1, 1, "route-check");
    const linksBefore = (db.prepare("SELECT COUNT(*) c FROM tg_logins").get() as { c: number }).c;

    await serve(async (base) => {
      const get = await (await fetch(`${base}/portal/login`)).text();
      assert.match(get, /Wave 1 is invite-only/);
      assert.ok(get.indexOf('name="invite"') < get.indexOf("Continue with Telegram"));

      const wrong = await fetch(`${base}/portal/login/telegram/start`, form({ invite: "AVOQ-WRONG000" }));
      assert.equal(wrong.status, 400);
      const wrongHtml = await wrong.text();
      assert.match(wrongHtml, /not valid or has been used up\. Leave the field empty if you already have an account\./);
      assert.match(wrongHtml, /AVOQ-<\/span><input name="invite" value="WRONG000"/, "the typed code stays in the field, after its printed prefix");
      assert.ok(!wrongHtml.includes("/telegram/verify"), "no bot step for a wrong code");

      const empty = await fetch(`${base}/portal/login/telegram/start`, form({ invite: "" }));
      assert.equal(empty.status, 200, "existing accounts (empty field) always reach the bot step");
      assert.match(await empty.text(), /action="\/portal\/login\/telegram\/verify"/);

      const ok = await fetch(`${base}/portal/login/telegram/start`, form({ invite: code.toLowerCase() }));
      assert.equal(ok.status, 200);
      const okHtml = await ok.text();
      assert.match(okHtml, /action="\/portal\/login\/telegram\/verify"/);
      assert.ok(okHtml.includes(`name="invite" value="${code.toLowerCase()}"`), "the code travels to the verify step");
    });
    const linksAfter = (db.prepare("SELECT COUNT(*) c FROM tg_logins").get() as { c: number }).c;
    assert.equal(linksAfter - linksBefore, 2, "only the empty and the valid attempt created a bot link");
  } finally {
    Object.assign(beta, saved);
  }
});

test("seats open: the form keeps the optional field below and no invite-only notice", async () => {
  const saved = { ...beta };
  try {
    beta.capPerDay = 0;
    beta.maxAccounts = accounts() + 100;
    assert.equal(waveClosed(), false);
    await serve(async (base) => {
      const get = await (await fetch(`${base}/portal/login`)).text();
      assert.ok(!get.includes("invite-only"));
      assert.match(get, /optional, skips the waiting list/);
    });
  } finally {
    Object.assign(beta, saved);
  }
});

import { handleTelegramUpdate, hashTelegramUser, startTelegramLogin, type TgUpdate } from "../src/auth/telegramLogin.js";
import { linkIdentity } from "../src/db.js";

test("wave closed: an existing Telegram account signs in end to end with an empty field; a new one is refused after the code", async () => {
  const saved = { ...beta };
  const botCode = async (token: string, tgUser: number) => {
    const sent: string[] = [];
    const upd: TgUpdate = { update_id: 1, message: { text: `/start ${token}`, chat: { id: tgUser, type: "private" }, from: { id: tgUser } } };
    await handleTelegramUpdate(upd, async (_c: number, t: string) => void sent.push(t));
    return /code: (\d{6})/.exec(sent.at(-1) ?? "")![1];
  };
  // dev mode lets a random fake account answer the link shown on the page, so the bot step is played here by a chosen
  // Telegram id (the start route itself is covered above)
  const tokenOf = () => startTelegramLogin().token;
  try {
    const existingTg = 700_000_001;
    const existing = createUser();
    linkIdentity("telegram", hashTelegramUser(existingTg), existing);
    beta.capPerDay = 0;
    beta.maxAccounts = accounts();
    assert.equal(waveClosed(), true);
    const before = accounts();

    await serve(async (base) => {
      const token = tokenOf();
      const verify = await fetch(`${base}/portal/login/telegram/verify`, { ...form({ token, invite: "", code: await botCode(token, existingTg) }), redirect: "manual" });
      assert.equal(verify.status, 302, "existing account is never blocked by the closed wave");
      assert.equal(verify.headers.get("location"), "/portal");

      const token2 = tokenOf();
      const refused = await fetch(`${base}/portal/login/telegram/verify`, form({ token: token2, invite: "", code: await botCode(token2, 700_000_002) }));
      assert.equal(refused.status, 403);
      assert.match(await refused.text(), /beta wave is full/);
    });
    assert.equal(accounts(), before, "no account was created");
  } finally {
    Object.assign(beta, saved);
  }
});
