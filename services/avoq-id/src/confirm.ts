import { syncNumbers } from "./chain.js";
import { format } from "./numbers.js";

/** Tries of the index right after a confirmed transaction, and the pause before the second one (doubled after). */
export const CONFIRM_SYNC_TRIES = 3;
export const CONFIRM_SYNC_PAUSE_MS = 1_500;

/**
 * Indexes the block of a transaction the user just confirmed. The node provider spreads requests over several nodes,
 * and the one that answers may not have that block yet ("block range extends beyond current head block") or may fail
 * for a moment: a few more tries with a short pause, then false. The periodic sync (every 30 s) picks the block up.
 * Never throws. Logs only the error name: provider errors carry the node URL, and it can hold an access key.
 */
export async function syncAfterReceipt(
  block: bigint,
  sync: (atLeast: bigint) => Promise<unknown> = syncNumbers,
  tries = CONFIRM_SYNC_TRIES,
  pauseMs = CONFIRM_SYNC_PAUSE_MS,
): Promise<boolean> {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      await sync(block);
      return true;
    } catch (err) {
      if (attempt === tries) {
        console.error(`[numbers] index after confirm deferred to the periodic sync (${err instanceof Error ? err.name : "error"})`);
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, pauseMs * 2 ** (attempt - 1)));
    }
  }
  return false;
}

export interface ConfirmResult {
  numbers: string[];
  minted: string[];
  /** True while the new number is confirmed on chain but not in our index yet. */
  pending: boolean;
  message?: string;
}

/**
 * What /portal/confirm answers. The numbers minted by this transaction come from its receipt, so they are listed even
 * when the index has not caught up yet.
 */
export function confirmResult(owned: string[], minted: bigint[], indexed: boolean): ConfirmResult {
  const all = [...new Set([...owned, ...minted.map(String)])];
  return {
    numbers: all.map((n) => format(BigInt(n))),
    minted: minted.map(String),
    pending: !indexed,
    ...(indexed ? {} : { message: "Confirmed on chain. Your number shows in the portal and the messenger within a minute." }),
  };
}
