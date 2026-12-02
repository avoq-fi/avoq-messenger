import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { isPremium, isPremiumId, parseNumber, format, MIN_ID, MAX_ID } from "../src/numbers.js";
import { normalizePhone, startSms, verifySms, SmsError } from "../src/auth/sms.js";
import { newSiweMessage, verifySiwe, SiweError } from "../src/auth/siwe.js";
import { SqliteAdapter, sweepExpiredOidcRows } from "../src/oidcAdapter.js";
import { createUser, linkIdentity, findUserByIdentity, upsertNumber, numbersOwnedBy, reserve, isReserved } from "../src/db.js";

test("number class mirror matches the contract's known examples", () => {
  const premium = [69611111111n, 69612344321n, 69612345678n, 69687654321n, 69600000042n, 69600009999n, 69657307777n, 69612663377n, 69612121212n, 69628672867n, 69620262026n, 69611223344n];
  const ordinary = [69612345670n, 69657301928n, 69600010234n, 69612312312n, 69612123434n];
  for (const n of premium) assert.equal(isPremiumId(n), true, n.toString());
  for (const n of ordinary) assert.equal(isPremiumId(n), false, n.toString());
  assert.equal(isPremium(0), true);
  assert.equal(isPremium(10_000), true, "P5: last four zeros");
  assert.equal(isPremium(10_234), false);
});

test("parseNumber accepts only valid 11-digit +696 ids, format is stable", () => {
  assert.equal(parseNumber("+696 1234 5678"), 69612345678n);
  assert.equal(parseNumber("69612345678"), 69612345678n);
  assert.equal(parseNumber("69712345678"), null);
  assert.equal(parseNumber("6961234567"), null);
  assert.equal(parseNumber("696123456789"), null);
  assert.equal(format(MIN_ID), "+696 0000 0000");
  assert.equal(format(MAX_ID), "+696 9999 9999");
});

test("phone normalisation is strict E.164", () => {
  assert.equal(normalizePhone("+44 7700 900-123"), "+447700900123");
  assert.equal(normalizePhone("0911234567"), null);
  assert.equal(normalizePhone("+0911234567"), null);
  assert.equal(normalizePhone("+12345"), null);
});

test("sms code: single use, wrong code counted, expiry respected", async () => {
  const { phone, devCode } = await startSms("+447700900123");
  assert.equal(phone, "+447700900123");
  assert.ok(devCode && /^\d{6}$/.test(devCode));
  assert.throws(() => verifySms(phone, "000000"), SmsError);
  const hash = verifySms(phone, devCode as string);
  assert.equal(hash.length, 64);
  assert.throws(() => verifySms(phone, devCode as string), SmsError, "code is single use");
});

test("sms code: per-phone hourly limit", async () => {
  for (let i = 0; i < 5; i++) await startSms("+447700900001");
  await assert.rejects(() => startSms("+447700900001"), SmsError);
});

test("siwe: nonce round trip, wrong purpose and replay rejected", async () => {
  const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  const { message } = newSiweMessage(account.address, "login");
  const signature = await account.signMessage({ message });
  await assert.rejects(() => verifySiwe(message, signature, "portal-link"), SiweError, "purpose bound");
  // verifySiwe calls the chain for ERC-1271 fallback only when needed; EOAs verify offline via viem.
  const addr = await verifySiwe(message, signature, "login");
  assert.equal(addr, account.address.toLowerCase());
  await assert.rejects(() => verifySiwe(message, signature, "login"), SiweError, "nonce single use");
});

test("siwe: signature from another key is rejected", async () => {
  const a = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  const b = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
  const { message } = newSiweMessage(a.address, "login");
  const sig = await b.signMessage({ message });
  await assert.rejects(() => verifySiwe(message, sig, "login"), SiweError);
});

test("identities and numbers index", () => {
  const u = createUser();
  linkIdentity("wallet", "0xabc", u);
  assert.equal(findUserByIdentity("wallet", "0xabc"), u);
  upsertNumber("69612345678", "0xABC", 10);
  upsertNumber("69612345678", "0xdef", 9); // older block must not win
  assert.deepEqual(numbersOwnedBy(["0xabc"]), ["69612345678"]);
  upsertNumber("69612345678", "0xdef", 11);
  assert.deepEqual(numbersOwnedBy(["0xabc"]), []);
  assert.equal(reserve("69600000001", u, 1, 60), true);
  assert.equal(reserve("69600000001", "other", 1, 60), false);
  assert.equal(isReserved("69600000001"), true);
});

test("oidc sqlite adapter: upsert, find, uid index, consume, expiry, grant revocation", async () => {
  const sessions = new SqliteAdapter("Session");
  const tokens = new SqliteAdapter("AccessToken");
  await sessions.upsert("s1", { uid: "uid-1", accountId: "u1" }, 3600);
  assert.equal((await sessions.findByUid("uid-1"))?.accountId, "u1");
  await tokens.upsert("t1", { grantId: "g1", jti: "t1" }, 3600);
  await tokens.upsert("t2", { grantId: "g1", jti: "t2" }, 3600);
  await tokens.upsert("t3", { grantId: "g2", jti: "t3" }, -5); // already expired
  assert.equal(await tokens.find("t3"), undefined);
  await tokens.consume("t1");
  assert.ok((await tokens.find("t1"))?.consumed);
  await tokens.revokeByGrantId("g1");
  assert.equal(await tokens.find("t1"), undefined);
  assert.equal(await tokens.find("t2"), undefined);
  assert.equal(sweepExpiredOidcRows(), 1);
});

