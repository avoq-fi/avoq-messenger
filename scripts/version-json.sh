#!/bin/sh
# Prints the version.json that the Android app reads once a day (AvoqUpdateCheck), made from the signed universal APK.
# Publish it next to AVOQ-Beta.apk, always AFTER the APK itself: the file announces what is already there.
#   scripts/version-json.sh dist/android/avoq-universal.apk > dist/android/version.json
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/.local/build-env.sh" ] && . "$ROOT/.local/build-env.sh"
BT="$(ls -d "${ANDROID_HOME:?set ANDROID_HOME}"/build-tools/* | sort -V | tail -1)"
BADGING="$("$BT/aapt2" dump badging "$1" | head -1)"
CODE="$(echo "$BADGING" | sed -n "s/.* versionCode='\([0-9]*\)'.*/\1/p")"
NAME="$(echo "$BADGING" | sed -n "s/.* versionName='\([0-9.]*\)'.*/\1/p")"
SHA="$(shasum -a 256 "$1" | cut -d' ' -f1)"
[ -n "$CODE" ] && [ -n "$NAME" ] && [ "${#SHA}" = 64 ] || { echo "cannot read the version of $1" >&2; exit 1; }
printf '{ "versionCode": %s, "versionName": "%s", "apkUrl": "https://app.avoq.fi/download/AVOQ-Beta.apk", "pageUrl": "https://www.avoq.fi/messenger#install", "sha256": "%s" }\n' "$CODE" "$NAME" "$SHA"
