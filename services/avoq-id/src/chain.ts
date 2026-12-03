import {
  createPublicClient,
  http,
  encodeFunctionData,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "./config.js";
import { findUserByIdentity, getSync, numberOwner, setChainLabel, setSync, upsertNumber } from "./db.js";
import { HoldError, isHeld, takeHold } from "./holds.js";
import { isPremium, randomNational, MIN_ID, NATIONAL_MOD } from "./numbers.js";
import { reservedReason } from "./vanity.js";
import { pushDisplayName, recordTransfer } from "./display.js";

export const publicClient = createPublicClient({ transport: http(config.chain.rpcUrl) });

/** Hand-written ABI subset of AvoqNumbers (kept in sync with the contract). */
export const numbersAbi = parseAbi([
  "function eligibilityOf(address wallet) view returns (uint256)",
  "function creditSize() view returns (uint256)",
  "function creditsOf(address wallet) view returns (uint256)",
  "function creditsUsed(address wallet) view returns (uint256)",
  "function creditsLeft(address wallet) view returns (uint256)",
  "function buyOpensAt() view returns (uint256)",
  "function paidRoom() view returns (uint256)",
  "function MAX_PAID() view returns (uint256)",
  "function price() view returns (uint256)",
  "function chosenPrice() view returns (uint256)",
  "function isOpen() view returns (bool)",
  "function publicRoom() view returns (uint256)",
  "function MAX_SUPPLY() view returns (uint256)",
  "function MIN_HOLD() view returns (uint256)",
  "function genesis(uint256 number) view returns (bool)",
  "function token() view returns (address)",
  "function allocator() view returns (address)",
  "function isAvailable(uint256 number) view returns (bool)",
  "function isPremium(uint256 number) pure returns (bool)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function choose(uint256 number, uint256 deadline, bytes signature, bytes8 label)",
  "function chooseWithPremiumLook(uint256 number, uint256 deadline, bytes signature, bytes8 label)",
  "function buyChosen(uint256 number, uint256 deadline, bytes signature, bytes8 label) payable",
  "function setLabel(uint256 number, bytes8 label)",
  "function labelOf(uint256 number) view returns (bytes8)",
  "function projectNumber(uint256 number) view returns (bool)",
  "function serialOf(uint256 number) view returns (uint256)",
  "function assign(uint256 number, uint256 deadline, bytes signature)",
  "function buy(uint256 number, uint256 deadline, bytes signature) payable",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Genesis(address indexed wallet, uint256 indexed number)",
  "event LabelSet(uint256 indexed number, bytes8 label)",
]);

export const KIND_ORDINARY = 1; // random ordinary with 1 credit (kind 2, random premium, no longer exists)
export const KIND_PAID = 3;
export const KIND_CHOSEN = 4;
export const KIND_PAID_CHOSEN = 5;
export const KIND_CHOSEN_PREMIUM_LOOK = 6; // chooseWithPremiumLook only: a `choose` signature (2 credits) can never spend 4

const tokenAbi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

const allocatorAccount = privateKeyToAccount(config.chain.allocatorPrivateKey);
export const allocatorAddress = allocatorAccount.address;

function contract() {
  return { address: config.chain.numbersAddress, abi: numbersAbi } as const;
}

export interface WalletStatus {
  address: Address;
  eligibility: bigint;
  /** credits the wallet's AVOQ gives now (contract view, without the 24 h rule) */
  credits: number;
  used: number;
  left: number;
}

export async function walletStatus(address: Address): Promise<WalletStatus> {
  const [eligibility, credits, used] = await Promise.all([
    publicClient.readContract({ ...contract(), functionName: "eligibilityOf", args: [address] }),
    publicClient.readContract({ ...contract(), functionName: "creditsOf", args: [address] }),
    publicClient.readContract({ ...contract(), functionName: "creditsUsed", args: [address] }),
  ]);
  const c = Number(credits), u = Number(used);
  return { address, eligibility, credits: c, used: u, left: Math.max(0, c - u) };
}

export async function contractParams() {
  const [head, creditSize, buyOpensAt, paidRoom, maxPaid, price, chosenPrice, alloc, open, room, maxSupply] = await Promise.all([
    publicClient.getBlock({ blockTag: "latest" }), // chain time: what the contract compares buyOpensAt with
    publicClient.readContract({ ...contract(), functionName: "creditSize" }),
    publicClient.readContract({ ...contract(), functionName: "buyOpensAt" }),
    publicClient.readContract({ ...contract(), functionName: "paidRoom" }),
    publicClient.readContract({ ...contract(), functionName: "MAX_PAID" }),
    publicClient.readContract({ ...contract(), functionName: "price" }),
    publicClient.readContract({ ...contract(), functionName: "chosenPrice" }),
    publicClient.readContract({ ...contract(), functionName: "allocator" }),
    publicClient.readContract({ ...contract(), functionName: "isOpen" }),
    publicClient.readContract({ ...contract(), functionName: "publicRoom" }),
    publicClient.readContract({ ...contract(), functionName: "MAX_SUPPLY" }),
  ]);
  return { chainTime: Number(head.timestamp), creditSize, buyOpensAt, paidRoom, maxPaid, price, chosenPrice, allocator: alloc, open, room, maxSupply };
}

export async function isProjectNumber(number: bigint): Promise<boolean> {
  return publicClient.readContract({ ...contract(), functionName: "projectNumber", args: [number] });
}

export async function serialOf(number: bigint): Promise<bigint> {
  return publicClient.readContract({ ...contract(), functionName: "serialOf", args: [number] });
}

/** Numbers minted (Transfer from zero) by our contract in one transaction receipt. */
export function mintedIn(logs: ReadonlyArray<{ address: string; topics: ReadonlyArray<string> }>): bigint[] {
  const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const zero = "0x" + "0".repeat(64);
  return logs
    .filter((l) => l.address.toLowerCase() === config.chain.numbersAddress.toLowerCase() && l.topics[0] === transfer && l.topics[1] === zero && l.topics.length === 4)
    .map((l) => BigInt(l.topics[3] as string));
}

export async function isGenesis(number: bigint): Promise<boolean> {
  return publicClient.readContract({ ...contract(), functionName: "genesis", args: [number] });
}

// ---------------------------------------------------------------- 24 h minimum balance (MIN_HOLD in the contract)

/** First block whose timestamp is >= ts (binary search; about 15 RPC calls). */
async function blockAtOrAfter(ts: bigint, latest: bigint): Promise<bigint> {
  let lo = 0n, hi = latest;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    const b = await publicClient.getBlock({ blockNumber: mid });
    if (b.timestamp < ts) lo = mid + 1n;
    else hi = mid;
  }
  return lo;
}

