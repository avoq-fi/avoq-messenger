import Provider, { type Configuration, type KoaContextWithOIDC } from "oidc-provider";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { config } from "./config.js";
import { numbersOwnedBy, userExists, usernameOf, vanityLabel, walletsOf } from "./db.js";
import { displayUsername } from "./username.js";
import { displayNameFor } from "./display.js";
import { holderDisplayName } from "./vanity.js";
import { SqliteAdapter } from "./oidcAdapter.js";

/** ES256 signing key for ID tokens, generated on first start and kept in the data dir. */
function loadJwks(): { keys: object[] } {
  const p = path.join(config.dataDir, "oidc-jwks.json");
  if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
  const jwks = { keys: [{ ...jwk, alg: "ES256", use: "sig", kid: "avoq-id-1" }] };
  writeFileSync(p, JSON.stringify(jwks), { mode: 0o600 });
  return jwks;
}

/** What the homeserver learns about a user: a stable opaque subject and, if they own one, their Avoq number as display name. */
export function claimsFor(userId: string): { sub: string; [k: string]: unknown } {
  const numbers = numbersOwnedBy(walletsOf(userId));
  const primary = numbers[0];
  const username = usernameOf(userId);
  // Display name: the +696 number (holders) or "@username" (everyone else). Clients tell them apart by the "+696" prefix.
  return {
    sub: userId,
    preferred_username: username ?? userId,
    name: displayNameFor(userId), // number, word or @username as the holder chose (display.ts)
    avoq_numbers: numbers,
    avoq_username: username ?? null,
  };
}

export function buildProvider(): Provider {
  const configuration: Configuration = {
    clients: [
      {
        client_id: config.tuwunel.clientId,
        client_secret: config.tuwunel.clientSecret,
        redirect_uris: [config.tuwunel.redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_basic",
        id_token_signed_response_alg: "ES256",
      },
    ],
    adapter: SqliteAdapter,
    jwks: loadJwks() as Configuration["jwks"],
    cookies: { keys: [config.secrets.cookieKey] },
    claims: {
      openid: ["sub"],
      profile: ["name", "preferred_username", "avoq_numbers", "avoq_username"],
    },
    scopes: ["openid", "profile", "offline_access"],
    pkce: { required: () => false },
    features: {
      devInteractions: { enabled: false },
      revocation: { enabled: true },
      rpInitiatedLogout: { enabled: false },
    },
    ttl: {
      AccessToken: 3600,
      AuthorizationCode: 120,
      IdToken: 3600,
      RefreshToken: 30 * 24 * 3600,
      Interaction: 900,
      Session: 14 * 24 * 3600,
      Grant: 30 * 24 * 3600,
    },
    interactions: {
      url: (_ctx: KoaContextWithOIDC, interaction) => `/interaction/${interaction.uid}`,
    },
    async findAccount(_ctx, id) {
      if (!userExists(id)) return undefined;
      return {
        accountId: id,
        async claims() {
          return claimsFor(id);
        },
      };
    },
    renderError: async (ctx, out) => {
      ctx.type = "html";
      ctx.body = `<!doctype html><meta charset="utf-8"><title>AVOQ ID</title><body style="font-family:system-ui;background:#070e1d;color:#fff;padding:2rem"><h1>Sign-in error</h1><pre>${escapeHtml(
        JSON.stringify(out, null, 2),
      )}</pre></body>`;
    },
  };
  const provider = new Provider(config.issuer, configuration);
  provider.proxy = true;
  return provider;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}
