import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIRM_SYNC_TRIES, confirmResult, syncAfterReceipt } from "../src/confirm.js";

/** What viem throws when the node that answers eth_getLogs is behind the head another node reported. */
function behindHead(): Error {
  const err = new Error("Invalid parameters were provided to the RPC method.\nURL: https://rpc.example.invalid/key-must-not-be-logged\nDetails: block range extends beyond current head block");
  err.name = "InvalidParamsRpcError";
  return err;
}

test("confirm: a node that catches up within the tries indexes the block, no error", async () => {
  const blocks: bigint[] = [];
  const sync = async (b: bigint) => {
    blocks.push(b);
    if (blocks.length < 3) throw behindHead();
  };
  assert.equal(await syncAfterReceipt(26_550_500n, sync, 3, 0), true);
  assert.deepEqual(blocks, [26_550_500n, 26_550_500n, 26_550_500n]);
});

test("confirm: a node that stays behind leaves the block to the periodic sync, without throwing or logging the URL", async () => {
  let calls = 0;
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  try {
    const ok = await syncAfterReceipt(1n, async () => { calls++; throw behindHead(); }, CONFIRM_SYNC_TRIES, 0);
    assert.equal(ok, false);
  } finally {
    console.error = original;
  }
  assert.equal(calls, CONFIRM_SYNC_TRIES);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /InvalidParamsRpcError/);
  assert.doesNotMatch(logged[0], /rpc\.example|key-must-not-be-logged|https?:/);
});

test("confirm: a network error is retried the same way", async () => {
  let calls = 0;
  const ok = await syncAfterReceipt(1n, async () => { if (++calls === 1) throw new TypeError("fetch failed"); }, 3, 0);
  assert.equal(ok, true);
  assert.equal(calls, 2);
});

test("confirm: the answer lists the minted number from the receipt while the index catches up", () => {
  const pending = confirmResult([], [69672867441n], false);
  assert.equal(pending.pending, true);
  assert.deepEqual(pending.minted, ["69672867441"]);
  assert.equal(pending.numbers.length, 1);
  assert.match(pending.message ?? "", /within a minute/);

  // once indexed: owned numbers, the new one only once, no message
  const done = confirmResult(["69672867441", "69611112222"], [69672867441n], true);
  assert.equal(done.pending, false);
  assert.equal(done.numbers.length, 2);
  assert.equal(done.message, undefined);
});
