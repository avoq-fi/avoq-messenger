import { readFileSync } from "node:fs";
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { config } from "./config.js";
import { publicClient } from "./chain.js";

/**
 * Looks of a number (AvoqNumberLooks): the material the owner picked and whether the Genesis mark shows. The picture on
 * chain is pre-rendered media per material; the live 3D card in the portal draws the same material from its preset in
 * public/avoq/card/materials.json.
 */
export const looksAbi = parseAbi([
  "function materialCount() view returns (uint256)",
  "function material(uint32 id) view returns ((bytes32 folder, uint8 level, uint32 seq, bytes24 name))",
  "function lookOf(uint256 number) view returns (uint32 material_, uint32 background_, bool hideGenesis)",
  "function genesisShown(uint256 number, bool isGenesis) view returns (bool)",
  "function pick(uint256 number, uint32 materialId, uint32 backgroundId, bool hideGenesis)",
]);
const numbersLooksAbi = parseAbi([
  "function looks() view returns (address)",
  "function levelOf(uint256 number) view returns (uint8)",
  "function genesis(uint256 number) view returns (bool)",
]);

export const LEVEL_NAMES = ["", "random", "chosen", "premium", "Genesis"] as const;

let looksAddr: Address | undefined;
export async function looksAddress(): Promise<Address> {
  looksAddr ??= await publicClient.readContract({ address: config.chain.numbersAddress, abi: numbersLooksAbi, functionName: "looks" });
  return looksAddr;
}

export interface Material { id: number; name: string; level: number }

const nameText = (b: Hex) => Buffer.from(b.slice(2), "hex").toString("latin1").replace(/\0+$/, "");

let cache: { at: number; list: Material[] } | undefined;
/** Every material of every collection, id 0 = DEFAULT. Collections are add-only, so a short cache is safe. */
export async function materials(): Promise<Material[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.list;
  const address = await looksAddress();
  const n = Number(await publicClient.readContract({ address, abi: looksAbi, functionName: "materialCount" }));
  const items = await Promise.all(
    Array.from({ length: n }, (_, id) => publicClient.readContract({ address, abi: looksAbi, functionName: "material", args: [id] })),
  );
  const list = items.map((it, id) => ({ id, name: nameText(it.name), level: it.level }));
  cache = { at: Date.now(), list };
  return list;
}

export async function levelOf(number: bigint): Promise<number> {
  return publicClient.readContract({ address: config.chain.numbersAddress, abi: numbersLooksAbi, functionName: "levelOf", args: [number] });
}

/** Same rule as AvoqNumberLooks._checkAllowed: Genesis materials need a Genesis number, others the number's level. */
export function allowed(m: Material, numberLevel: number, isGenesis: boolean): boolean {
  if (m.id === 0) return true;
  return m.level === 4 ? isGenesis : numberLevel >= m.level;
}

export interface CardLook { materialId: number; material: string; hideGenesis: boolean; genesisShown: boolean }

export async function lookOf(number: bigint, isGenesis: boolean): Promise<CardLook> {
  const address = await looksAddress();
  const [[m, , hide], list] = await Promise.all([
    publicClient.readContract({ address, abi: looksAbi, functionName: "lookOf", args: [number] }),
    materials(),
  ]);
  const material = m === 0 ? "" : (list[m]?.name ?? "");
  return { materialId: m, material, hideGenesis: hide, genesisShown: isGenesis && !hide };
}

export async function pickTx(number: bigint, materialId: number, hideGenesis: boolean): Promise<{ to: Address; data: Hex }> {
  return {
    to: await looksAddress(),
    data: encodeFunctionData({ abi: looksAbi, functionName: "pick", args: [number, materialId, 0, hideGenesis] }),
  };
}

// ---------------------------------------------------------------- presets for the live card

type Preset = Record<string, number | number[] | string>;
let presets: Record<string, Preset> | undefined;
function catalog(): Record<string, Preset> {
  presets ??= JSON.parse(readFileSync(new URL("../public/avoq/card/materials.json", import.meta.url), "utf8")) as Record<string, Preset>;
  return presets;
}

/** The card's look preset for a material name, reduced to numbers and an "r,g,b" string (it is written into a script). */
export function presetFor(name: string): Preset | null {
  const p = catalog()[name];
  if (!p) return null;
  const out: Preset = {};
  for (const [k, v] of Object.entries(p)) {
    if (!/^[a-zA-Z]{1,8}$/.test(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))) out[k] = v;
    else if (k === "au" && typeof v === "string" && /^\d{1,3},\d{1,3},\d{1,3}$/.test(v)) out[k] = v;
  }
  return out;
}

export function hasPreset(name: string): boolean {
  return name in catalog();
}
