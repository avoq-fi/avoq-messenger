import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, createUser, findUserByIdentity, linkIdentity } from "../src/db.js";
import {
  TelegramLoginError,
  devBotCode,
  handleTelegramUpdate,
  hashTelegramUser,
  resetTelegramReplyLimit,
  startTelegramLogin,
  sweepTelegramLogins,
  telegramLoginEnabled,
  verifyTelegramLogin,
  type TgUpdate,
} from "../src/auth/telegramLogin.js";
import { deleteAccountData } from "../src/accountDelete.js";
import { loginPage } from "../src/views.js";

const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { c: number }).c;
let nextUser = 500_000_000;
const msg = (text: string, from = nextUser, type = "private"): TgUpdate => ({ update_id: 1, message: { text, chat: { id: from, type }, from: { id: from } } });

/** A fake bot transport: records what the bot would have sent. */
function sink() {
  const sent: { chat: number; text: string }[] = [];
  return { sent, send: async (chat: number, text: string) => void sent.push({ chat, text }), code: () => /code: (\d{6})/.exec(sent.at(-1)?.text ?? "")?.[1] };
}

test("full flow: start link, bot code, verify returns the identity hash, nothing raw stored", async () => {
  const user = ++nextUser;
  const { token, link } = startTelegramLogin();
  assert.match(token, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(link, `https://t.me/avoq_dev_bot?start=${token}`);
  const s = sink();
  assert.equal(await handleTelegramUpdate(msg(`/start ${token}`, user), s.send), "code");
  assert.equal(s.sent[0].chat, user);
  const code = s.code();
  assert.ok(code);
  const h = verifyTelegramLogin(token, code!);
  assert.equal(h, hashTelegramUser(user));
  assert.notEqual(h, String(user));
  const dump = JSON.stringify(db.prepare("SELECT * FROM tg_logins").all()) + JSON.stringify(db.prepare("SELECT * FROM tg_codes_sent").all());
  assert.ok(!dump.includes(String(user)) && !dump.includes(token) && !dump.includes(code!), "no raw id, token or code in the tables");
});

test("single use: the same token and code cannot sign in twice", async () => {
  const { token } = startTelegramLogin();
  const s = sink();
  await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser), s.send);
  verifyTelegramLogin(token, s.code()!);
  assert.throws(() => verifyTelegramLogin(token, s.code()!), TelegramLoginError);
});

test("wrong codes count, the fifth wrong one burns the token", async () => {
  const { token } = startTelegramLogin();
  const s = sink();
  await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser), s.send);
  const good = s.code()!;
  const bad = good === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.throws(() => verifyTelegramLogin(token, bad), /Wrong code/);
  assert.throws(() => verifyTelegramLogin(token, good), /Too many wrong attempts/);
  assert.throws(() => verifyTelegramLogin(token, good), /expired/);
});

test("malformed input is refused; a non-numeric code counts as a wrong attempt", async () => {
  const { token } = startTelegramLogin();
  assert.throws(() => verifyTelegramLogin("short", "123456"), /expired/);
  assert.throws(() => verifyTelegramLogin(token, "123456"), /Open the Telegram link first/);
  const s = sink();
  await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser), s.send);
  assert.throws(() => verifyTelegramLogin(token, "12ab56"), /Wrong code/);
  assert.ok(verifyTelegramLogin(token, s.code()!));
});

test("expired start link and expired code", async () => {
  const a = startTelegramLogin();
  db.prepare("UPDATE tg_logins SET expires_at = 1").run();
  const s = sink();
  assert.equal(await handleTelegramUpdate(msg(`/start ${a.token}`, ++nextUser), s.send), "expired");
  assert.match(s.sent[0].text, /expired/);

  const b = startTelegramLogin();
  const s2 = sink();
  await handleTelegramUpdate(msg(`/start ${b.token}`, ++nextUser), s2.send);
  db.prepare("UPDATE tg_logins SET code_expires_at = 1 WHERE code_hash IS NOT NULL").run();
  assert.throws(() => verifyTelegramLogin(b.token, s2.code()!), /Code expired/);
});

test("a start link belongs to the first Telegram account that opens it", async () => {
  const { token } = startTelegramLogin();
  const owner = sink(), thief = sink();
  await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser), owner.send);
  assert.equal(await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser), thief.send), "expired");
  assert.equal(thief.code(), undefined);
  // the owner opening it again gets a fresh code; the old one is dead
  const first = owner.code()!;
  await handleTelegramUpdate(msg(`/start ${token}`, nextUser - 1), owner.send);
  const second = owner.code()!;
  if (first !== second) assert.throws(() => verifyTelegramLogin(token, first), /Wrong code/);
  assert.equal(verifyTelegramLogin(token, second), hashTelegramUser(nextUser - 1));
});