export interface HoldCheck {
  /** wallet balance that stayed in the wallet for the whole window (minimum over the last MIN_HOLD) */
  heldMin: bigint;
  /** presale tokens owed and not claimed: they cannot move, so they count at once */
  unclaimed: bigint;
  /** heldMin + unclaimed: what the portal treats as eligible for a credit signature */
  effective: bigint;
  /** current balance + unclaimed (what the contract checks at mint time) */
  current: bigint;
  /** earliest unix time at which `current` would count in full if nothing moves meanwhile */
  fullAt: number;
}

/**
 * Eligibility the portal accepts for a credit signature: presale tokens still owed count at once; tokens in the wallet
 * count with the lowest balance they had during the last `holdSeconds`. Rebuilt from the token's Transfer events
 * (fee-on-transfer amounts are what the logs show), walking backwards from the current balance.
 */
export async function holdCheck(wallet: Address, holdSeconds = 24 * 3600): Promise<HoldCheck> {
  const tokenAddress = (await publicClient.readContract({ ...contract(), functionName: "token" })) as Address;
  const [balance, eligibility, latest] = await Promise.all([
    publicClient.readContract({ address: tokenAddress, abi: tokenAbi, functionName: "balanceOf", args: [wallet] }),
    publicClient.readContract({ ...contract(), functionName: "eligibilityOf", args: [wallet] }),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ]);
  const unclaimed = eligibility - balance;
  const head = await publicClient.getBlock({ blockNumber: latest });
  const windowStart = head.timestamp - BigInt(holdSeconds);
  const fromBlock = windowStart > 0n ? await blockAtOrAfter(windowStart, latest) : 0n;
  const [ins, outs] = await Promise.all([
    publicClient.getContractEvents({ address: tokenAddress, abi: tokenAbi, eventName: "Transfer", args: { to: wallet }, fromBlock, toBlock: latest }),
    publicClient.getContractEvents({ address: tokenAddress, abi: tokenAbi, eventName: "Transfer", args: { from: wallet }, fromBlock, toBlock: latest }),
  ]);
  type Ev = { block: bigint; index: number; delta: bigint };
  const evs: Ev[] = [
    ...ins.map((l) => ({ block: l.blockNumber as bigint, index: l.logIndex as number, delta: l.args.value as bigint })),
    ...outs.map((l) => ({ block: l.blockNumber as bigint, index: l.logIndex as number, delta: -(l.args.value as bigint) })),
  ].sort((a, b) => (a.block === b.block ? b.index - a.index : a.block > b.block ? -1 : 1)); // newest first
  let bal = balance;
  let min = balance;
  let lastBelowBlock: bigint | null = null; // newest event after which the balance had just risen to its current level
  for (const e of evs) {
    const before = bal - e.delta;
    if (before < balance && lastBelowBlock === null) lastBelowBlock = e.block;
    if (before < min) min = before;
    bal = before;
  }
  let fullAt = 0;
  if (lastBelowBlock !== null) {
    const b = await publicClient.getBlock({ blockNumber: lastBelowBlock });
    fullAt = Number(b.timestamp) + holdSeconds;
  }
  const heldMin = min < 0n ? 0n : min;
  return { heldMin, unclaimed, effective: heldMin + unclaimed, current: balance + unclaimed, fullAt };
}

