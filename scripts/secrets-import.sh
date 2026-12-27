#!/usr/bin/env bash
# Move any credentials found in .env.local into the secrets files, then remove them
# from .env.local. Prints the names of what it moved, never the values.
#
# Close .env.local in your editor first, or a later save from a stale tab will put
# the credentials back.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
settings="$root/.env.local"
umask 077

[ -f "$settings" ] || { echo "no .env.local, nothing to import"; exit 0; }
"$root/scripts/secrets-init.sh" > /dev/null

AI_KEYS="JELLYMIND_AI_API_KEY"
JF_KEYS="JELLYMIND_JELLYFIN_API_KEY JELLYMIND_JELLYFIN_USERNAME JELLYMIND_JELLYFIN_PASSWORD JELLYMIND_JELLYFIN_USER_ID"

# Copy non-empty values for the given keys from .env.local into the target file,
# replacing the matching KEY= line or appending one.
import() {
  local target="$1" keys="$2" tmp
  tmp="$(mktemp "$target.XXXXXX")"
  awk -v keys="$keys" '
    BEGIN { n = split(keys, a, " "); for (i = 1; i <= n; i++) want[a[i]] = 1 }
    NR == FNR {
      k = $0; sub(/=.*/, "", k)
      if (k in want) {
        v = $0; sub(/^[^=]*=/, "", v); gsub(/^[ \t]+|[ \t\r]+$/, "", v)
        if (length(v)) keep[k] = k "=" v
      }
      next
    }
    {
      k = $0; sub(/=.*/, "", k)
      if ($0 ~ /^[A-Z_][A-Z0-9_]*=/ && (k in keep)) { print keep[k]; done[k] = 1 } else print
    }
    END {
      for (k in keep) {
        if (!(k in done)) print keep[k]
        print "moved    " k > "/dev/stderr"
      }
    }
  ' "$settings" "$target" > "$tmp"
  mv "$tmp" "$target"
  chmod 600 "$target"
}

import "$root/secrets/ai-server.env" "$AI_KEYS"
import "$root/secrets/jellyfin.env" "$JF_KEYS"

# Remove the credential lines from .env.local.
tmp="$(mktemp "$settings.XXXXXX")"
awk -v keys="$AI_KEYS $JF_KEYS" '
  BEGIN { n = split(keys, a, " "); for (i = 1; i <= n; i++) drop[a[i]] = 1 }
  { k = $0; sub(/=.*/, "", k); if (!($0 ~ /^[A-Z_][A-Z0-9_]*=/ && (k in drop))) print }
' "$settings" > "$tmp"
mv "$tmp" "$settings"
chmod 600 "$settings"

echo "done     .env.local now holds settings only"