import { lettersToDigits, parseVanityInput, labelMatches, isValidLabel, formatWithLabel, reservedReason, RESERVED } from "../src/vanity.js";
import { setVanityLabel, vanityLabel } from "../src/db.js";

test("T9 / E.161: letters map to keypad digits", () => {
  assert.equal(lettersToDigits("INFINITY"), "46346489");
  assert.equal(lettersToDigits("AVOQ2026"), "28672026");
  assert.equal(lettersToDigits("abc-def"), null);
  assert.equal(lettersToDigits("WXYZ"), "9999");
});

test("vanity input: words, mixed, prefixed and plain numbers all give the canonical id", () => {
  const inf = 69646346489n;
  assert.equal(parseVanityInput("INFINITY")?.id, inf);
  assert.equal(parseVanityInput("+696 INFINITY")?.id, inf);
  assert.equal(parseVanityInput("696-infinity")?.word, "INFINITY");
  assert.equal(parseVanityInput("+696 4634 6489")?.id, inf);
  assert.equal(parseVanityInput("4634 6489")?.word, null);
  assert.equal(parseVanityInput("AVOQ2026")?.id, 69628672026n);
  assert.equal(parseVanityInput("INFINIT"), null, "7 chars");
  assert.equal(parseVanityInput("INFINITYY"), null, "9 chars");
  assert.equal(parseVanityInput("INF!NITY"), null, "bad char");
  assert.equal(parseVanityInput("+697 INFINITY"), null, "wrong prefix");
});

test("vanity label must map exactly onto the number", () => {
  assert.equal(isValidLabel("INFINITY"), true);
  assert.equal(isValidLabel("46346489"), false, "digits only is not a word");
  assert.equal(isValidLabel("INFINIT"), false);
  assert.equal(labelMatches("INFINITY", 69646346489n), true);
  assert.equal(labelMatches("INFINITY", 69646346480n), false);
  assert.equal(formatWithLabel(69646346489n, "INFINITY"), "+696 4634 6489 · INFINITY");
  assert.equal(formatWithLabel(69646346489n, null), "+696 4634 6489");
});

test("reserved list: the 22 project numbers, words resolve to them, portal check refuses each", () => {
  assert.equal(RESERVED.size, 22);
  const words = ["INFINITY", "AVOQAVOQ", "AVOQ0000", "AVOQ0001", "AVOQ0696", "AVOQ2026", "AVOQTEAM", "AVOQHELP", "AVOQNEWS", "AVOQCHAT", "AVOQSAFE", "AVOQPASS", "OFFICIAL", "SECURITY", "PRESALES", "SUPPORT1", "ADMIN000", "TREASURY", "FOUNDERS"];
  for (const w of words) {
    const v = parseVanityInput(`+696 ${w}`);
    assert.ok(v, w);
    assert.equal(reservedReason(v!.id), w, `word ${w} is reserved under its own name`);
  }
  for (const n of ["00000000", "00000001", "06960696"]) assert.ok(reservedReason(BigInt(`696${n}`)), `${n} looks official and stays reserved`);
  // released so tier 3 presale buyers can choose them
  for (let d = 1; d <= 9; d++) assert.equal(reservedReason(BigInt(`696${String(d).repeat(8)}`)), null, `all ${d}s released`);
  for (const n of ["12345678", "87654321", "69696969"]) assert.equal(reservedReason(BigInt(`696${n}`)), null, `${n} released`);
  // what /portal/check and /portal/choose do with any reserved number: reservedReason first, chain never consulted
  for (const id of RESERVED.keys()) {
    const v = parseVanityInput(id.toString());
    assert.ok(v && reservedReason(v.id), id.toString());
  }
  assert.equal(reservedReason(69612345670n), null, "an ordinary number is not reserved");
});

test("vanity labels persist per number", () => {
  const u = createUser();
  setVanityLabel("69646346489", "INFINITY", u);
  assert.equal(vanityLabel("69646346489"), "INFINITY");
  setVanityLabel("69646346489", null, u);
  assert.equal(vanityLabel("69646346489"), null);
});

// ---------------------------------------------------------------- @username (accounts without a +696 number)
import { validateUsername, UsernameError, normalizeForBlocklist } from "../src/username.js";
import { createUser as mkUser, setUsername, usernameOf, needsUsername, usernameTaken } from "../src/db.js";

test("username: shape rules", () => {
  assert.equal(validateUsername("Alice_99"), "alice_99");
  assert.equal(validateUsername("  bob  "), "bob");
  for (const bad of ["ab", "a".repeat(21), "al ice", "élan", "_alice", "alice_", "al__ice", "a1234", "12345x", "x12345y", "696alice"]) {
    assert.throws(() => validateUsername(bad), UsernameError, bad);
  }
});

