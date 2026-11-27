# Restore procedure (verified locally with the real scripts)

Two encrypted archives per night (see `avoq-backup.sh`): `avoq-id-<stamp>.tar.zst.age` (kept 14 days) and
`tuwunel-<stamp>.tar.zst.age` (kept one night, up to 26 h, locally and off-host). Recovery point: the last night. Messages older than 72 h
never exist on the server and a Tuwunel archive is at most 24 h old, so no message is ever recoverable beyond 4 days.

## 0. Prerequisites

`age` with the project's private key (offline, owner), `zstd`, `tar`, `sqlite3`, the Tuwunel binary of the same version,
and `infra/backup/avoq-restore-tuwunel.sh`.

## 1. Verify and decrypt

```
cd /var/backups/avoq && shasum -a 256 -c avoq-id-<stamp>.tar.zst.age.sha256 tuwunel-<stamp>.tar.zst.age.sha256
mkdir -p /tmp/restore/avoq-id /tmp/restore/tuwunel
age -d -i <project age key> avoq-id-<stamp>.tar.zst.age | zstd -d | tar -C /tmp/restore/avoq-id -xf -
age -d -i <project age key> tuwunel-<stamp>.tar.zst.age | zstd -d | tar -C /tmp/restore/tuwunel -xf -
```

Contents: `avoq-id/{avoq-id.sqlite, phone-pepper, cookie-key, session-key, oidc-jwks.json, tuwunel-client-secret,
avoq-service.token, avoq-ops.token, etc/}` (`etc/avoq/avoq-id.env` holds every Avoq ID secret) and `tuwunel/{rocksdb-backups/{meta,private,shared_checksum}, media/, etc/}`.

## 2. Avoq ID

```
systemctl stop avoq-id
sqlite3 /tmp/restore/avoq-id/avoq-id.sqlite "pragma integrity_check; select count(*) from users;"
install -o avoq-id -g avoq-id -m 600 /tmp/restore/avoq-id/{avoq-id.sqlite,phone-pepper,cookie-key,session-key,oidc-jwks.json,tuwunel-client-secret,avoq-service.token} /var/lib/avoq-id/
systemctl start avoq-id && curl -fs https://696.avoq.fi/healthz
```

Drill result: `integrity_check` = ok, user and username counts identical to the live database.

## 3. Tuwunel (RocksDB online backup set)

Tuwunel has no restore command; a backup set is merged back into a database directory exactly as upstream documents it
(newest `private/<n>` plus every `shared_checksum/*.sst` renamed to `NNNNNN.sst`). The script does that:

```
systemctl stop tuwunel
mv /var/lib/tuwunel/db /var/lib/tuwunel/db.broken-<date>          # keep the broken copy until the restore is verified
infra/backup/avoq-restore-tuwunel.sh /tmp/restore/tuwunel/rocksdb-backups /var/lib/tuwunel/db
rsync -a /tmp/restore/tuwunel/media/ /var/lib/tuwunel/media/
chown -R tuwunel:tuwunel /var/lib/tuwunel
systemctl start tuwunel
```

Drill result (local stack, Tuwunel 1.8.0 with the Avoq patches): backup set #2 → 285 files, 26 MB; a second Tuwunel
started on that directory answered `/versions`, accepted the existing service-account token (`whoami`), listed the
account's joined rooms and served the rooms' messages. The restore script refuses a non-empty target directory.

## 4. Verify before announcing

- `/_matrix/client/versions` 200, `/healthz` 200, `/.well-known/matrix/support` 200.
- Sign in with an existing beta account on the web app (OIDC round trip proves the Avoq ID keys match Tuwunel's client
  secret), open an existing room, exchange one message with a second account.
- Check the admin room receives `admin_room_notices` again; trigger `systemctl kill --signal=SIGUSR2 tuwunel` once and
  confirm "Created database backup #1" and "Deleted N total files." in the journal.

## 5. Afterwards

Remove `/var/lib/tuwunel/db.broken-<date>` once the restore is verified (it holds the 72 h window too), delete
`/tmp/restore`, note the incident in the ops log.
