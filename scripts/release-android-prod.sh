#!/bin/sh
# Production release of the Android app, end to end, LOCAL ONLY (builds and checks files, uploads nothing):
#   1. points the Element X fork at production (server_name avoq.fi, https://matrix.avoq.fi, https://696.avoq.fi)
#   2. builds the fdroid release and signs arm64 + universal with the AVOQ release key (clients/android/release.sh)
#   3. release check: the build must name the production server and must not carry the dev stack
#      (localhost:4100/8008...); an optional RELEASE_VERIFY_SCRIPT (see below) is run on both APKs as well.
#      Any blocking finding stops the release.
#   4. writes dist/android/SHA256SUMS and a small release note (sizes, hashes, signer certificate)
#   5. puts the fork back on the local dev stack, so the checkout never silently stays on production
#
#   scripts/release-android-prod.sh                 # full build (gradle, ~15-30 min)
#   SKIP_BUILD=1 scripts/release-android-prod.sh    # re-sign and re-check the last gradle output only
#
# Production addresses can be overridden for a staging run (AVOQ_SERVER_NAME, AVOQ_BASE_URL, AVOQ_ID_URL); every
# address must be https and not local.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export AVOQ_SERVER_NAME="${AVOQ_SERVER_NAME:-avoq.fi}"
export AVOQ_BASE_URL="${AVOQ_BASE_URL:-https://matrix.avoq.fi}"
export AVOQ_ID_URL="${AVOQ_ID_URL:-https://696.avoq.fi}"
export AVOQ_BETA="${AVOQ_BETA:-1}"
# Every release needs a higher versionCode than the APK already published (upstream 26.11.1 = release number 1)
case "${AVOQ_VERSION_RELEASE:-}" in
  [2-9]|[1-9][0-9]) export AVOQ_VERSION_RELEASE ;;
  *) echo "refusing: set AVOQ_VERSION_RELEASE (2..99) above the published release number" >&2; exit 1 ;;
esac
export AVOQ_PUSH_URL="${AVOQ_PUSH_URL:-https://push.avoq.fi}"
for u in "$AVOQ_BASE_URL" "$AVOQ_ID_URL"; do
  case "$u" in https://*) ;; *) echo "refusing: $u is not https" >&2; exit 1 ;; esac
  case "$u" in *localhost*|*127.0.0.1*|*10.0.2.2*) echo "refusing: $u is local" >&2; exit 1 ;; esac
done
[ -f "$ROOT/.local/keys/avoq-release.jks" ] || { echo "missing release keystore .local/keys/avoq-release.jks" >&2; exit 1; }
OUT="$ROOT/dist/android"
# Optional extra check: RELEASE_VERIFY_SCRIPT names an executable that gets each signed APK as its argument and
# exits non-zero to stop the release. It can be set in the git-ignored .local/build-env.sh. Unset = not run.
[ -f "$ROOT/.local/build-env.sh" ] && . "$ROOT/.local/build-env.sh"
VERIFY="${RELEASE_VERIFY_SCRIPT:-}"
if [ -n "$VERIFY" ] && [ ! -x "$VERIFY" ]; then
  echo "RELEASE_VERIFY_SCRIPT is set but $VERIFY is not an executable file" >&2; exit 1
fi
LOG="$ROOT/.local/release-android-$(date -u +%Y%m%dT%H%M%SZ).log"
restore_dev() { env -u AVOQ_SERVER_NAME -u AVOQ_BASE_URL -u AVOQ_ID_URL "$ROOT/clients/android/apply-avoq.sh" >/dev/null 2>&1 || echo "WARNING: could not restore the dev config; run clients/android/apply-avoq.sh" >&2; }
trap restore_dev EXIT

echo "== configure for $AVOQ_BASE_URL (server_name $AVOQ_SERVER_NAME), Avoq ID $AVOQ_ID_URL" | tee "$LOG"
# no pipe into tee here: a failed step must stop the release (a pipe would hide its exit status)
"$ROOT/clients/android/apply-avoq.sh" >> "$LOG" 2>&1 || { tail -5 "$LOG"; echo "RELEASE STOPPED: apply-avoq.sh failed (log: $LOG)" >&2; exit 1; }
tail -1 "$LOG"