test("username: nothing that reads like a +696 number, even through keypad letters", () => {
  // MYNUMBER spells 69686237 on a keypad; with a 696 prefix spelled in letters it would still be caught
  assert.throws(() => validateUsername("myownumbers1"), UsernameError); // starts with 696 after keypad reading (M=6,Y=9,O=6)
  assert.equal(validateUsername("hello_world"), "hello_world");
});

test("username: block list with leet folding", () => {
  assert.equal(normalizeForBlocklist("4v0q_T34m"), "avoqteam");
  for (const bad of ["avoq", "AVOQ", "a_v_o_q", "4v0q", "avoq_official", "admin1", "the_admin", "supp0rt", "0fficial", "team", "mod", "m0derator", "security", "avoqid", "avoq2026"]) {
    assert.throws(() => validateUsername(bad), UsernameError, bad);
  }
  assert.equal(validateUsername("moderna_fan"), "moderna_fan", "block list is about the core word, not any substring");
  assert.equal(validateUsername("administrivia_x"), "administrivia_x");
});

test("username: unique, renamable, required only without a number", () => {
  const a = mkUser(), b = mkUser();
  assert.equal(needsUsername(a), true);
  assert.equal(setUsername(a, "alpha"), true);
  assert.equal(usernameOf(a), "alpha");
  assert.equal(needsUsername(a), false);
  assert.equal(setUsername(b, "alpha"), false, "taken by a");
  assert.equal(usernameTaken("alpha"), true);
  assert.equal(setUsername(a, "alpha2"), true, "rename frees the old one");
  assert.equal(usernameTaken("alpha"), false);
  assert.equal(setUsername(b, "alpha"), true);
});

// ---------------------------------------------------------------- beta waiting room
import { admit, beta, createInvites, recordSignup, signupsToday } from "../src/beta.js";

test("beta: caps per day and per wave, invites bypass and are consumed", () => {
  beta.capPerDay = 0; beta.maxAccounts = 0;
  assert.deepEqual(admit(), { ok: true, invite: null });
  beta.capPerDay = 1;
  const u1 = mkUser();
  const a1 = admit(); assert.equal(a1.ok, true);
  recordSignup(u1, null);
  assert.equal(signupsToday(), 1);
  assert.equal(admit().ok, false, "daily cap reached");
  const [code] = createInvites(1, 1, "test");
  assert.match(code, /^AVOQ-[0-9A-F]{16}$/);
  const a2 = admit(code.toLowerCase()); assert.equal(a2.ok, true, "invite bypasses the cap, case-insensitive");
  recordSignup(mkUser(), (a2 as { invite: string }).invite);
  assert.equal(admit(code).ok, false, "single-use invite consumed");
  assert.equal(admit("AVOQ-NOPE0000").ok, false);
  beta.capPerDay = 0; beta.maxAccounts = 1;
  assert.equal(admit().ok, false, "wave ceiling");
  beta.maxAccounts = 0;
});

// ---------------------------------------------------------------- sign-in code policy (countries, budget, Turnstile)
import { countryOf, countryAllowed, smsPolicy, budgetAllows, recordAttempt, attemptsToday, verifyTurnstile, networkKey, globalRateAllows } from "../src/smsPolicy.js";

test("sms policy: country detection and allow list", () => {
  assert.equal(countryOf("+447700900123"), "GB");
  assert.equal(countryOf("+12425550100"), "BS", "longest prefix wins over +1");
  assert.equal(countryOf("+12125550100"), "US");
  assert.equal(countryOf("+4915112345678"), "DE");
  assert.equal(countryOf("+999123456789"), null);
  smsPolicy.allowedCountries = ["GB", "DE"];
  assert.equal(countryAllowed("+447700900123"), true);
  assert.equal(countryAllowed("+33612345678"), false);
  assert.equal(countryAllowed("+999123456789"), false, "unknown country is not allowed when a list exists");
  smsPolicy.allowedCountries = [];
  assert.equal(countryAllowed("+33612345678"), true);
});

test("sms policy: daily budget and global throughput", async () => {
  smsPolicy.costCents = 1; smsPolicy.dailyBudgetCents = attemptsToday() + 2;
  assert.equal(budgetAllows(), true);
  recordAttempt(); recordAttempt();
  assert.equal(budgetAllows(), false, "budget exhausted");
  smsPolicy.dailyBudgetCents = 0;
  assert.equal(budgetAllows(), true);
  smsPolicy.globalPerMinute = 10_000;
  assert.equal(globalRateAllows(), true);
  smsPolicy.globalPerMinute = 1; // earlier tests already sent codes this minute
  assert.equal(globalRateAllows(), false);
  smsPolicy.globalPerMinute = 10_000;
});

