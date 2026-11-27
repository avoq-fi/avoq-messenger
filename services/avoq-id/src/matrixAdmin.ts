import { existsSync, readFileSync } from "node:fs";

/**
 * Commands to the homeserver's admin room, sent by the dedicated ops admin account (Tuwunel has no admin HTTP API).
 * Used for account deactivation and for setting display names (`users set-profile-key`, Tuwunel 1.9.x).
 */
export const HS = () => process.env.MATRIX_HS_URL ?? "http://localhost:8008";
export const SERVER = () => process.env.MATRIX_SERVER_NAME ?? "localhost";

export function opsToken(): string | undefined {
  if (process.env.MATRIX_OPS_TOKEN) return process.env.MATRIX_OPS_TOKEN;
  const f = process.env.MATRIX_OPS_TOKEN_FILE;
  if (f && existsSync(f)) return readFileSync(f, "utf8").trim();
  return undefined;
}

export async function matrix(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${HS()}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
}

let adminRoom: string | undefined;
let seq = 0;

export interface AdminResult { ok: boolean; error?: string }

/**
 * Sends one admin command and waits (up to ~10 s) for the server's answer about `subject` (a Matrix user id).
 * `ok` / `fail` are matched against the answer that names the subject or replies to the command.
 */
export async function adminCommand(command: string, subject: string, ok: RegExp, fail = /error|failed|not allowed|invalid/i): Promise<AdminResult> {
  const token = opsToken();
  if (!token) return { ok: false, error: "no MATRIX_OPS_TOKEN_FILE configured" };
  if (/[\r\n]/.test(command)) return { ok: false, error: "command must be one line" };
  try {
    if (!adminRoom) {
      const rr = await matrix(`/_matrix/client/v3/directory/room/${encodeURIComponent(`#admins:${SERVER()}`)}`, token);
      if (!rr.ok) return { ok: false, error: `admin room: ${rr.status}` };
      adminRoom = ((await rr.json()) as { room_id: string }).room_id;
    }
    const rid = encodeURIComponent(adminRoom);
    const sent = await matrix(`/_matrix/client/v3/rooms/${rid}/send/m.room.message/avoq-${Date.now()}-${++seq}`, token, {
      method: "PUT",
      body: JSON.stringify({ msgtype: "m.text", body: `!admin ${command}` }),
    });
    if (!sent.ok) return { ok: false, error: `send: ${sent.status}` };
    const { event_id } = (await sent.json()) as { event_id: string };
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const m = await matrix(`/_matrix/client/v3/rooms/${rid}/messages?dir=b&limit=20`, token);
      if (!m.ok) continue;
      const { chunk } = (await m.json()) as { chunk: { event_id: string; content?: { body?: string; "m.relates_to"?: { "m.in_reply_to"?: { event_id?: string } } } }[] };
      for (const ev of chunk) {
        if (ev.event_id === event_id) break; // older than our command: not the answer
        const body = ev.content?.body ?? "";
        const isReply = ev.content?.["m.relates_to"]?.["m.in_reply_to"]?.event_id === event_id;
        if (!body.includes(subject) && !isReply) continue;
        if (ok.test(body)) return { ok: true };
        if (isReply && fail.test(body)) return { ok: false, error: body.slice(0, 200) };
      }
    }
    return { ok: false, error: "no confirmation from the homeserver" };
  } catch (e) {
    adminRoom = undefined;
    return { ok: false, error: (e as Error).message };
  }
}
