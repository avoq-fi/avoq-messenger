#!/bin/sh
# Minimal monitoring without third parties: every minute, check the pieces users depend on and post a message to an
# internal Matrix room (through the @avoq service account on our own homeserver) when something changes state.
# State is kept in $STATE_DIR so a failure alerts once and recovery alerts once; no flapping spam.
#
# /etc/avoq/monitor.env:
#   HS_URL=https://<matrix.domain>   ID_URL=https://696.avoq.fi   APP_URL=https://<app.domain>
#   ALERT_ROOM=!roomid:<matrix.domain>   BOT_TOKEN_FILE=/var/lib/avoq-id/avoq-service.token
#   DISK_MIN_FREE_PCT=15   RSS_MAX_MB_TUWUNEL=6000   STATE_DIR=/var/lib/avoq-monitor
set -u
STATE_DIR="${STATE_DIR:-/var/lib/avoq-monitor}"; mkdir -p "$STATE_DIR"
DISK_MIN_FREE_PCT="${DISK_MIN_FREE_PCT:-15}"; RSS_MAX_MB_TUWUNEL="${RSS_MAX_MB_TUWUNEL:-6000}"
HOST="$(hostname -s)"

alert() { # $1 = key, $2 = ok|fail, $3 = text ; posts only on state change
  prev="$(cat "$STATE_DIR/$1" 2>/dev/null || echo ok)"
  [ "$prev" = "$2" ] && return 0
  echo "$2" > "$STATE_DIR/$1"
  [ -n "${ALERT_ROOM:-}" ] || { echo "$1: $2 $3"; return 0; }
  tok="$(cat "$BOT_TOKEN_FILE")"
  body="[$HOST] $([ "$2" = fail ] && echo '🔴' || echo '🟢') $1: $3"
  curl -s -m 10 -X PUT -H "authorization: Bearer $tok" -H "content-type: application/json" \
    -d "{\"msgtype\":\"m.notice\",\"body\":$(printf '%s' "$body" | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read()))')}" \
    "$HS_URL/_matrix/client/v3/rooms/$ALERT_ROOM/send/m.room.message/mon$(date +%s%N)" > /dev/null
}

code() { curl -s -m 8 -o /dev/null -w '%{http_code}' "$1" 2>/dev/null || echo 000; }

c="$(code "$HS_URL/_matrix/client/versions")";   [ "$c" = 200 ] && alert tuwunel ok "versions 200" || alert tuwunel fail "versions returned $c"
c="$(code "$ID_URL/healthz")";                    [ "$c" = 200 ] && alert avoq-id ok "healthz 200" || alert avoq-id fail "healthz returned $c"
c="$(code "$APP_URL/version")";                   [ "$c" = 200 ] && alert web ok "web 200" || alert web fail "web returned $c"
c="$(code "$HS_URL/.well-known/matrix/support")"; [ "$c" = 200 ] && alert support ok "well-known ok" || alert support fail "support well-known $c"

free_pct="$(df -P /var/lib/tuwunel | awk 'NR==2{gsub("%","",$5); print 100-$5}')"
[ "$free_pct" -ge "$DISK_MIN_FREE_PCT" ] && alert disk ok "${free_pct}% free" || alert disk fail "only ${free_pct}% free on /var/lib/tuwunel"

rss_mb="$(ps -o rss= -C tuwunel 2>/dev/null | awk '{s+=$1} END{print int(s/1024)}')"
[ "${rss_mb:-0}" -le "$RSS_MAX_MB_TUWUNEL" ] && alert rss ok "tuwunel ${rss_mb} MB" || alert rss fail "tuwunel RSS ${rss_mb} MB"

# retention worker ran within the last 2 hours (it logs "Message retention: finished")
if journalctl -u tuwunel --since "-2 hours" -q 2>/dev/null | grep -q "Message retention: finished"; then alert retention ok "ran"; else alert retention fail "no retention run in 2 h"; fi
# nightly backups fresher than 36 h (both archives)
if find /var/backups/avoq -name 'avoq-id-*.age' -mmin -2160 2>/dev/null | grep -q .; then alert backup-id ok "fresh"; else alert backup-id fail "no avoq-id backup in the last 36 h"; fi
if find /var/backups/avoq -name 'tuwunel-*.age' -mmin -2160 2>/dev/null | grep -q .; then alert backup-tuwunel ok "fresh"; else alert backup-tuwunel fail "no tuwunel backup in the last 36 h"; fi
# media purge (hourly SIGUSR2 -> admin_signal_execute). Exact signals in the Tuwunel journal:
#   success: a line "Execute command #<n> completed:" followed by "Deleted <k> total files." (k may be 0: with the Avoq
#            patch an empty purge is a success, so this never alarms just because nothing was older than 72 h)
#   failure: "Execute command #<n> failed" (any command in the list) or no completed purge within 2 h (timer dead)
j="$(journalctl -u tuwunel --since "-2 hours" -q 2>/dev/null)"
if printf '%s' "$j" | grep -q "Execute command #[0-9]* failed"; then alert media-purge fail "an admin_signal_execute command failed; see journalctl -u tuwunel";
elif printf '%s' "$j" | grep -q "Deleted [0-9]* total files"; then alert media-purge ok "ran";
else alert media-purge fail "no media purge completed in 2 h (timer or signal list broken)"; fi
# RocksDB backup set written within the last 2 h ("Created database backup #<n> using <bytes> bytes in <files> files")
if printf '%s' "$j" | grep -q "Created database backup #"; then alert db-backup ok "set written"; else alert db-backup fail "no RocksDB backup set in 2 h"; fi