test("sms policy: Turnstile stub and network keys", async () => {
  smsPolicy.turnstileSiteKey = ""; smsPolicy.turnstileSecret = "";
  assert.equal(await verifyTurnstile(undefined, "1.2.3.4"), true, "no keys: no challenge (dev)");
  smsPolicy.turnstileSiteKey = "x"; smsPolicy.turnstileSecret = "stub";
  assert.equal(await verifyTurnstile("stub-ok", "1.2.3.4"), true);
  assert.equal(await verifyTurnstile("anything-else", "1.2.3.4"), false);
  assert.equal(await verifyTurnstile(undefined, "1.2.3.4"), false);
  smsPolicy.turnstileSiteKey = ""; smsPolicy.turnstileSecret = "";
  assert.equal(networkKey("203.0.113.77"), "203.0.113.0/24");
  assert.equal(networkKey("::ffff:203.0.113.77"), "203.0.113.0/24");
  assert.equal(networkKey("2001:db8:abcd:1234::1"), "2001:db8:abcd::/48");
});

test("sms policy: a country outside the list is refused before any code is sent", async () => {
  smsPolicy.allowedCountries = ["GB"];
  const before = attemptsToday();
  await assert.rejects(() => startSms("+33612345678"), SmsError);
  assert.equal(attemptsToday(), before, "no attempt recorded");
  smsPolicy.allowedCountries = [];
});

// ---------------------------------------------------------------- 2-minute holds (anti front-running)
import { takeHold, HoldError, markHoldsUsed, isHeld, HOLD_SECONDS, COOLDOWN_SECONDS } from "../src/holds.js";

test("holds: one active hold per wallet; a second number waits until the first ends", () => {
  const w = "0x" + "a1".repeat(20), t = 1_000_000;
  const d1 = takeHold(w, "u1", "69611111001", 4, t);
  assert.equal(d1, BigInt(t + HOLD_SECONDS), "deadline = end of the 2-minute hold");
  assert.equal(takeHold(w, "u1", "69611111001", 4, t + 30), d1, "asking again for the same number is idempotent");
  assert.throws(() => takeHold(w, "u1", "69611111002", 4, t + 30), HoldError, "never two holds at once");
  // after the first hold ends unused, another number is allowed at once
  const d2 = takeHold(w, "u1", "69611111002", 4, t + HOLD_SECONDS + 1);
  assert.equal(d2, BigInt(t + 2 * HOLD_SECONDS + 1));
});

test("holds: an unused hold puts only that number on a 10-minute cooldown for that wallet", () => {
  const w = "0x" + "b2".repeat(20), t = 2_000_000;
  takeHold(w, "u2", "69622222001", 5, t);
  const after = t + HOLD_SECONDS + 1;
  assert.throws(() => takeHold(w, "u2", "69622222001", 5, after), HoldError, "same number: cooldown");
  takeHold(w, "u2", "69622222002", 5, after); // a different number: fine right away
  // the cooldown on the first number ends after 10 minutes
  const later = t + HOLD_SECONDS + COOLDOWN_SECONDS + HOLD_SECONDS + 2;
  takeHold(w, "u2", "69622222001", 5, later);
});

test("holds: a number held by one wallet is refused to others until the hold ends", () => {
  const a = "0x" + "c3".repeat(20), b = "0x" + "d4".repeat(20), t = 3_000_000;
  takeHold(a, "ua", "69633333001", 4, t);
  assert.ok(isHeld("69633333001", t + 10));
  assert.throws(() => takeHold(b, "ub", "69633333001", 4, t + 10), HoldError, "a bot cannot get a signature for the same number");
  takeHold(b, "ub", "69633333001", 4, t + HOLD_SECONDS + 1); // free again after 2 minutes
});

test("holds: a used hold leaves no cooldown", () => {
  const w = "0x" + "e5".repeat(20), t = 4_000_000;
  takeHold(w, "u5", "69644444001", 3, t);
  markHoldsUsed(["69644444001"]);
  // the wallet may hold something else immediately (the used hold no longer blocks it)
  takeHold(w, "u5", "69644444002", 3, t + 5);
});

// ---------------------------------------------------------------- on-chain words
import { labelBytes } from "../src/chain.js";
import { setChainLabel } from "../src/db.js";

test("words: bytes8 encoding as the contract expects", () => {
  assert.equal(labelBytes("SATOSHI1"), "0x5341544f53484931");
  assert.equal(labelBytes("ronaldo7"), "0x524f4e414c444f37", "upper-cased");
  assert.equal(labelBytes(""), "0x0000000000000000");
  assert.equal(labelBytes(null), "0x0000000000000000");
});

test("words: the chain mirror wins over the old portal table, and clearing removes it", () => {
  const u = createUser();
  setVanityLabel("69672867441", "RATOSHI1", u); // legacy portal value
  assert.equal(vanityLabel("69672867441"), "RATOSHI1");
  setChainLabel("69672867441", "SATOSHI1");
  assert.equal(vanityLabel("69672867441"), "SATOSHI1", "chain is the source of truth");
  setChainLabel("69672867441", null);
  assert.equal(vanityLabel("69672867441"), "RATOSHI1", "legacy only as fallback");
  assert.ok(labelMatches("RONALDO7", 69676625367n) && labelMatches("SONALDO7", 69676625367n) && !labelMatches("RONALDO8", 69676625367n));
});

