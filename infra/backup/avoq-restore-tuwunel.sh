#!/bin/sh
# Rebuilds a RocksDB database directory from a Tuwunel online backup set (what `server backup-database` writes to
# `database_backup_path`), following Tuwunel's documented procedure: the newest numbered set under private/<n> plus every
# shared_checksum/*.sst renamed from `NNNNNN_sXXXX.sst` to `NNNNNN.sst`.
#
#   avoq-restore-tuwunel.sh <rocksdb-backups dir> <new empty database_path>
#
# Then point `database_path` at the new directory (or move it over the old one while Tuwunel is stopped) and start.
set -eu
SRC="${1:?backup set directory (contains meta/ private/ shared_checksum/)}"
DST="${2:?new empty database directory}"
[ -d "$SRC/meta" ] && [ -d "$SRC/private" ] || { echo "not a RocksDB backup set: $SRC" >&2; exit 1; }
if [ -e "$DST" ] && [ -n "$(ls -A "$DST" 2>/dev/null)" ]; then echo "refusing: $DST is not empty" >&2; exit 1; fi
mkdir -p "$DST"
N="$(ls "$SRC/private" | sort -n | tail -1)"
echo "restoring backup set #$N from $SRC"
cp -a "$SRC/private/$N/." "$DST/"
if [ -d "$SRC/shared_checksum" ]; then
  for f in "$SRC/shared_checksum"/*.sst; do
    [ -e "$f" ] || continue
    b="$(basename "$f")"
    cp -a "$f" "$DST/$(printf '%s' "$b" | sed 's/_s.*\.sst$/.sst/')"
  done
fi
if [ -d "$SRC/shared" ]; then cp -a "$SRC/shared/." "$DST/"; fi
echo "done: $(ls "$DST" | wc -l | tr -d ' ') files in $DST ($(du -sh "$DST" | cut -f1))"
