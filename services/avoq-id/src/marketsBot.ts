import { readFileSync, existsSync } from "node:fs";
import { config } from "./config.js";

/**
 * Posts an hourly market summary into the #avoq-markets room as the @avoq service account, so the mobile
 * apps (which do not render room widgets) see live prices too. The web app additionally shows the pinned
 * widget. Disabled unless MATRIX_BOT_TOKEN_FILE (or MATRIX_BOT_TOKEN) is set.
 */
const HS = process.env.MATRIX_HS_URL ?? "http://localhost:8008";
const ALIAS = process.env.MARKETS_ROOM_ALIAS ?? "#avoq-markets:localhost";
const INTERVAL_MS = Number(process.env.MARKETS_POST_INTERVAL_MS ?? 60 * 60_000);

function token(): string | undefined {
  if (process.env.MATRIX_BOT_TOKEN) return process.env.MATRIX_BOT_TOKEN;
  const f = process.env.MATRIX_BOT_TOKEN_FILE;
  if (f && existsSync(f)) return readFileSync(f, "utf8").trim();
  return undefined;
}

async function matrix(path: string, init: RequestInit & { token: string }): Promise<Response> {
  return fetch(`${HS}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${init.token}`, "content-type": "application/json" },
  });
}

async function roomId(t: string): Promise<string | undefined> {
  const r = await matrix(`/_matrix/client/v3/directory/room/${encodeURIComponent(ALIAS)}`, { token: t });
  if (!r.ok) return undefined;
  return ((await r.json()) as { room_id: string }).room_id;
}

interface Coin { name: string; symbol: string; current_price: number; price_change_percentage_24h_in_currency: number | null; market_cap_rank: number }

function fmtPrice(v: number): string {
  return v >= 1 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v.toLocaleString("en-US", { maximumSignificantDigits: 4 });
}
function fmtPct(v: number | null): string {
  if (v == null) return "–";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

/** Provider text is untrusted: escaped before it goes into the HTML body of the message. */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/** First line of every markets post while the token presale is being prepared. */
export const VOQ_URL = "https://presale.avoq.fi/early";
export const VOQ_LINE = `◆ $VOQ (AVOQ) - Presale opens soon · ${VOQ_URL}`;

export function buildSummary(coins: Coin[], asOf: Date, link: string): { body: string; formatted_body: string } {
  const top = coins.slice(0, 10);
  const lines = top.map((c) => `${c.market_cap_rank}. ${c.name} (${c.symbol.toUpperCase()}) $${fmtPrice(c.current_price)} ${fmtPct(c.price_change_percentage_24h_in_currency)}`);
  const body = `${VOQ_LINE}\nMarkets ${asOf.toUTCString().slice(17, 22)} UTC\n${lines.join("\n")}\nFull screen: ${link}`;
  const rows = top
    .map((c) => {
      const p = c.price_change_percentage_24h_in_currency ?? 0;
      const color = p >= 0 ? "#89cff0" : "#ff6b6b";
      return `${c.market_cap_rank}. <b>${esc(c.name)}</b> ${esc(c.symbol.toUpperCase())} · $${fmtPrice(c.current_price)} · <font color="${color}">${fmtPct(c.price_change_percentage_24h_in_currency)}</font>`;
    })
    .join("<br>");
  const voq = `◆ <b>$VOQ</b> (AVOQ) - Presale opens soon · <a href="${VOQ_URL}">${VOQ_URL}</a>`;
  const formatted_body = `${voq}<br><b>Markets</b> · ${asOf.toUTCString().slice(17, 22)} UTC · price and 24h change<br>${rows}<br><a href="${link}">Full screen with charts</a> · data by CoinGecko`;
  return { body, formatted_body };
}

export function startMarketsBot(fetchCoins: () => Promise<Coin[]>): void {
  const t = token();
  if (!t) {
    console.log("[markets-bot] disabled (no MATRIX_BOT_TOKEN)");
    return;
  }
  let lastPosted = 0;
  const tick = async () => {
    try {
      const rid = await roomId(t);
      if (!rid) return console.warn("[markets-bot] room alias not found", ALIAS);
      const coins = await fetchCoins();
      const msg = buildSummary(coins, new Date(), `${config.issuer}/markets`);
      const txn = `markets-${Date.now()}`;
      const r = await matrix(`/_matrix/client/v3/rooms/${encodeURIComponent(rid)}/send/m.room.message/${txn}`, {
        token: t,
        method: "PUT",
        body: JSON.stringify({ msgtype: "m.notice", body: msg.body, format: "org.matrix.custom.html", formatted_body: msg.formatted_body }),
      });
      if (!r.ok) console.warn("[markets-bot] send failed", r.status, await r.text());
      else lastPosted = Date.now();
    } catch (e) {
      console.warn("[markets-bot] tick failed", (e as Error).message);
    }
  };
  // first post shortly after start, then hourly
  setTimeout(tick, 15_000).unref();
  setInterval(() => { if (Date.now() - lastPosted >= INTERVAL_MS - 1000) void tick(); }, INTERVAL_MS).unref();
  console.log(`[markets-bot] enabled: ${ALIAS} every ${INTERVAL_MS / 60000} min`);
}