test("groups, other bots and stray text are ignored; bare /start gets help", async () => {
  const { token } = startTelegramLogin();
  const s = sink();
  assert.equal(await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser, "group"), s.send), "ignored");
  assert.equal(await handleTelegramUpdate({ update_id: 1, message: { text: `/start ${token}`, chat: { id: 1, type: "private" }, from: { id: 1, is_bot: true } } }, s.send), "ignored");
  assert.equal(await handleTelegramUpdate(msg("hello", ++nextUser), s.send), "ignored");
  assert.equal(s.sent.length, 0);
  assert.equal(await handleTelegramUpdate(msg("/start", ++nextUser), s.send), "help");
  assert.equal(await handleTelegramUpdate(msg("/start not-a-valid-token!", ++nextUser), s.send), "help");
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[0].text, /only sends AVOQ sign-in codes/);
});

test("at most 5 codes per Telegram account per hour", async () => {
  const user = ++nextUser;
  const s = sink();
  for (let i = 0; i < 5; i++) assert.equal(await handleTelegramUpdate(msg(`/start ${startTelegramLogin().token}`, user), s.send), "code");
  assert.equal(await handleTelegramUpdate(msg(`/start ${startTelegramLogin().token}`, user), s.send), "busy");
  assert.equal(await handleTelegramUpdate(msg(`/start ${startTelegramLogin().token}`, ++nextUser), s.send), "code", "others unaffected");
});

test("dev mode plays the bot locally; the feature is on in dev", async () => {
  assert.equal(telegramLoginEnabled(), true);
  const { token } = startTelegramLogin();
  const code = await devBotCode(token);
  assert.match(code ?? "", /^\d{6}$/);
  assert.ok(verifyTelegramLogin(token, code!));
});

test("account deletion forgets the Telegram identity and the bot rows", async () => {
  const user = ++nextUser;
  const h = hashTelegramUser(user);
  const me = createUser();
  linkIdentity("telegram", h, me);
  const { token } = startTelegramLogin();
  const s = sink();
  await handleTelegramUpdate(msg(`/start ${token}`, user), s.send); // pending code + send record
  assert.equal(findUserByIdentity("telegram", h), me);
  const r = deleteAccountData(me);
  assert.equal(r.identities, 1);
  assert.equal(findUserByIdentity("telegram", h), undefined);
  assert.equal(count("SELECT COUNT(*) c FROM tg_logins WHERE tg_hash = ?", h), 0);
  assert.equal(count("SELECT COUNT(*) c FROM tg_codes_sent WHERE tg_hash = ?", h), 0);
});

test("login page: Telegram tab first, one-input OTP that works without JS, methods hide tabs", () => {
  const start = loginPage({ base: "/portal/login", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true } });
  assert.match(start, /action="\/portal\/login\/telegram\/start"/);
  assert.ok(!start.includes("Phone number"), "phone tab hidden without a provider");
  const step2 = loginPage({ base: "/portal/login", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true }, tg: { token: "A".repeat(24), link: "https://t.me/x?start=" + "A".repeat(24) } });
  assert.match(step2, /action="\/portal\/login\/telegram\/verify"/);
  assert.equal((step2.match(/name="code"/g) ?? []).length, 1, "one real input carries the code");
  assert.match(step2, /autocomplete="one-time-code"/, "phone code suggestions and password managers work");
  assert.match(step2, /data-otp/, "the script draws the six slots over it");
  assert.match(step2, /Sign in to AVOQ/);
  assert.match(step2, /href="https:\/\/t\.me\/x\?start=A{24}"/);
  assert.match(step2, /data-app="tg:\/\/resolve\?domain=x&amp;start=A{24}"/, "phones open the Telegram app, so this page stays");
  const noTg = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: true, telegram: false } });
  assert.ok(!noTg.includes("/telegram/start") && noTg.includes("/sms/start"), "falls back to phone");
  const err = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true }, tg: { token: "B".repeat(24), link: "x" }, error: "Wrong code." });
  assert.match(err, /role="alert"/);
});

test("stale queued messages (older than the link lifetime) are ignored after downtime", async () => {
  const { token } = startTelegramLogin();
  const s = sink();
  const u = msg(`/start ${token}`, ++nextUser);
  u.message!.date = Math.floor(Date.now() / 1000) - 3600;
  assert.equal(await handleTelegramUpdate(u, s.send), "ignored");
  assert.equal(s.sent.length, 0);
  u.message!.date = Math.floor(Date.now() / 1000) - 5;
  assert.equal(await handleTelegramUpdate(u, s.send), "code");
});