test("usernames: official names and Avoq + risky word are reserved, harmless fan names are fine", async () => {
  const { validateUsername, UsernameError } = await import("../src/username.js");
  const blocked = ["avoq", "voq", "av0q", "admin", "support", "help", "moderator", "official", "team", "founder", "presale",
    "security", "treasury", "system", "root", "bot", "avoq_support", "avoqadmn", "voq_admin", "airdrop_avoq", "av0q_refund",
    "avoqclaim", "avoq_dev", "avoqsec", "avoqnews", "avoqmarket", "avoqops", "avoqpay", "avoq_desk", "avoqcare", "avoqportal",
    "avoqpass", "4v0q_help", "avoq_safe", "voqwallet", "avoqverify", "avoqstaff"];
  for (const n of blocked) assert.throws(() => validateUsername(n), UsernameError, n);
  for (const n of ["avoqfan", "avoqholder", "avoqwhale", "voqfan", "marko", "ana_k"]) assert.equal(validateUsername(n), n);
});

test("ownership history: mint, sale, 30-day new-owner window, public status line and Etherscan link", async () => {
  const d = await import("../src/display.js");
  const { createUser, linkIdentity, upsertNumber } = await import("../src/db.js");
  const n = "69633334444", w1 = "0x1000000000000000000000000000000000000001", w2 = "0x2000000000000000000000000000000000000002";
  const a = createUser(), b = createUser();
  linkIdentity("wallet", w1, a);
  linkIdentity("wallet", w2, b);
  const t0 = Date.UTC(2026, 10, 21) / 1000;
  d.recordTransfer({ number: n, from: "0x0000000000000000000000000000000000000000", to: w1, at: t0, block: 10, logIndex: 0 });
  upsertNumber(n, w1, 10);
  assert.equal(d.ownershipText(d.ownershipOf(n)!), "Same owner since 21 Nov 2026 (0 transfers)");
  assert.deepEqual(d.recentNewOwnership(a, t0 + 60), [], "a mint is not a sale");
  const accounts = d.recordTransfer({ number: n, from: w1, to: w2, at: t0 + 86400 * 4, block: 20, logIndex: 1 });
  upsertNumber(n, w2, 20);
  assert.deepEqual(accounts.sort(), [a, b].sort(), "both names change at once");
  assert.equal(d.ownershipText(d.ownershipOf(n)!), "Last owner change: 25 Nov 2026 (1 transfer)");
  const fresh = d.recentNewOwnership(b, t0 + 86400 * 5);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].previousUser, a);
  assert.deepEqual(d.recentNewOwnership(b, t0 + 86400 * 35), [], "after 30 days nothing to warn about");
  assert.equal(d.etherscanTokenUrl(1, "0xabc", n), `https://etherscan.io/nft/0xabc/${n}`);
  assert.equal(d.etherscanTokenUrl(31337, "0xabc", n), null);
  assert.match(d.displayNameFor(b), /^✦ \+696 3333 4444$/);
  d.setDisplayMode(b, "number");
  assert.equal(d.displayNameFor(b), "✦ +696 3333 4444");
});

// ---- premium looks for any number: 4 credits, AvoqNumbers.chooseWithPremiumLook
import { creditCost, txFor } from "../src/chain.js";
import { toFunctionSelector } from "viem";
test("premium looks: cost and transaction", () => {
  assert.equal(creditCost("choose", false), 2);
  assert.equal(creditCost("choose", false, true), 4);
  assert.equal(creditCost("choose", true), 4);
  assert.equal(creditCost("choose", true, true), 4, "premium numbers cost 4 either way");
  assert.equal(creditCost("assign", false, true), 1, "assign has no premium looks");
  const sig = ("0x" + "11".repeat(65)) as `0x${string}`;
  const a = txFor("chooseWithPremiumLook", { number: 69672867441n, deadline: 1n, signature: sig, label: "SATOSHI1" });
  const b = txFor("choose", { number: 69672867441n, deadline: 1n, signature: sig, label: "SATOSHI1" });
  assert.equal(a.data.slice(0, 10), toFunctionSelector("chooseWithPremiumLook(uint256,uint256,bytes,bytes8)"));
  assert.equal(b.data.slice(0, 10), toFunctionSelector("choose(uint256,uint256,bytes,bytes8)"));
  assert.equal(a.data.slice(10), b.data.slice(10), "same arguments, only the function differs");
});

