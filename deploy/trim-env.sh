#!/usr/bin/env bash
# Backs up MAD's settings (.env) and keeps only what the app still needs (2 Dec 2026, Docs/GO_LIVE.md): the AI services and the modules the
# owner switched off are dropped. Every other line stays exactly as it is, values included. It never prints a value.
#
#   bash deploy/trim-env.sh --dry-run     # only lists what would be dropped; changes nothing
#   bash deploy/trim-env.sh               # makes .env.backup-<date-time> next to .env, then writes the trimmed .env
#   bash deploy/trim-env.sh /path/.env    # another file (the default is this project's .env: /opt/mad-receipts/.env on the server)
#
# Touches only this project's .env. To undo: cp .env.backup-<date-time> .env, then restart this project (docker compose up -d).
# To bring a module back later: copy its lines from the backup (VOICE_RECEIPT=on with GROQ_API_KEY; REPAIRS=on with the REPAIRS_ settings;
# SOLD_SHEET_BOT=on with the GROKBOT_SOLD_SHEET_ settings and GROKBOT_CALLBACK_SECRET).
set -euo pipefail

DRY=0
if [ "${1:-}" = "--dry-run" ]; then DRY=1; shift; fi
ENV_FILE="${1:-$(cd "$(dirname "$0")/.." && pwd)/.env}"
[ -f "$ENV_FILE" ] || { echo "No settings file at $ENV_FILE" >&2; exit 1; }

# no longer needed: the AI readers and bots (Groq, Grok, the grokbots, Claude, ElevenLabs), the switched-off Repairs module, and test-only switches
DROP='^[[:space:]]*(export[[:space:]]+)?(GROQ_[A-Z0-9_]*|XAI_[A-Z0-9_]*|DOCS_READER|GROKBOT_[A-Z0-9_]*|ANTHROPIC_API_KEY|REPAIRS_[A-Z0-9_]*|ELEVENLABS_[A-Z0-9_]*|DOCS_FAKE_READER|DOCS_MOCK|E2E_SERVER)='
KEY='s/^[[:space:]]*(export[[:space:]]+)?([A-Za-z0-9_]+)=.*/\2/'

dropped=$(grep -E "$DROP" "$ENV_FILE" | sed -E "$KEY" || true)
kept=$(grep -vE "$DROP" "$ENV_FILE" | grep -E '^[[:space:]]*(export[[:space:]]+)?[A-Za-z0-9_]+=' | sed -E "$KEY" || true)

echo "Settings file: $ENV_FILE"
echo "Dropped (not needed any more):"; if [ -n "$dropped" ]; then echo "$dropped" | sed 's/^/  - /'; else echo "  (none)"; fi
echo "Kept (unchanged):"; if [ -n "$kept" ]; then echo "$kept" | sed 's/^/  - /'; else echo "  (none)"; fi

if [ "$DRY" = 1 ]; then echo "Dry run: nothing was changed."; exit 0; fi
if [ -z "$dropped" ]; then echo "Nothing to drop: the file is left as it is."; exit 0; fi

umask 077
backup="${ENV_FILE}.backup-$(date +%Y%m%d-%H%M%S)"
cp "$ENV_FILE" "$backup"
chmod 600 "$backup"
tmp=$(mktemp "${ENV_FILE}.new.XXXXXX")
grep -vE "$DROP" "$ENV_FILE" > "$tmp" || true
chmod 600 "$tmp"
mv "$tmp" "$ENV_FILE"

echo "Backup: $backup"
echo "Done. Restart this project so it reads the new settings: cd $(dirname "$ENV_FILE") && docker compose up -d"