/**
 * Signature deadline in chain time. Holds are kept in wall-clock time; the contract compares the deadline with
 * block.timestamp. On mainnet the two agree within seconds; on a local or forked chain moved forward with
 * evm_increaseTime the chain runs ahead, and the deadline moves with it (never more than the hold length ahead).
 */
export async function chainDeadline(wallDeadline: bigint): Promise<bigint> {
  const head = await publicClient.getBlock({ blockTag: "latest" });
  const skew = head.timestamp - BigInt(Math.floor(Date.now() / 1000));
  return skew > 0n ? wallDeadline + skew : wallDeadline;
}

/** Whole credits an amount of AVOQ gives (same rule as the contract's creditsOf). */
export function creditsFromAmount(amount: bigint, creditSize: bigint): number {
  return creditSize > 0n ? Number(amount / creditSize) : 0;
}

/** Credits a mint costs: 1 random ordinary, 2 ordinary of choice, 4 premium of choice or any number of choice with
 *  premium looks (as in AvoqNumbers; premium looks = look level 3). */
export function creditCost(path: "assign" | "choose", premium: boolean, premiumLook = false): number {
  return path === "assign" ? 1 : premium || premiumLook ? 4 : 2;
}

/** ETH paths are open: presale open, the 24 h head start over, and numbers left under the ETH cap. */
export function buyState(p: { open: boolean; buyOpensAt: bigint; paidRoom: bigint; chainTime?: number }, nowSec = p.chainTime ?? Math.floor(Date.now() / 1000)):
  { ok: true } | { ok: false; reason: "closed" | "headstart" | "soldout"; opensAt?: number } {
  if (!p.open) return { ok: false, reason: "closed" };
  if (p.buyOpensAt === 0n || BigInt(nowSec) < p.buyOpensAt) return { ok: false, reason: "headstart", opensAt: Number(p.buyOpensAt) };
  if (p.paidRoom === 0n) return { ok: false, reason: "soldout" };
  return { ok: true };
}

