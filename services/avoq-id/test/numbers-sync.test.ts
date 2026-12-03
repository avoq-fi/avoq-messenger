import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_LAG_BLOCKS, syncTarget } from "../src/chain.js";

test("numbers sync: stops a few blocks below the head, so a node that lags slightly still answers", () => {
  assert.equal(SYNC_LAG_BLOCKS, 3n);
  assert.equal(syncTarget(26_550_242n), 26_550_239n);
  assert.equal(syncTarget(4n), 1n);
  assert.equal(syncTarget(3n), 0n);
  assert.equal(syncTarget(0n), 0n);
});

test("numbers sync: a block the caller just watched is read even when it is newer than that", () => {
  // after a mint the portal passes the receipt block, which can be the head itself
  assert.equal(syncTarget(100n, 100n), 100n);
  assert.equal(syncTarget(100n, 98n), 98n);
  // an older block changes nothing
  assert.equal(syncTarget(100n, 50n), 97n);
});
