import { Router, type Request, type Response, type NextFunction } from "express";
import { recentNewOwnership } from "../display.js";

/**
 * Messenger helpers the apps call with the user's own Matrix access token.
 *
 * POST /api/peer-warning {peer}: should this user see "This number has a new owner since <date>" in the chat with peer?
 * Yes when peer holds a +696 number that changed hands within 30 days AND this user shares a private room (not a public
 * room like #avoq-news) with ANY account that held it in those 30 days (so a wallet in between changes nothing): someone who talked with the old owner and might trust the number.
 * The token is used only for that check against our homeserver (who am I, rooms I share with X) and is never stored.
 */
const HS = () => process.env.MATRIX_HS_URL ?? "http://localhost:8008";
const SERVER = () => process.env.MATRIX_SERVER_NAME ?? "localhost";
const ORIGINS = () => (process.env.WEB_ORIGINS ?? "http://localhost:8080").split(",").map((s) => s.trim());

async function mx(path: string, token: string): Promise<globalThis.Response> {
  return fetch(`${HS()}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
}

async function whoami(token: string): Promise<string | undefined> {
  const r = await mx("/_matrix/client/v3/account/whoami", token);
  if (!r.ok) return undefined;
  return ((await r.json()) as { user_id?: string }).user_id;
}

/** Private rooms (any join rule but public) the token's user shares with `other`. */
export async function sharesPrivateRoom(token: string, other: string): Promise<boolean> {
  const r = await mx(`/_matrix/client/unstable/uk.half-shot.msc2666/user/mutual_rooms?user_id=${encodeURIComponent(other)}`, token);
  if (!r.ok) return false;
  const { joined = [] } = (await r.json()) as { joined?: string[] };
  for (const room of joined.slice(0, 50)) {
    const jr = await mx(`/_matrix/client/v3/rooms/${encodeURIComponent(room)}/state/m.room.join_rules/`, token);
    const rule = jr.ok ? ((await jr.json()) as { join_rule?: string }).join_rule : undefined;
    if (rule !== "public") return true;
  }
  return false;
}

const cache = new Map<string, { at: number; body: unknown }>();

function cors(req: Request, res: Response, next: NextFunction) {
  const o = req.headers.origin;
  if (o && ORIGINS().includes(o)) {
    res.setHeader("access-control-allow-origin", o);
    res.setHeader("vary", "origin");
    res.setHeader("access-control-allow-headers", "authorization, content-type");
    res.setHeader("access-control-allow-methods", "POST, OPTIONS");
    res.setHeader("access-control-max-age", "600");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
}

export function messengerRoutes(): Router {
  const r = Router();
  r.use("/api/peer-warning", cors);
  r.post("/api/peer-warning", async (req, res) => {
    const token = /^Bearer (\S{10,512})$/.exec(req.headers.authorization ?? "")?.[1];
    const peer = String(req.body?.peer ?? "");
    const m = new RegExp(`^@(u_[0-9a-f]{16}):${SERVER().replace(/\./g, "\\.")}$`).exec(peer);
    if (!token) return res.status(401).json({ error: "token required" });
    if (!m) return res.json({ warn: false }); // not an AVOQ account (service account, malformed): nothing to say
    const me = await whoami(token);
    if (!me) return res.status(401).json({ error: "token not valid" });
    const owners = recentNewOwnership(m[1]);
    if (!owners.length) return res.json({ warn: false }); // the usual case: no sale in the last 30 days, no extra calls
    const key = `${me}|${peer}|${owners.map((o) => `${o.number}@${o.since}`).join(",")}`; // a new sale is a new key
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ((hit.body as { warn: boolean }).warn ? 10 * 60_000 : 2 * 60_000)) return res.json(hit.body); // "no" is kept shorter: a shared room may appear later
    let body: { warn: boolean; number?: string; since?: string } = { warn: false };
    // every account that held the number in the last 30 days counts, not only the one before the current owner
    search: for (const o of owners) {
      for (const previous of o.previousUsers.slice(0, 5)) {
        const prev = `@${previous}:${SERVER()}`;
        if (prev === me) continue; // one of the people who sold it
        if (await sharesPrivateRoom(token, prev)) {
          body = { warn: true, number: o.formatted, since: new Date(o.since * 1000).toISOString().slice(0, 10) };
          break search;
        }
      }
    }
    if (cache.size > 10_000) cache.clear();
    cache.set(key, { at: Date.now(), body });
    res.json(body);
  });
  return r;
}
