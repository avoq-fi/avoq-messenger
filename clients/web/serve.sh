#!/bin/sh
# Serves the unmodified, signature-verified Element Web release with Avoq's config and branding assets overlaid.
# Usage: clients/web/serve.sh [port]
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE/../.."
# Source build with the Avoq patch when present (vendor/element-web, built with pnpm), else the verified release tarball.
DIST="${AVOQ_WEB_DIST:-$ROOT/vendor/element-web/apps/web/webapp}"
[ -f "$DIST/index.html" ] || DIST="$ROOT/vendor/element-dist/element-v1.12.35"
# AVOQ_WEB_OUT / AVOQ_WEB_CONFIG let a second instance (the staging stack) run next to the usual one
OUT="${AVOQ_WEB_OUT:-$ROOT/.local/run/element-web}"
rm -rf "$OUT" && mkdir -p "$OUT"
cp -R "$DIST"/. "$OUT"/
cp "${AVOQ_WEB_CONFIG:-$HERE/config.json}" "$OUT/config.json"
cp -R "$HERE/avoq" "$OUT/avoq"
# PWA: Avoq manifest and icons. Icons overwrite both the plain and the content-hashed file names index.html links to.
cp "$HERE/manifest.json" "$OUT/manifest.json"
# Our own landing page for phone browsers (Element Web redirects root visits there)
rm -rf "$OUT/mobile_guide" && mkdir -p "$OUT/mobile_guide" && cp "$HERE/mobile_guide/index.html" "$OUT/mobile_guide/index.html"
for f in "$HERE"/avoq/vector-icons/*.png; do
  n=$(basename "$f" .png)
  cp "$f" "$OUT/vector-icons/$n.png"
  for hashed in "$OUT"/vector-icons/"$n".*.png; do [ -f "$hashed" ] && cp "$f" "$hashed"; done
done
# Home-screen title on iOS comes from this meta tag (already Avoq in the source build; substituted for the release tarball).
sed -i.bak 's|<meta name="apple-mobile-web-app-title" content="Element">|<meta name="apple-mobile-web-app-title" content="Avoq">|' "$OUT/index.html" && rm -f "$OUT/index.html.bak"
cd "$OUT" && exec python3 -m http.server "${1:-8080}" --bind 127.0.0.1 --protocol HTTP/1.1
