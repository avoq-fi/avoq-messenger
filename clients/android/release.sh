#!/bin/sh
# Build the fdroid release APKs and sign the arm64 and universal ones with the Avoq release key.
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# Tool locations come from the environment: JAVA_HOME (or java on PATH) and ANDROID_HOME (the Android SDK).
# An optional, git-ignored .local/build-env.sh may export them for this machine.
[ -f "$ROOT/.local/build-env.sh" ] && . "$ROOT/.local/build-env.sh"
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK directory}"
export ANDROID_HOME
[ -n "${JAVA_HOME:-}" ] && export JAVA_HOME
BT="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/37.0.0}"
KS="$ROOT/.local/keys/avoq-release.jks"; PASS="$(cat "$ROOT/.local/keys/avoq-release.pass")"
OUT="$ROOT/dist/android"; mkdir -p "$OUT"
if [ "${SKIP_BUILD:-0}" != "1" ]; then
  (cd "$ROOT/vendor/element-x-android" && ./gradlew --no-daemon -q :app:assembleFdroidRelease)
fi
for abi in arm64-v8a universal; do
  IN="$ROOT/vendor/element-x-android/app/build/outputs/apk/fdroid/release/app-fdroid-$abi-release.apk"
  [ -f "$IN" ] || IN="$ROOT/vendor/element-x-android/app/build/outputs/apk/fdroid/release/app-fdroid-$abi-release-unsigned.apk"
  ALIGNED="$OUT/avoq-$abi-aligned.apk"; FINAL="$OUT/avoq-$abi.apk"
  "$BT/zipalign" -f -p 4 "$IN" "$ALIGNED"
  "$BT/apksigner" sign --ks "$KS" --ks-key-alias avoq --ks-pass "pass:$PASS" --key-pass "pass:$PASS" --out "$FINAL" "$ALIGNED"
  rm -f "$ALIGNED" "$FINAL.idsig"
  "$BT/apksigner" verify --print-certs "$FINAL" 2>/dev/null | grep -E 'certificate SHA-256' | head -1
  echo "signed: $FINAL"
done