test("a code is consumed once even if its row was already taken", async () => {
  const { token } = startTelegramLogin();
  const s = sink();
  await handleTelegramUpdate(msg(`/start ${token}`, ++nextUser), s.send);
  const code = s.code()!;
  // simulate a racing request that consumed the row between check and delete
  const results = [() => verifyTelegramLogin(token, code), () => verifyTelegramLogin(token, code)].map((f) => {
    try { return f(); } catch { return "refused"; }
  });
  assert.equal(results.filter((r) => r !== "refused").length, 1);
});

test("the sweep deletes expired links and old code records even when nobody signs in", async () => {
  const fresh = startTelegramLogin();
  const s = sink();
  await handleTelegramUpdate(msg(`/start ${fresh.token}`, ++nextUser), s.send);
  db.prepare("INSERT INTO tg_logins (token_hash, expires_at) VALUES ('old-link', 1)").run();
  db.prepare("INSERT INTO tg_codes_sent (tg_hash, sent_at) VALUES ('old-user', 1)").run();
  const r = sweepTelegramLogins();
  assert.ok(r.links >= 1 && r.records >= 1);
  assert.equal(count("SELECT COUNT(*) c FROM tg_logins WHERE token_hash = 'old-link'"), 0);
  assert.equal(count("SELECT COUNT(*) c FROM tg_codes_sent WHERE tg_hash = 'old-user'"), 0);
  assert.ok(verifyTelegramLogin(fresh.token, s.code()!), "a live link survives the sweep");
});

test("Wave 1: without the contract there is no wallet tab and no +696 action", async () => {
  const { numbersLive, config } = await import("../src/config.js");
  const saved = config.chain.numbersAddress;
  config.chain.numbersAddress = "0x0000000000000000000000000000000000000000";
  try {
    assert.equal(numbersLive(), false);
    const { loginMethods } = await import("../src/routes/loginMethods.js");
    assert.equal(loginMethods().wallet, false);
    const html = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true, wallet: false } });
    assert.ok(!html.includes("?tab=wallet") && !html.includes("number + wallet"), "no wallet tab");
  } finally {
    config.chain.numbersAddress = saved;
  }
  config.chain.numbersAddress = "0x99dBE4AEa58E518C50a1c04aE9b48C9F6354612f";
  try {
    assert.equal(numbersLive(), true);
  } finally {
    config.chain.numbersAddress = saved;
  }
});

test("junk to the bot: 3 replies per account per 10 minutes, then silence; real codes are never held back", async () => {
  resetTelegramReplyLimit();
  const user = ++nextUser;
  const s = sink();
  for (let i = 0; i < 8; i++) assert.equal(await handleTelegramUpdate(msg("/start", user), s.send), "help");
  for (let i = 0; i < 4; i++) assert.equal(await handleTelegramUpdate(msg(`/start ${"x".repeat(24)}`, user), s.send), "expired");
  assert.equal(s.sent.length, 3, "only the first three junk messages are answered");
  // the same account still gets its code for a real start link
  const { token } = startTelegramLogin();
  assert.equal(await handleTelegramUpdate(msg(`/start ${token}`, user), s.send), "code");
  assert.equal(s.sent.length, 4);
  assert.ok(s.code());
  // another account is not affected by the first one's flood
  const other = sink();
  assert.equal(await handleTelegramUpdate(msg("/start", ++nextUser), other.send), "help");
  assert.equal(other.sent.length, 1);
  resetTelegramReplyLimit();
});

test("login page: a single sign-in method shows no tab bar, two or more do", () => {
  const one = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true, wallet: false } });
  assert.ok(!one.includes('class="tabs"'), "no tab bar with one method");
  assert.match(one, /Continue with Telegram/);
  const two = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true, wallet: true } });
  assert.match(two, /class="tabs"/);
});

test("sign-in screens: lowered card and the quiet footer line with Privacy and avoq.fi links; widget pages stay bare", async () => {
  const html = loginPage({ base: "/b", tab: "telegram", chainId: 1, methods: { phone: false, telegram: true, wallet: false } });
  assert.match(html, /<main class="auth">/);
  assert.match(html, /End-to-end encrypted · 72h server expiry · <a href="\/privacy">Privacy<\/a> · <a href="https:\/\/www\.avoq\.fi" rel="noopener">avoq\.fi<\/a>/);
  const { page } = await import("../src/views.js");
  const widget = page("Markets", "<p>x</p>", "", { brand: false });
  assert.ok(!widget.includes('class="grid"') && !widget.includes("End-to-end encrypted"), "the Markets widget has no grid and no footer");
});
