#!/bin/sh
# Nightly backup of everything the beta cannot recreate, as TWO age-encrypted archives with different lifetimes:
#
#   avoq-id-<stamp>.tar.zst.age   kept KEEP_DAYS_ID   (default 14 days)
#       SQLite (accounts, phone identities as HMAC, usernames, invites, OIDC state) via sqlite3 .backup, plus the data-dir
#       secrets (pepper, cookie/session keys, OIDC signing key, Tuwunel client secret, service token). Losing the pepper
#       or the signing key means every user signs in again and phone identities can no longer be matched.
#   tuwunel-<stamp>.tar.zst.age   kept KEEP_DAYS_TUWUNEL (default 1 day)
#       The whole RocksDB backup set (accounts, devices, room state, cross-signing, key backups AND the messages still
#       within the 72 h window) plus the media directory. Honest retention arithmetic: a message lives at most 72 h on the
#       live server, plus up to 26 h in the encrypted backup rotation (the hourly RocksDB set on the server, one only,
#       then one nightly archive that the next night's run deletes), so at most 72 h + 26 h anywhere. The same must hold
#       off-host: disable versioning, soft delete and trash on the bucket and let BACKUP_PRUNE_REMOTE delete old archives
#       every night (see infra/README.md); a provider lifecycle rule alone may run late.
#
# Off-host copies follow the SAME lifetimes, enforced by this script every night: BACKUP_PRUNE_REMOTE deletes the
# tuwunel-* archives after 23 h and BACKUP_PRUNE_REMOTE_ID deletes the avoq-id-* archives after KEEP_DAYS_ID days (the
# "overwritten within 14 days" promise to people who delete their account). When BACKUP_UPLOAD is set, both are required:
# the backup is still written, but the run ends with an error so the missing prune is noticed.
#
# The plain copies exist only in a private work directory (mode 700) that is removed however the script ends: normal
# exit, error, or a signal (INT, TERM, HUP). A directory left by a run that was killed outright (power loss, SIGKILL) is
# removed at the start of the next run; avoq-backup.service adds PrivateTmp, so systemd also discards it.
#
# Retention never depends on the rest of the run: the local and off-host pruning below runs from the exit handler, so
# it happens on EVERY exit, also when the database copy, the encryption or the upload failed (a failed upload is
# reported and ends the run with an error, but it no longer stops the script before old archives are removed).
#
# Paths are environment-configurable so the same script runs the local restore drill (see restore.md).
set -eu
umask 077
BACKUP_DIR="${BACKUP_DIR:-/var/backups/avoq}"
AGE_RECIPIENT="${AGE_RECIPIENT:?set AGE_RECIPIENT to the project age public key}"   # private key stays offline
KEEP_DAYS_ID="${KEEP_DAYS_ID:-14}"
KEEP_DAYS_TUWUNEL="${KEEP_DAYS_TUWUNEL:-1}"
BACKUP_UPLOAD="${BACKUP_UPLOAD:-}"                  # e.g. "rclone copy --no-traverse {} remote:bucket" ({} = one file, run per file); empty = local only
BACKUP_PRUNE_REMOTE="${BACKUP_PRUNE_REMOTE:-}"      # e.g. "rclone delete --min-age 23h --include 'tuwunel-*' remote:bucket" (runs every night)
BACKUP_PRUNE_REMOTE_ID="${BACKUP_PRUNE_REMOTE_ID:-}" # e.g. "rclone delete --min-age 14d --include 'avoq-id-*' remote:bucket" (same days as KEEP_DAYS_ID)
AVOQ_ID_DIR="${AVOQ_ID_DIR:-/var/lib/avoq-id}"
AVOQ_ID_DB="${AVOQ_ID_DB:-$AVOQ_ID_DIR/avoq-id.sqlite}"
TUWUNEL_BACKUPS="${TUWUNEL_BACKUPS:-/var/lib/tuwunel/backups}"   # database_backup_path in tuwunel.toml
TUWUNEL_MEDIA="${TUWUNEL_MEDIA:-/var/lib/tuwunel/media}"
ETC_DIRS="${ETC_DIRS:-/etc/tuwunel /etc/avoq /etc/caddy}"   # /etc/avoq holds avoq-id.env (every Avoq ID secret), backup.env, monitor.env
SIGNAL_CMD="${SIGNAL_CMD:-systemctl kill --signal=SIGUSR2 tuwunel.service}"   # makes Tuwunel write a fresh backup set
SIGNAL_WAIT="${SIGNAL_WAIT:-20}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_PARENT="${TMPDIR:-/tmp}"
# a work directory left behind by a run that was killed outright: remove it before anything else
find "$TMP_PARENT" -maxdepth 1 -type d -name 'avoq-backup.*' -user "$(id -u)" -mmin +60 -exec rm -rf {} + 2>/dev/null || true
WORK="$(mktemp -d "$TMP_PARENT/avoq-backup.XXXXXXXX")"
cleanup() { rm -rf "$WORK"; }
status=0