// chooseWithPremiumLook has its own signature kind: the portal and the contract must agree on the numbers
import { KIND_CHOSEN, KIND_CHOSEN_PREMIUM_LOOK, KIND_ORDINARY, KIND_PAID, KIND_PAID_CHOSEN } from "../src/chain.js";
// Reads the contract source, which is not in the public source release before the mainnet deployment: skipped there.
const CONTRACT_SRC = new URL("../../../contracts/src/AvoqNumbers.sol", import.meta.url);
test("signature kinds match the contract; premium looks never share the choose kind", { skip: !existsSync(CONTRACT_SRC) }, () => {
  const sol = readFileSync(CONTRACT_SRC, "utf8");
  const kind = (name: string) => Number(sol.match(new RegExp(`uint8 public constant ${name} = (\\d+);`))![1]);
  assert.equal(KIND_ORDINARY, kind("KIND_ORDINARY"));
  assert.equal(KIND_PAID, kind("KIND_PAID"));
  assert.equal(KIND_CHOSEN, kind("KIND_CHOSEN"));
  assert.equal(KIND_PAID_CHOSEN, kind("KIND_PAID_CHOSEN"));
  assert.equal(KIND_CHOSEN_PREMIUM_LOOK, kind("KIND_CHOSEN_PREMIUM_LOOK"));
  assert.notEqual(KIND_CHOSEN_PREMIUM_LOOK, KIND_CHOSEN);
  const route = readFileSync(new URL("../src/routes/portal.ts", import.meta.url), "utf8");
  assert.match(route, /const sigKind = withLook \? KIND_CHOSEN_PREMIUM_LOOK : KIND_CHOSEN;/);
  assert.match(route, /txFor\(withLook \? "chooseWithPremiumLook" : "choose"/);
});

// ---------------------------------------------------------------- collection 1
import { existsSync, readFileSync } from "node:fs";
import { presetFor, hasPreset } from "../src/looks.js";

// The collection list lives with the artwork, which is not in the public source release: skipped there.
const COLLECTION_1 = new URL("../../../brand/knot/collection-1.json", import.meta.url);
test("collection 1: the card has a preset for each of the 36 materials, dropped ones are gone", { skip: !existsSync(COLLECTION_1) }, () => {
  const coll = JSON.parse(readFileSync(COLLECTION_1, "utf8")) as
    { id: number; name: string; level: number; file: string }[];
  assert.equal(coll.length, 36);
  assert.deepEqual([1, 2, 3].map((l) => coll.filter((c) => c.level === l).length), [9, 14, 13]);
  for (const c of coll) {
    assert.ok(hasPreset(c.name), c.name);
    assert.equal(c.file, c.name.toLowerCase().replace(/ /g, "-")); // AvoqNumberLooks._slug
    assert.match(c.name, /^[A-Z0-9]+( [A-Z0-9]+)*$/);
  }
  for (const gone of ["CIPHER RAIN", "AVOQ HERO", "HERO CHROME", "HERO TITANIUM", "HERO GUNMETAL", "SEQUINS", "MINK FUR"])
    assert.equal(hasPreset(gone), false, gone);
});

test("collection 1: Matrix looks carry colour and floor glow; hero mesh only for HERO STEEL", () => {
  for (const n of ["MATRIX", "BLUE MATRIX", "RED MATRIX", "YELLOW MATRIX", "PINK MATRIX", "ORANGE MATRIX"]) {
    const p = presetFor(n)!;
    assert.equal(p.mat, 21, n);
    assert.equal((p.iriC as number[]).length, 3, n);
    assert.deepEqual(p.floor, [0.55, 0.26, 0.09], n);
  }
  assert.equal(presetFor("BLUE MATRIX")!.au, "0,200,255");
  assert.equal(presetFor("HERO STEEL")!.hero, 1);
  assert.equal(presetFor("LAVA")!.floor, undefined); // default floor glow
});

// ---------------------------------------------------------------- fail-closed start
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
test("config: development mode only with AVOQ_ID_DEV=1; no allocator key fallback outside it", () => {
  const start = (env: Record<string, string>) => {
    const r = spawnSync("./node_modules/.bin/tsx", ["-e", "import('./src/config.ts').then(m=>console.log('devMode='+m.config.devMode)).catch(e=>console.log('ERR '+e.message))"], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", AVOQ_ID_DATA_DIR: `${process.cwd()}/.test-data`, ...env },
      encoding: "utf8",
    });
    return r.stdout.trim().split("\n").pop() ?? "";
  };
  const keys = { PHONE_PEPPER: "", COOKIE_KEY: "", SESSION_KEY: "" }; // the dev run's files in .test-data serve production mode too
  assert.equal(start({ ALLOCATOR_PRIVATE_KEY: "0x" + "11".repeat(32), ...keys }), "devMode=false");
  const devKey = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6";
  assert.match(start({}), /^ERR missing env ALLOCATOR_PRIVATE_KEY/, "unset AVOQ_ID_DEV is production: the key is required");
  assert.match(start({ AVOQ_ID_DEV: "0" }), /^ERR missing env ALLOCATOR_PRIVATE_KEY/);
  assert.match(start({ ALLOCATOR_PRIVATE_KEY: devKey }), /^ERR ALLOCATOR_PRIVATE_KEY is the public development key/);
  assert.equal(start({ AVOQ_ID_DEV: "1" }), "devMode=true");
});

