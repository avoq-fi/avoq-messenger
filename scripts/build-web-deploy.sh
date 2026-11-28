#!/bin/sh
# Assembles the production web client folder for the server, LOCAL ONLY (writes files, uploads nothing):
# the Avoq source build of Element Web + Avoq assets + the production config from scripts/build-production.sh --dry-run.
# Then the release clean-up: no source maps, no local build paths, no local addresses.
#   scripts/build-web-deploy.sh            -> .local/prod/web-deploy-next  (+ .local/prod/web-deploy-next.SHA256SUMS)
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/vendor/element-web/apps/web/webapp"
CFG="$ROOT/.local/prod/web-config.json"
OUT="$ROOT/.local/prod/web-deploy-next"
[ -f "$SRC/index.html" ] || { echo "no source build in $SRC (pnpm run build in vendor/element-web/apps/web)" >&2; exit 1; }
[ -f "$CFG" ] || { echo "no production web config: run scripts/build-production.sh --dry-run first" >&2; exit 1; }
if [ -e "$OUT" ]; then mkdir -p "$ROOT/.local/old"; mv "$OUT" "$ROOT/.local/old/web-deploy-next-$(date -u +%Y%m%dT%H%M%SZ)"; fi
mkdir -p "$OUT"
# only the bundle folder index.html loads: the source tree keeps every earlier build's bundles next to it
KEEP="$(grep -o 'bundles/[a-z0-9]*/' "$SRC/index.html" | head -1 | cut -d/ -f2)"
[ -n "$KEEP" ] || { echo "index.html names no bundle folder" >&2; exit 1; }
(cd "$SRC" && find . -path ./bundles -prune -o -type f -print | cpio -pdm --quiet "$OUT")
mkdir -p "$OUT/bundles" && cp -R "$SRC/bundles/$KEEP" "$OUT/bundles/$KEEP"
cp "$CFG" "$OUT/config.json"
cp -R "$ROOT/clients/web/avoq" "$OUT/avoq"
cp "$ROOT/clients/web/manifest.json" "$OUT/manifest.json"
cp "$ROOT/clients/web/avoq/favicon.ico" "$OUT/favicon.ico"
mkdir -p "$OUT/mobile_guide" && cp "$ROOT/clients/web/mobile_guide/index.html" "$OUT/mobile_guide/index.html"
# the mobile guide links the beta page of the local AVOQ ID; production gets the configured one
ID_URL="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['avoq_id_url'])" "$CFG")"
case "$ID_URL" in https://*) ;; *) echo "avoq_id_url in $CFG is not https: $ID_URL" >&2; exit 1 ;; esac
LC_ALL=C sed -i.bak "s|http://localhost:4100|$ID_URL|g" "$OUT/mobile_guide/index.html" && rm -f "$OUT/mobile_guide/index.html.bak"
for f in "$ROOT"/clients/web/avoq/vector-icons/*.png; do
  n=$(basename "$f" .png); cp "$f" "$OUT/vector-icons/$n.png"
  for hashed in "$OUT"/vector-icons/"$n".*.png; do [ -f "$hashed" ] && cp "$f" "$hashed"; done
done
# Clean-up: source maps carry build paths and upstream e-mail addresses; the bundles themselves may carry absolute
# file:// paths of the build machine. Maps go; paths are rewritten to a neutral prefix.
find "$OUT" -name '*.map' -delete
HOME_PREFIX="$(cd "$ROOT/vendor/element-web" && pwd)"
grep -rlF "$HOME_PREFIX" "$OUT" 2>/dev/null | while IFS= read -r f; do
  LC_ALL=C sed -i.bak "s|$HOME_PREFIX|/build/element-web|g" "$f" && rm -f "$f.bak"
done
FAIL=0
# the home-path pattern is put together from two parts, so this script never carries the literal itself
for pat in "/Us""ers/" "localhost:4100" "localhost:8008" "localhost:8080" "127.0.0.1:"; do
  n=$(LC_ALL=C grep -rlaF -- "$pat" "$OUT" 2>/dev/null | wc -l | tr -d ' ')
  [ "$n" = 0 ] || { echo "BLOCK: '$pat' in $n file(s)"; LC_ALL=C grep -rlaF -- "$pat" "$OUT" | head -5; FAIL=1; }
done
# Optional extra deny list: BUILD_DENY_PATTERNS names a file with one extended regex per line ('#' comments).
# When it is set, the file must exist and no pattern may occur in the build.
[ -f "$ROOT/.local/build-env.sh" ] && . "$ROOT/.local/build-env.sh"
if [ -n "${BUILD_DENY_PATTERNS:-}" ]; then
  if [ -s "$BUILD_DENY_PATTERNS" ]; then
    re="$(grep -vE '^[[:space:]]*(#|$)' "$BUILD_DENY_PATTERNS" | grep -v '^info:' | paste -sd'|' -)"
    if [ -n "$re" ] && LC_ALL=C grep -rlaiE -- "$re" "$OUT" >/dev/null 2>&1; then echo "BLOCK: a denied pattern is in the web build"; FAIL=1; fi
  else
    echo "BLOCK: BUILD_DENY_PATTERNS is set but the file is missing or empty"; FAIL=1
  fi
fi
[ "$FAIL" = 0 ] || { echo "web deploy folder NOT ready" >&2; exit 1; }
(cd "$OUT" && find . -type f -print0 | sort -z | xargs -0 shasum -a 256) > "$OUT.SHA256SUMS"
echo "web deploy ready: $OUT ($(du -sh "$OUT" | cut -f1), $(find "$OUT" -type f | wc -l | tr -d ' ') files); brand $(python3 -c "import json;print(json.load(open('$OUT/config.json'))['brand'])")"