# ---- retention: local and off-host, on every exit path (see finish) ----------------------------------------------
retain() {
  # -mtime +(N-1) = older than N full days (find counts whole days: "+N" would keep an archive until day N+1)
  find "$BACKUP_DIR" -name 'avoq-id-*.age*' -mtime +"$((KEEP_DAYS_ID - 1))" -delete || status=1
  # 23 h, not 24 h: the next nightly run comes about 24 h later, so last night's archive is always gone by then
  find "$BACKUP_DIR" -name 'tuwunel-*.age*' -mmin +"$((KEEP_DAYS_TUWUNEL * 1440 - 60))" -delete || status=1
  if [ -n "$BACKUP_PRUNE_REMOTE" ]; then sh -c "$BACKUP_PRUNE_REMOTE" || { echo "warning: remote prune of tuwunel-* failed" >&2; status=1; }; fi
  if [ -n "$BACKUP_PRUNE_REMOTE_ID" ]; then sh -c "$BACKUP_PRUNE_REMOTE_ID" || { echo "warning: remote prune of avoq-id-* failed" >&2; status=1; }; fi
  if [ -n "$BACKUP_UPLOAD" ] && { [ -z "$BACKUP_PRUNE_REMOTE" ] || [ -z "$BACKUP_PRUNE_REMOTE_ID" ]; }; then
    echo "ERROR: BACKUP_UPLOAD is set but BACKUP_PRUNE_REMOTE and/or BACKUP_PRUNE_REMOTE_ID is not: off-host archives would outlive their promised lifetime (tuwunel 23 h, avoq-id ${KEEP_DAYS_ID} d)" >&2
    status=1
  fi
  echo "retention applied: avoq-id ${KEEP_DAYS_ID} d, tuwunel ${KEEP_DAYS_TUWUNEL} d (72 h live + up to 26 h encrypted)"
}
finish() {
  rc=$?
  trap - EXIT
  set +e                           # nothing in here may stop the pruning or the removal of the plain copies
  [ -d "$BACKUP_DIR" ] && retain
  cleanup
  [ "$rc" -eq 0 ] && rc=$status
  [ "$rc" -eq 0 ] || echo "backup run ended with an error (exit $rc); retention was applied all the same" >&2
  exit "$rc"
}
trap finish EXIT                  # every exit path, also `set -e` failures
trap 'exit 130' INT               # a signal ends the script through exit, so the EXIT trap still runs
trap 'exit 143' TERM
trap 'exit 129' HUP
mkdir -p "$BACKUP_DIR" "$WORK/avoq-id" "$WORK/tuwunel" "$WORK/etc"

encrypt() { # $1 = source dir inside $WORK, $2 = archive name
  out="$BACKUP_DIR/$2-$STAMP.tar.zst.age"
  tar -C "$WORK/$1" -cf - . | zstd -q -T0 | age -r "$AGE_RECIPIENT" -o "$out"
  (cd "$BACKUP_DIR" && shasum -a 256 "$(basename "$out")" > "$out.sha256")
  echo "backup written: $out ($(du -h "$out" | cut -f1))"
  if [ -n "$BACKUP_UPLOAD" ]; then upload "$out" "$out.sha256" && echo "uploaded $2" || { echo "warning: upload of $2 failed" >&2; status=1; }; fi
  return 0
}

# A failed upload never ends the run: the archive stays local, the run is marked failed, retention still follows.
# With "{}" in BACKUP_UPLOAD the command runs once per file with the path in its place; without it the files are
# appended to the command (for an uploader that takes several files).
upload() {
  case "$BACKUP_UPLOAD" in
    *"{}"*) for f in "$@"; do sh -c "$(printf '%s' "$BACKUP_UPLOAD" | sed "s|{}|'$f'|g")" || return 1; done ;;
    *) $BACKUP_UPLOAD "$@" || return 1 ;;
  esac
}

# ---- Avoq ID (consistent copy while running) --------------------------------------------------------------
sqlite3 "$AVOQ_ID_DB" ".backup '$WORK/avoq-id/avoq-id.sqlite'"
for f in phone-pepper cookie-key session-key oidc-jwks.json tuwunel-client-secret avoq-service.token avoq-ops.token; do
  [ -f "$AVOQ_ID_DIR/$f" ] && cp -p "$AVOQ_ID_DIR/$f" "$WORK/avoq-id/"
done
for d in $ETC_DIRS; do [ -d "$d" ] && cp -a "$d" "$WORK/etc/"; done
cp -a "$WORK/etc" "$WORK/avoq-id/etc"
encrypt avoq-id avoq-id

# ---- Tuwunel: fresh RocksDB backup set + media ------------------------------------------------------------------
$SIGNAL_CMD || true
sleep "$SIGNAL_WAIT" & wait $!   # `wait` is interrupted by a signal at once, so the cleanup never waits for the sleep
if [ -d "$TUWUNEL_BACKUPS/meta" ]; then
  cp -a "$TUWUNEL_BACKUPS" "$WORK/tuwunel/rocksdb-backups"
else
  echo "warning: no RocksDB backup set at $TUWUNEL_BACKUPS; set database_backup_path in tuwunel.toml" >&2
fi
[ -d "$TUWUNEL_MEDIA" ] && cp -a "$TUWUNEL_MEDIA" "$WORK/tuwunel/media"
cp -a "$WORK/etc" "$WORK/tuwunel/etc"
encrypt tuwunel tuwunel

# retention (local and off-host) runs in the exit handler above, whatever happened before this line
exit 0