export { HoldError };

export async function isAvailableOnChain(number: bigint): Promise<boolean> {
  return publicClient.readContract({ ...contract(), functionName: "isAvailable", args: [number] });
}

/** EIP-712 allocator signature accepted by every AvoqNumbers mint path. */
export async function signAssignment(wallet: Address, number: bigint, kind: number, deadline: bigint): Promise<Hex> {
  return allocatorAccount.signTypedData({
    domain: {
      name: "AvoqNumbers",
      version: "1",
      chainId: config.chain.chainId,
      verifyingContract: config.chain.numbersAddress,
    },
    types: {
      Assignment: [
        { name: "wallet", type: "address" },
        { name: "number", type: "uint256" },
        { name: "kind", type: "uint8" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Assignment",
    message: { wallet, number, kind, deadline },
  });
}

/**
 * Pick a random free ORDINARY number (random numbers are never premium: premium only by choice, 4 credits),
 * reserve it for the user, and return it. Randomness comes from the server CSPRNG, so the user has no
 * influence over which number they get.
 */
export async function pickRandomFreeNumber(userId: string, kind: number, wallet: string): Promise<{ number: bigint; deadline: bigint }> {
  for (let i = 0; i < 200; i++) {
    const n = randomNational();
    if (isPremium(n)) continue;
    const id = MIN_ID + BigInt(n);
    const s = id.toString();
    if (isHeld(s) || numberOwner(s) || reservedReason(id)) continue;
    if (!(await isAvailableOnChain(id))) continue;
    return { number: id, deadline: takeHold(wallet, userId, s, kind) }; // HoldError (one active hold) propagates
  }
  throw new Error("could not find a free number, try again");
}


/** "SATOSHI1" -> 0x5341544f53484931 (bytes8); empty -> zero. */
export function labelBytes(word: string | null | undefined): Hex {
  const w = (word ?? "").toUpperCase();
  if (!w) return "0x0000000000000000";
  return ("0x" + Buffer.from(w.padEnd(8, "\0").slice(0, 8), "latin1").toString("hex")) as Hex;
}

function labelFromBytes(b: Hex): string | null {
  const s = Buffer.from(b.slice(2), "hex").toString("latin1").replace(/\0+$/, "");
  return s.length ? s : null;
}

export function txFor(kind: "choose" | "chooseWithPremiumLook" | "assign" | "buy" | "buyChosen" | "setLabel", args: {
  number: bigint;
  deadline?: bigint;
  signature?: Hex;
  value?: bigint;
  label?: string | null;
}): { to: Address; data: Hex; value: string } {
  let data: Hex;
  if (kind === "choose" || kind === "chooseWithPremiumLook" || kind === "buyChosen") {
    data = encodeFunctionData({
      abi: numbersAbi,
      functionName: kind,
      args: [args.number, args.deadline as bigint, args.signature as Hex, labelBytes(args.label)],
    });
  } else if (kind === "setLabel") {
    data = encodeFunctionData({ abi: numbersAbi, functionName: "setLabel", args: [args.number, labelBytes(args.label)] });
  } else if (kind === "assign") {
    data = encodeFunctionData({
      abi: numbersAbi,
      functionName: "assign",
      args: [args.number, args.deadline as bigint, args.signature as Hex],
    });
  } else {
    data = encodeFunctionData({
      abi: numbersAbi,
      functionName: "buy",
      args: [args.number, args.deadline as bigint, args.signature as Hex],
    });
  }
  return { to: config.chain.numbersAddress, data, value: "0x" + (args.value ?? 0n).toString(16) };
}

/** Index Transfer events into the numbers table (owner per number). Idempotent, resumable. */
const blockTimes = new Map<bigint, number>();
async function blockTime(n: bigint): Promise<number> {
  let t = blockTimes.get(n);
  if (t === undefined) {
    t = Number((await publicClient.getBlock({ blockNumber: n })).timestamp);
    if (blockTimes.size > 5000) blockTimes.clear();
    blockTimes.set(n, t);
  }
  return t;
}

/**
 * How far behind the head the regular sync stops. The node provider spreads requests over several nodes, and one that is
 * a block or two behind refuses eth_getLogs up to the head another node reported ("block range extends beyond current
 * head block"). Three blocks (about 36 s) is enough for that and still indexes a new owner within a minute.
 */
export const SYNC_LAG_BLOCKS = 3n;

/**
 * Last block a sync reads: SYNC_LAG_BLOCKS below the head, never below zero. A block given by the caller (the receipt
 * of a mint it just watched) is read even when it is newer, so that number shows at once.
 */
export function syncTarget(head: bigint, atLeast?: bigint): bigint {
  const safe = head > SYNC_LAG_BLOCKS ? head - SYNC_LAG_BLOCKS : 0n;
  return atLeast !== undefined && atLeast > safe ? atLeast : safe;
}

export async function syncNumbers(atLeast?: bigint): Promise<{ from: bigint; to: bigint; events: number }> {
  // cacheTime 0: viem caches the block number for a few seconds, which made a sync right after a receipt stop one
  // block short and miss the freshly minted number
  const head = await publicClient.getBlockNumber({ cacheTime: 0 });
  const latest = syncTarget(head, atLeast);
  // one-time backfill: the ownership history (number_transfers) is newer than the index, so read every event once more
  if (!getSync("transfers_v1")) {
    setSync("numbers_block", config.chain.deployBlock.toString());
    setSync("transfers_v1", "1");
  }
  const from = BigInt(getSync("numbers_block") ?? config.chain.deployBlock.toString());
  if (latest < from) return { from, to: latest, events: 0 };
  let count = 0;
  const step = 5_000n;
  const touched = new Set<string>(); // accounts whose display name changes: new owner, previous owner, new word
  for (let start = from; start <= latest; start += step) {
    const end = start + step - 1n > latest ? latest : start + step - 1n;
    const logs = await publicClient.getContractEvents({
      ...contract(),
      eventName: "Transfer",
      fromBlock: start,
      toBlock: end,
    });
    for (const log of logs) {
      const id = log.args.tokenId as bigint;
      upsertNumber(id.toString(), log.args.to as string, Number(log.blockNumber));
      const at = await blockTime(log.blockNumber as bigint);
      for (const a of recordTransfer({ number: id.toString(), from: log.args.from as string, to: log.args.to as string, at, block: Number(log.blockNumber), logIndex: Number(log.logIndex) })) touched.add(a);
      count++;
    }
    const gen = await publicClient.getContractEvents({ ...contract(), eventName: "Genesis", fromBlock: start, toBlock: end });
    for (const g of gen) setSync(`genesis:${(g.args.number as bigint).toString()}`, "1");
    const labels = await publicClient.getContractEvents({ ...contract(), eventName: "LabelSet", fromBlock: start, toBlock: end });
    for (const l of labels) {
      const n = (l.args.number as bigint).toString();
      setChainLabel(n, labelFromBytes(l.args.label as Hex));
      const owner = numberOwner(n);
      const acct = owner ? findUserByIdentity("wallet", owner) : undefined;
      if (acct) touched.add(acct);
    }
    setSync("numbers_block", (end + 1n).toString());
  }
  for (const a of touched) await pushDisplayName(a); // shows at once, without waiting for the next login
  return { from, to: latest, events: count };
}

export { MIN_ID, NATIONAL_MOD };