# old outputs move aside instead of being deleted
if ls "$OUT"/*.apk >/dev/null 2>&1; then
  OLD="$ROOT/.local/old/android-apk-$(date -u +%Y%m%d-%H%M%S)"; mkdir -p "$OLD"; mv "$OUT"/*.apk "$OLD"/; echo "previous APKs moved to $OLD" | tee -a "$LOG"
fi

echo "== build and sign" | tee -a "$LOG"
"$ROOT/clients/android/release.sh" >> "$LOG" 2>&1 || { tail -20 "$LOG"; echo "RELEASE STOPPED: build or signing failed (log: $LOG)" >&2; exit 1; }
grep -E "signed:|certificate SHA-256" "$LOG" | tail -4

echo "== release check" | tee -a "$LOG"
[ -f "$ROOT/.local/build-env.sh" ] && . "$ROOT/.local/build-env.sh"
BT_CHECK="$(ls -d "${ANDROID_HOME:?set ANDROID_HOME}"/build-tools/* | sort -V | tail -1)"
FAIL=0
for apk in "$OUT/avoq-arm64-v8a.apk" "$OUT/avoq-universal.apk"; do
  if [ -n "$VERIFY" ]; then
    STRICT=1 "$VERIFY" "$apk" > "$LOG.check" 2>&1 || FAIL=1
    cat "$LOG.check" | tee -a "$LOG"; rm -f "$LOG.check"
  else
    echo "no RELEASE_VERIFY_SCRIPT set: extra check not run for $apk" | tee -a "$LOG"
  fi
  # the release must actually point at production
  if ! unzip -p "$apk" 'classes*.dex' | LC_ALL=C grep -aq "$(echo "$AVOQ_BASE_URL" | sed 's|https://||')"; then
    echo "BLOCK: $apk does not contain $AVOQ_BASE_URL" | tee -a "$LOG"; FAIL=1
  fi
  # push only through our own server: the gateway is in, the third-party UnifiedPush gateway is not
  if ! unzip -p "$apk" 'classes*.dex' | LC_ALL=C grep -aq "$(echo "$AVOQ_PUSH_URL" | sed 's|https://||')/_matrix/push/v1/notify"; then
    echo "BLOCK: $apk does not contain the push gateway $AVOQ_PUSH_URL" | tee -a "$LOG"; FAIL=1
  fi
  if unzip -p "$apk" 'classes*.dex' | LC_ALL=C grep -aq "matrix.gateway.unifiedpush.org"; then
    echo "BLOCK: $apk still names matrix.gateway.unifiedpush.org" | tee -a "$LOG"; FAIL=1
  fi
  # the version must be the one asked for
  vn="$("$BT_CHECK/aapt2" dump badging "$apk" 2>/dev/null | sed -n "s/.*versionName='\([^']*\)'.*/\1/p" | head -1)"
  case "$vn" in *".$AVOQ_VERSION_RELEASE") ;; *) echo "BLOCK: $apk has version $vn, expected release $AVOQ_VERSION_RELEASE" | tee -a "$LOG"; FAIL=1 ;; esac
done
[ "$FAIL" = 0 ] || { echo "RELEASE STOPPED: fix the blocking findings above (log: $LOG)" >&2; exit 1; }

echo "== hashes" | tee -a "$LOG"
(cd "$OUT" && shasum -a 256 avoq-arm64-v8a.apk avoq-universal.apk > SHA256SUMS && cat SHA256SUMS) | tee -a "$LOG"
"$ROOT/scripts/version-json.sh" "$OUT/avoq-universal.apk" > "$OUT/version.json"
[ -f "$ROOT/.local/build-env.sh" ] && . "$ROOT/.local/build-env.sh"
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK directory}"
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
{
  echo "AVOQ Android release ($(date -u +%Y-%m-%d)), server $AVOQ_BASE_URL"
  for apk in avoq-arm64-v8a.apk avoq-universal.apk; do echo "$apk  $(du -h "$OUT/$apk" | cut -f1)"; done
  "$BT/apksigner" verify --print-certs "$OUT/avoq-universal.apk" 2>/dev/null | grep -E "certificate DN|certificate SHA-256" | head -2
  echo; cat "$OUT/SHA256SUMS"
} > "$OUT/RELEASE.txt"
echo "release ready: $OUT (RELEASE.txt, SHA256SUMS, version.json); log $LOG"
