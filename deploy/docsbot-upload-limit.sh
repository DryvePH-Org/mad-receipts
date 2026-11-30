#!/usr/bin/env bash
# DocsBot sends a batch of phone photos in one request (POST /api/bot/docs/add): MAD's Caddy block allows up to 100 MB on that one path,
# and keeps 12 MB for everything else. Only the lines inside "# BEGIN mad-receipts" ... "# END mad-receipts" change; every other site
# in the shared Caddyfile is left as it is. Caddy is reloaded (not restarted), so the other sites keep running.
#   Run as root from /opt/mad-receipts:   bash deploy/docsbot-upload-limit.sh
set -euo pipefail
say() { printf '\n== %s\n' "$*"; }
die() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

CADDY=$(docker ps --format '{{.Names}}' | while read -r n; do docker port "$n" 2>/dev/null | grep -q '^443/tcp' && echo "$n" && break; done || true)
[ -n "$CADDY" ] || die "No running container publishes port 443. Nothing was changed."
docker exec "$CADDY" caddy version >/dev/null 2>&1 || die "'$CADDY' is not Caddy. Nothing was changed."
SRC=$(docker inspect "$CADDY" --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}')
[ -n "$SRC" ] && [ -f "$SRC" ] || die "Could not find the Caddyfile on disk. Nothing was changed."
grep -q '^# BEGIN mad-receipts' "$SRC" && grep -q '^# END mad-receipts' "$SRC" || die "The MAD Receipts block markers are not in the Caddyfile. Nothing was changed."
if awk '/^# BEGIN mad-receipts/{p=1} p{print} /^# END mad-receipts/{p=0}' "$SRC" | grep -q '@docsbot'; then echo "Already done: MAD's block has the DocsBot limit."; exit 0; fi
awk '/^# BEGIN mad-receipts/{p=1} p{print} /^# END mad-receipts/{p=0}' "$SRC" | grep -q 'max_size 12MB' || die "MAD's block does not have the usual 12 MB limit. Nothing was changed."

say "Backing up the Caddyfile"
BACKUP="${SRC}.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$SRC" "$BACKUP"; echo "Backup: $BACKUP"

say "Changing the limit inside MAD's block only"
TMP=$(mktemp)
awk '
  /^# BEGIN mad-receipts/ { inblock=1 }
  /^# END mad-receipts/   { inblock=0 }
  inblock && /^[[:space:]]*request_body[[:space:]]*\{[[:space:]]*$/ { skip=1; next }
  inblock && skip && /max_size 12MB/ { next }
  inblock && skip && /^[[:space:]]*\}[[:space:]]*$/ {
    skip=0
    print "\t@docsbot path /api/bot/docs/add"
    print "\t@notdocsbot not path /api/bot/docs/add"
    print "\trequest_body @docsbot {"
    print "\t\tmax_size 100MB"
    print "\t}"
    print "\trequest_body @notdocsbot {"
    print "\t\tmax_size 12MB"
    print "\t}"
    next
  }
  { print }' "$SRC" > "$TMP"
cat "$TMP" > "$SRC"; rm -f "$TMP"

undo() { cp -p "$BACKUP" "$SRC"; docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true; die "$1 The Caddyfile was restored from the backup."; }
say "Checking and reloading Caddy (no restart)"
docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 || undo "Caddy says the new config is not valid."
docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile || undo "Caddy could not reload."

echo; echo "Done. MAD's block is now:"; awk '/^# BEGIN mad-receipts/{p=1} p{print} /^# END mad-receipts/{p=0}' "$SRC"
echo; echo "To undo: cp -p $BACKUP $SRC && docker exec $CADDY caddy reload --config /etc/caddy/Caddyfile"
