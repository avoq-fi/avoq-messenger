import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buyState, creditCost, creditsFromAmount } from "../src/chain.js";

const CREDIT = 125_000_000_000n * 1_000_000_000n; // 125 billion AVOQ, 9 decimals

test("credits: whole units of 125 billion AVOQ, like the contract", () => {
  assert.equal(creditsFromAmount(CREDIT - 1n, CREDIT), 0);
  assert.equal(creditsFromAmount(CREDIT, CREDIT), 1);
  assert.equal(creditsFromAmount(CREDIT * 4n, CREDIT), 4, "2 ETH of AVOQ");
  assert.equal(creditsFromAmount(CREDIT * 10n, CREDIT), 10, "5 ETH presale wallet limit");
  assert.equal(creditsFromAmount(CREDIT * 3n + CREDIT / 2n, CREDIT), 3, "half a credit is not a credit");
});

test("credit cost per path: 1 random, 2 ordinary by choice, 4 premium by choice", () => {
  assert.equal(creditCost("assign", false), 1);
  assert.equal(creditCost("choose", false), 2);
  assert.equal(creditCost("choose", true), 4);
});

test("ETH purchases: closed, then 24 h head start, then open until the 33,333 cap", () => {
  const now = 1_800_000_000;
  assert.deepEqual(buyState({ open: false, buyOpensAt: 0n, paidRoom: 33_333n }, now), { ok: false, reason: "closed" });
  assert.deepEqual(buyState({ open: true, buyOpensAt: 0n, paidRoom: 33_333n }, now), { ok: false, reason: "headstart", opensAt: 0 });
  const at = BigInt(now + 3600);
  assert.deepEqual(buyState({ open: true, buyOpensAt: at, paidRoom: 33_333n }, now), { ok: false, reason: "headstart", opensAt: now + 3600 });
  assert.deepEqual(buyState({ open: true, buyOpensAt: at, paidRoom: 33_333n }, now + 3600), { ok: true });
  assert.deepEqual(buyState({ open: true, buyOpensAt: at, paidRoom: 0n }, now + 7200), { ok: false, reason: "soldout" });
});
