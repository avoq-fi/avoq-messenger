import { randomBytes } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v !== undefined && v !== "") return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing env ${name}`);
}

/**
 * Development mode is OFF unless AVOQ_ID_DEV is exactly "1" (fail closed): a host that forgets the variable runs as
 * production (no dev wallet, no on-page codes, secure cookies) instead of silently opening the development helpers.
 */
const devMode = process.env.AVOQ_ID_DEV === "1";

/** Anvil account #9, a key everybody knows. Usable ONLY in development mode, against a local chain. */
const DEV_ALLOCATOR_KEY = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6";

/**
 * The allocator signs every mint. Outside development mode there is no fallback: the service refuses to start without
 * its own key, and refuses the well-known development key too.
 */
function allocatorKey(): `0x${string}` {
  const v = process.env.ALLOCATOR_PRIVATE_KEY ?? "";
  if (devMode) return (v || DEV_ALLOCATOR_KEY) as `0x${string}`;
  if (!v) throw new Error("missing env ALLOCATOR_PRIVATE_KEY (required unless AVOQ_ID_DEV=1)");
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error("ALLOCATOR_PRIVATE_KEY must be 0x followed by 64 hex characters");
  if (v.toLowerCase() === DEV_ALLOCATOR_KEY) throw new Error("ALLOCATOR_PRIVATE_KEY is the public development key; set the service's own key");
  return v as `0x${string}`;
}

const dataDir = env("AVOQ_ID_DATA_DIR", path.resolve(process.cwd(), "data"));
mkdirSync(dataDir, { recursive: true });

/** Read a secret from the data dir, generating it on first start (dev convenience; production supplies env). */
function persistedSecret(file: string, envName: string, bytes = 32): string {
  if (process.env[envName]) return process.env[envName] as string;
  const p = path.join(dataDir, file);
  if (existsSync(p)) return readFileSync(p, "utf8").trim();
  const s = randomBytes(bytes).toString("hex");
  writeFileSync(p, s, { mode: 0o600 });
  return s;
}

/** Shortest accepted pepper, cookie key or session key outside development mode (32 random bytes in hex are 64). */
const MIN_SECRET_CHARS = 32;

/**
 * The pepper and the cookie and session keys. Development mode keeps the convenience above. Outside it the service
 * fails closed: it never invents one of these, because a silently generated pepper cuts every account off from its
 * phone or Telegram hash, and generated cookie keys sign everybody out. The value comes from the environment, or from
 * the file an existing installation already has in its data directory. Too short, a placeholder, or an environment
 * value that differs from the file this installation already uses: the service refuses to start.
 */
function requiredSecret(file: string, envName: string): string {
  if (devMode) return persistedSecret(file, envName);
  const fromEnv = (process.env[envName] ?? "").trim();
  const p = path.join(dataDir, file);
  const fromFile = existsSync(p) ? readFileSync(p, "utf8").trim() : "";
  const v = fromEnv || fromFile;
  if (!v) throw new Error(`missing env ${envName} (required unless AVOQ_ID_DEV=1; it is never generated in production)`);
  if (v.length < MIN_SECRET_CHARS) throw new Error(`${envName} is too short: at least ${MIN_SECRET_CHARS} characters (use 32 random bytes in hex)`);
  if (/[<>\s]/.test(v) || /^(.)\1*$/.test(v)) throw new Error(`${envName} looks like a placeholder; set a random value (32 random bytes in hex)`);
  if (fromEnv && fromFile && fromEnv !== fromFile) {
    throw new Error(`${envName} differs from ${file} in the data directory, which this installation already uses; keep the old value (changing it cuts accounts off or signs everyone out)`);
  }
  return v;
}

/** +696 features (portal actions, wallet sign-in) exist only once the AvoqNumbers contract is configured. */
export function numbersLive(): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(config.chain.numbersAddress) && !/^0x0{40}$/.test(config.chain.numbersAddress);
}

export const config = {
  dataDir,
  dbPath: env("AVOQ_ID_DB", path.join(dataDir, "avoq-id.sqlite")),
  port: Number(env("AVOQ_ID_PORT", "4100")),
  // Loopback only: the reverse proxy on the same host is the one way in. Set AVOQ_ID_BIND only for a test device on the LAN.
  bind: env("AVOQ_ID_BIND", "127.0.0.1"),
  issuer: env("AVOQ_ID_ISSUER", "http://localhost:4100"),
  devMode,

  // The homeserver as an OIDC relying party
  tuwunel: {
    clientId: env("TUWUNEL_CLIENT_ID", "tuwunel"),
    clientSecret: persistedSecret("tuwunel-client-secret", "TUWUNEL_CLIENT_SECRET"),
    redirectUri: env(
      "TUWUNEL_REDIRECT_URI",
      "http://localhost:8008/_matrix/client/unstable/login/sso/callback/tuwunel",
    ),
  },

  // Chain
  chain: {
    rpcUrl: env("RPC_URL", "http://127.0.0.1:8545"),
    chainId: Number(env("CHAIN_ID", "31337")),
    numbersAddress: env("NUMBERS_ADDRESS", "0x0000000000000000000000000000000000000000") as `0x${string}`,
    deployBlock: BigInt(env("NUMBERS_DEPLOY_BLOCK", "0")),
    // Development mode: anvil account #9 unless set. Otherwise: a fresh key held only by this service, required at start.
    allocatorPrivateKey: allocatorKey(),
  },

  sms: {
    provider: env("SMS_PROVIDER", "console"), // console (dev only) | none (no phone sign-in) | telegram-gateway | twilio (later)
    codeTtlSeconds: 300,
    maxAttempts: 5,
    maxPerPhonePerHour: 5,
  },

  // Sign-in through our own Telegram bot (free, no phone number stored): the page hands out a one-time start link,
  // the bot answers it with a 6-digit code in the user's Telegram, the user types the code on the page.
  telegramLogin: {
    botToken: process.env.TELEGRAM_LOGIN_BOT_TOKEN ?? "",
    botUsername: (process.env.TELEGRAM_LOGIN_BOT_USERNAME ?? "").replace(/^@/, ""),
    linkTtlSeconds: 600,
    codeTtlSeconds: 300,
    maxAttempts: 5,
    maxCodesPerUserPerHour: 5,
  },

  secrets: {
    phonePepper: requiredSecret("phone-pepper", "PHONE_PEPPER"),
    cookieKey: requiredSecret("cookie-key", "COOKIE_KEY"),
    sessionKey: requiredSecret("session-key", "SESSION_KEY"),
  },

  siwe: {
    domain: env("SIWE_DOMAIN", "localhost:4100"),
    statement: "Sign in to AVOQ with your wallet. This proves you control the wallet and costs nothing.",
    nonceTtlSeconds: 600,
  },

  allocation: {
    reservationSeconds: 15 * 60,
    signatureSeconds: 15 * 60,
  },
};
