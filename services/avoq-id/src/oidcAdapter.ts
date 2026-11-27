import type { Adapter, AdapterPayload } from "oidc-provider";
import { db, now } from "./db.js";

/**
 * SQLite adapter for oidc-provider (same semantics as the bundled memory adapter: primary key per
 * model+id, secondary indexes for session uid and device user code, grant membership for revocation).
 * Expired rows are ignored on read and swept periodically.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS oidc (
  model TEXT NOT NULL,
  id TEXT NOT NULL,
  payload TEXT NOT NULL,
  grant_id TEXT,
  uid TEXT,
  user_code TEXT,
  expires_at INTEGER,          -- unix seconds, NULL = no expiry
  consumed_at INTEGER,
  PRIMARY KEY (model, id)
);
CREATE INDEX IF NOT EXISTS oidc_grant ON oidc(grant_id);
CREATE INDEX IF NOT EXISTS oidc_uid ON oidc(uid);
CREATE INDEX IF NOT EXISTS oidc_user_code ON oidc(user_code);
CREATE INDEX IF NOT EXISTS oidc_expires ON oidc(expires_at);
`);

const GRANTABLE = new Set([
  "AccessToken",
  "AuthorizationCode",
  "RefreshToken",
  "DeviceCode",
  "BackchannelAuthenticationRequest",
  "PreAuthorizedCode",
]);

const stmts = {
  upsert: db.prepare(
    `INSERT INTO oidc (model, id, payload, grant_id, uid, user_code, expires_at, consumed_at)
     VALUES (@model, @id, @payload, @grant_id, @uid, @user_code, @expires_at, NULL)
     ON CONFLICT(model, id) DO UPDATE SET payload = excluded.payload, grant_id = excluded.grant_id,
       uid = excluded.uid, user_code = excluded.user_code, expires_at = excluded.expires_at, consumed_at = NULL`,
  ),
  find: db.prepare("SELECT payload, consumed_at, expires_at FROM oidc WHERE model = ? AND id = ?"),
  findByUid: db.prepare("SELECT payload, consumed_at, expires_at FROM oidc WHERE model = ? AND uid = ?"),
  findByUserCode: db.prepare("SELECT payload, consumed_at, expires_at FROM oidc WHERE model = ? AND user_code = ?"),
  consume: db.prepare("UPDATE oidc SET consumed_at = ? WHERE model = ? AND id = ?"),
  destroy: db.prepare("DELETE FROM oidc WHERE model = ? AND id = ?"),
  revokeByGrant: db.prepare("DELETE FROM oidc WHERE grant_id = ?"),
  sweep: db.prepare("DELETE FROM oidc WHERE expires_at IS NOT NULL AND expires_at < ?"),
};

function hydrate(row: { payload: string; consumed_at: number | null; expires_at: number | null } | undefined): AdapterPayload | undefined {
  if (!row) return undefined;
  if (row.expires_at !== null && row.expires_at < now()) return undefined;
  const payload = JSON.parse(row.payload) as AdapterPayload;
  if (row.consumed_at) payload.consumed = row.consumed_at;
  return payload;
}

export class SqliteAdapter implements Adapter {
  constructor(private readonly model: string) {}

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    stmts.upsert.run({
      model: this.model,
      id,
      payload: JSON.stringify(payload),
      grant_id: GRANTABLE.has(this.model) && payload.grantId ? payload.grantId : null,
      uid: this.model === "Session" && payload.uid ? payload.uid : null,
      user_code: payload.userCode ?? null,
      expires_at: typeof expiresIn === "number" ? now() + expiresIn : null,
    });
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    return hydrate(stmts.find.get(this.model, id) as never);
  }

  async findByUid(uid: string): Promise<AdapterPayload | undefined> {
    return hydrate(stmts.findByUid.get(this.model, uid) as never);
  }

  async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
    return hydrate(stmts.findByUserCode.get(this.model, userCode) as never);
  }

  async consume(id: string): Promise<void> {
    stmts.consume.run(now(), this.model, id);
  }

  async destroy(id: string): Promise<void> {
    stmts.destroy.run(this.model, id);
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    stmts.revokeByGrant.run(grantId);
  }
}

export function sweepExpiredOidcRows(): number {
  return stmts.sweep.run(now()).changes;
}
