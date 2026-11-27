#!/bin/sh
# Production builds of the clients with the real addresses (LOCAL ONLY: builds files, uploads nothing).
#
#   AVOQ_SERVER_NAME=<matrix server_name> AVOQ_BASE_URL=https://<matrix.domain> AVOQ_ID_URL=https://696.avoq.fi \
#   AVOQ_WEB_URL=https://<app.domain> \
#   AVOQ_BETA=1 scripts/build-production.sh [--dry-run]
#
# 1. web: clients/web/config.json with the production homeserver, Avoq ID and help URLs -> .local/prod/web-config.json
#    (serve it as config.json next to the Element Web build; `clients/web/serve.sh` stays the local-dev path)
# 2. Android: apply-avoq.sh with the production URLs, release build, sign (clients/android/release.sh) -> dist/android
# 3. iOS: only where clients/ios exists (no iOS build is distributed, so it is not part of the public source)
# After a production build the local checkout points at production URLs; run the apply scripts again without
# variables to return to the localhost stack.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${AVOQ_SERVER_NAME:?AVOQ_SERVER_NAME (Matrix server_name) is required}"
: "${AVOQ_BASE_URL:?AVOQ_BASE_URL (https://<matrix.domain>) is required}"
AVOQ_ID_URL="${AVOQ_ID_URL:-https://696.avoq.fi}" # Avoq ID and the +696 number portal
: "${AVOQ_WEB_URL:?AVOQ_WEB_URL (https://<app.domain>, where the web client is served) is required}"
for u in "$AVOQ_BASE_URL" "$AVOQ_ID_URL" "$AVOQ_WEB_URL"; do
  case "$u" in https://*) ;; *) echo "refusing: $u is not https" >&2; exit 1 ;; esac
  case "$u" in *localhost*|*127.0.0.1*) echo "refusing: $u is local" >&2; exit 1 ;; esac
done
OUT="$ROOT/.local/prod"; mkdir -p "$OUT"

python3 - "$ROOT/clients/web/config.json" "$OUT/web-config.json" "$AVOQ_SERVER_NAME" "$AVOQ_BASE_URL" "$AVOQ_ID_URL" "$AVOQ_WEB_URL" "${AVOQ_BETA:-1}" <<'EOF'
import json, sys
src, out, server, base, idurl, web, beta = sys.argv[1:8]
text = open(src).read()
# every local address in the dev config has exactly one production counterpart
for local, prod in (("http://localhost:8008", base), ("http://localhost:4100", idurl), ("http://localhost:8080", web), ('"localhost"', json.dumps(server))):
    text = text.replace(local, prod)
c = json.loads(text)
c["brand"] = "AVOQ Beta" if beta == "1" else "AVOQ"
text = json.dumps(c, indent=2, ensure_ascii=False)
assert "localhost" not in text and "127.0.0.1" not in text, "a local URL is left in the web config"
open(out, "w").write(text + "\n")
print("web config:", out)
EOF

if [ "${1:-}" = "--dry-run" ]; then
  echo "dry run: web config written; the Android app would be built for $AVOQ_BASE_URL / $AVOQ_ID_URL"
  exit 0
fi
AVOQ_SERVER_NAME="$AVOQ_SERVER_NAME" AVOQ_BASE_URL="$AVOQ_BASE_URL" AVOQ_ID_URL="$AVOQ_ID_URL" "$ROOT/clients/android/apply-avoq.sh"
"$ROOT/clients/android/release.sh"
if [ -x "$ROOT/clients/ios/apply-avoq.sh" ]; then
  AVOQ_SERVER_NAME="$AVOQ_SERVER_NAME" AVOQ_BASE_URL="$AVOQ_BASE_URL" AVOQ_ID_URL="$AVOQ_ID_URL" "$ROOT/clients/ios/apply-avoq.sh"
fi
echo "production builds ready: $OUT/web-config.json, dist/android/"
