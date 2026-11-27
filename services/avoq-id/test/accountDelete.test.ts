import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, createUser, createSession, hashPhone, linkIdentity, sessionUser, setUsername, upsertNumber, usernameOf, userExists, walletsOf, hasPhone, numberOwner } from "../src/db.js";
import { startSms } from "../src/auth/sms.js";
import { SqliteAdapter } from "../src/oidcAdapter.js";
import { deactivateMatrixUser, deleteAccountData, matrixUserOf, pendingMatrixDeactivations } from "../src/accountDelete.js";

const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { c: number }).c;

test("account deletion removes the phone hash and everything else Avoq ID holds for that account", async () => {
  const phone = "+447700900555";
  const wallet = "0x1111111111111111111111111111111111111111";
  const me = createUser();
  const other = createUser();
  linkIdentity("phone", hashPhone(phone), me);
  linkIdentity("wallet", wallet, me);
  setUsername(me, "erase_me");
  linkIdentity("phone", hashPhone("+447700900556"), other);
  setUsername(other, "stays_here");
  const sid = createSession(me);
  await startSms(phone); // a pending code and a send record for the phone hash
  const grants = new SqliteAdapter("Grant");
  await grants.upsert("g-me", { accountId: me, clientId: "tuwunel" } as never, 600);
  await grants.upsert("g-other", { accountId: other, clientId: "tuwunel" } as never, 600);
  upsertNumber("69612345678", wallet, 1); // public chain mirror: not account data

  const before = pendingMatrixDeactivations();
  const r = deleteAccountData(me);
  assert.equal(r.identities, 2);
  assert.deepEqual(r.wallets, [wallet]);

  const ph = hashPhone(phone);
  assert.equal(userExists(me), false);
  assert.equal(hasPhone(me), false);
  assert.deepEqual(walletsOf(me), []);
  assert.equal(usernameOf(me), undefined);
  assert.equal(sessionUser(sid), undefined);
  assert.equal(count("SELECT COUNT(*) c FROM identities WHERE value = ?", ph), 0, "phone hash gone");
  assert.equal(count("SELECT COUNT(*) c FROM sms_codes WHERE phone_hash = ?", ph), 0);
  assert.equal(count("SELECT COUNT(*) c FROM sms_sends WHERE phone_hash = ?", ph), 0);
  assert.equal(await grants.find("g-me"), undefined, "OIDC rows of the account gone");

  // nothing of another account is touched; the chain mirror stays
  assert.equal(userExists(other), true);
  assert.equal(usernameOf(other), "stays_here");
  assert.notEqual(await grants.find("g-other"), undefined);
  assert.equal(numberOwner("69612345678"), wallet);

  // only the opaque Matrix id waits for the homeserver
  assert.equal(pendingMatrixDeactivations(), before + 1);
  const q = db.prepare("SELECT matrix_user FROM matrix_deactivations WHERE matrix_user = ?").get(matrixUserOf(me)) as { matrix_user: string };
  assert.equal(q.matrix_user, `@${me}:localhost`);
  // the freed username can be taken again
  assert.equal(setUsername(other, "erase_me"), true);
});

test("Matrix deactivation refuses without an ops token or with an unexpected id", async () => {
  delete process.env.MATRIX_OPS_TOKEN;
  delete process.env.MATRIX_OPS_TOKEN_FILE;
  assert.equal((await deactivateMatrixUser("@u_0123456789abcdef:localhost")).ok, false);
  process.env.MATRIX_OPS_TOKEN = "x";
  const bad = await deactivateMatrixUser("@avoq:localhost");
  assert.deepEqual(bad, { ok: false, error: "unexpected user id" });
  delete process.env.MATRIX_OPS_TOKEN;
});