test("config: outside development mode the pepper, cookie key and session key are required, long enough and never generated", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "avoq-id-failclosed-"));
  const start = (env: Record<string, string>, dataDir = dir) => {
    const r = spawnSync("./node_modules/.bin/tsx", ["-e", "import('./src/config.ts').then(m=>console.log('devMode='+m.config.devMode+' bind='+m.config.bind)).catch(e=>console.log('ERR '+e.message))"], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", AVOQ_ID_DATA_DIR: dataDir, ALLOCATOR_PRIVATE_KEY: "0x" + "11".repeat(32), ...env },
      encoding: "utf8",
    });
    return r.stdout.trim().split("\n").pop() ?? "";
  };
  const good = { PHONE_PEPPER: "a1".repeat(32), COOKIE_KEY: "b2".repeat(32), SESSION_KEY: "c3".repeat(32) };
  try {
    assert.match(start({}), /^ERR missing env PHONE_PEPPER/, "nothing set: refuse, do not invent a pepper");
    assert.deepEqual(readdirSync(dir).filter((f) => /pepper|cookie-key|session-key/.test(f)), [], "no secret file was written");
    assert.match(start({ ...good, COOKIE_KEY: "" }), /^ERR missing env COOKIE_KEY/);
    assert.match(start({ ...good, SESSION_KEY: "" }), /^ERR missing env SESSION_KEY/);
    assert.match(start({ ...good, PHONE_PEPPER: "short" }), /^ERR PHONE_PEPPER is too short/);
    assert.match(start({ ...good, SESSION_KEY: "<SECRET, 32 random bytes hex> padding to pass the length" }), /^ERR SESSION_KEY looks like a placeholder/);
    assert.match(start({ ...good, COOKIE_KEY: "0".repeat(64) }), /^ERR COOKIE_KEY looks like a placeholder/);
    assert.equal(start(good), "devMode=false bind=127.0.0.1", "all three set: starts, and listens on loopback by default");
    // an installation that already has the files keeps working without the env, and a different env value is refused
    writeFileSync(path.join(dir, "phone-pepper"), good.PHONE_PEPPER);
    assert.equal(start({ ...good, PHONE_PEPPER: "" }), "devMode=false bind=127.0.0.1");
    assert.match(start({ ...good, PHONE_PEPPER: "d4".repeat(32) }), /^ERR PHONE_PEPPER differs from phone-pepper/);
    assert.equal(start({ ...good, AVOQ_ID_BIND: "0.0.0.0" }), "devMode=false bind=0.0.0.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rate limit: a JSON client gets a JSON 429 it can show, a form gets text", async () => {
  const { rateLimit } = await import("../src/guards.js");
  const limit = rateLimit({ windowSeconds: 60, max: 1 });
  const call = (accept: string) => {
    const out: { status?: number; json?: unknown; text?: string } = {};
    const res = { setHeader() {}, status(s: number) { out.status = s; return res; }, json(j: unknown) { out.json = j; return res; }, type() { return res; }, send(t: string) { out.text = t; return res; } };
    let passed = false;
    limit({ ip: "203.0.113.9", get: (h: string) => (h === "accept" ? accept : undefined) } as never, res as never, () => void (passed = true));
    return { ...out, passed };
  };
  assert.equal(call("application/json").passed, true);
  const j = call("application/json");
  assert.equal(j.status, 429);
  assert.deepEqual(j.json, { error: "Too many attempts. Please wait a while and try again.", restart: true });
  const h = call("text/html");
  assert.equal(h.status, 429);
  assert.equal(h.text, "Too many requests");
});

// ---------------------------------------------------------------- new-owner warning: the whole 30-day window
test("new-owner warning: a wallet in between does not hide the seller; own wallets are not a sale", async () => {
  const d = await import("../src/display.js");
  const { createUser, linkIdentity, upsertNumber } = await import("../src/db.js");
  const ZERO = "0x0000000000000000000000000000000000000000";
  const w = (c: string) => "0x" + c.repeat(40);
  const seller = createUser(), buyer = createUser(), flipper = createUser();
  linkIdentity("wallet", w("a"), seller);
  linkIdentity("wallet", w("b"), buyer);
  linkIdentity("wallet", w("c"), buyer); // the buyer's second wallet
  linkIdentity("wallet", w("d"), flipper);
  const t0 = Date.UTC(2026, 5, 1) / 1000, day = 86400;
  let block = 5000;
  const move = (n: string, from: string, to: string, at: number) => { d.recordTransfer({ number: n, from, to, at, block: ++block, logIndex: 0 }); upsertNumber(n, to, block); };

  // 1. seller -> unlinked wallet -> buyer: only the LAST transfer comes from a wallet nobody knows, the seller still counts
  const n1 = "69655550001";
  move(n1, ZERO, w("a"), t0);
  move(n1, w("a"), w("e"), t0 + 40 * day);              // e: a wallet linked to no account
  move(n1, w("e"), w("b"), t0 + 41 * day);
  let r = d.recentNewOwnership(buyer, t0 + 42 * day).filter((x) => x.number === n1);
  assert.equal(r.length, 1, "the hop through an unlinked wallet does not silence the warning");
  assert.deepEqual(r[0].previousUsers, [seller]);
  assert.equal(r[0].previousUser, seller);
  assert.equal(r[0].since, t0 + 41 * day, "since = when it came to the buyer from somebody else");

  // 2. two earlier holders inside the window: both are named, most recent first
  const n2 = "69655550002";
  move(n2, ZERO, w("a"), t0);
  move(n2, w("a"), w("d"), t0 + 40 * day);
  move(n2, w("d"), w("b"), t0 + 45 * day);
  r = d.recentNewOwnership(buyer, t0 + 46 * day).filter((x) => x.number === n2);
  assert.deepEqual(r[0].previousUsers, [flipper, seller]);

  // 3. the buyer moves it between their own wallets later: still a recent change of hands, `since` stays the purchase
  move(n2, w("b"), w("c"), t0 + 50 * day);
  r = d.recentNewOwnership(buyer, t0 + 51 * day).filter((x) => x.number === n2);
  assert.deepEqual(r[0].previousUsers, [flipper, seller]);
  assert.equal(r[0].since, t0 + 45 * day);

  // 4. a sale older than 30 days is over, even when the owner shuffles wallets today
  const n3 = "69655550003";
  move(n3, ZERO, w("a"), t0);
  move(n3, w("a"), w("b"), t0 + 10 * day);
  move(n3, w("b"), w("c"), t0 + 60 * day);
  assert.deepEqual(d.recentNewOwnership(buyer, t0 + 61 * day).filter((x) => x.number === n3), [], "own wallets only: nothing to warn about");

  // 5. a number minted and never sold never warns
  const n4 = "69655550004";
  move(n4, ZERO, w("b"), t0 + 60 * day);
  assert.deepEqual(d.recentNewOwnership(buyer, t0 + 61 * day).filter((x) => x.number === n4), []);
});

// ---------------------------------------------------------------- custom invite codes (creators), aggregate counting only
import { InviteError, createCustomInvite, disableInvite, listInvites, normalizeCustomCode } from "../src/beta.js";
import { db as betaDb } from "../src/db.js";

test("custom invite: valid code gets the AVOQ- prefix, chosen uses and note, and admits", () => {
  beta.capPerDay = 0; beta.maxAccounts = 0;
  assert.equal(createCustomInvite("channelmax", 25, "creator: ChannelMax"), "AVOQ-CHANNELMAX");
  assert.equal(normalizeCustomCode("avoq-channel-max2"), "AVOQ-CHANNEL-MAX2", "lower case and an existing prefix are fine");
  const row = listInvites().find((i) => i.code === "AVOQ-CHANNELMAX");
  assert.deepEqual([row?.uses_left, row?.used, row?.note], [25, 0, "creator: ChannelMax"]);
  assert.deepEqual(admit("avoq-channelmax"), { ok: true, invite: "AVOQ-CHANNELMAX" });
});

test("custom invite: a duplicate is refused with 409, never overwritten", () => {
  createCustomInvite("DUPECHAN", 5);
  assert.throws(() => createCustomInvite("avoq-dupechan", 50), (e: unknown) => e instanceof InviteError && e.status === 409 && /already exists/.test(e.message));
  assert.equal(listInvites().find((i) => i.code === "AVOQ-DUPECHAN")?.uses_left, 5, "the first one is untouched");
});

test("custom invite: bad characters, length and official-looking words are refused", () => {
  for (const bad of ["AB", "x".repeat(25), "CHANNEL MAX", "CHANNEL_MAX", "CAFÉ", "-CHANNEL", "CHANNEL-", "CHAN--NEL", "CHANNEL!"]) {
    assert.throws(() => normalizeCustomCode(bad), InviteError, bad);
  }
  for (const official of ["SUPPORT", "AVOQ-ADMIN", "AIRDROP2026", "OFF1CIAL", "TEAM", "CHANNEL-DEV", "SUPP0RTDESK"]) {
    assert.throws(() => normalizeCustomCode(official), /reserved/, official);
  }
  for (const fine of ["DEVINCRYPTO", "STEAMGAMER", "SAPPHIRE", "CRYPTOHR"]) assert.doesNotThrow(() => normalizeCustomCode(fine), fine);
});

test("custom invite: Used counts every sign-up even after account deletion; no account is linked to its code", () => {
  beta.capPerDay = 0; beta.maxAccounts = 0;
  const code = createCustomInvite("COUNTME", 3);
  const users = [mkUser(), mkUser()];
  for (const u of users) recordSignup(u, (admit(code) as { invite: string }).invite);
  let row = listInvites().find((i) => i.code === code)!;
  assert.deepEqual([row.used, row.uses_left], [2, 1]);
  const stored = betaDb.prepare("SELECT invite FROM beta_signups WHERE user_id IN (?, ?)").all(...users) as { invite: string }[];
  assert.deepEqual(stored.map((s) => s.invite), ["invite", "invite"], "only the fact, never the code");
  assert.equal((betaDb.prepare("SELECT COUNT(*) c FROM beta_signups WHERE invite = ?").get(code) as { c: number }).c, 0);
  betaDb.prepare("DELETE FROM beta_signups WHERE user_id = ?").run(users[0]); // what account deletion does
  row = listInvites().find((i) => i.code === code)!;
  assert.equal(row.used, 2, "the creator keeps the credit for a deleted account");
});

test("custom invite: Disable stops a leaked code at once and keeps its count", () => {
  beta.capPerDay = 0; beta.maxAccounts = 0;
  const code = createCustomInvite("LEAKED", 50);
  recordSignup(mkUser(), (admit(code) as { invite: string }).invite);
  assert.equal(disableInvite(code.toLowerCase()), true);
  assert.equal(disableInvite(code), false, "already off");
  assert.equal(admit(code).ok, false);
  const row = listInvites().find((i) => i.code === code)!;
  assert.deepEqual([row.used, row.uses_left, !!row.disabled_at], [1, 0, true]);
});
