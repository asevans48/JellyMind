#!/usr/bin/env bash
# Create the two secrets files with blank values. Never overwrites an existing file.
# Fill them in with your own editor afterwards.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dir="$root/secrets"

umask 077
mkdir -p "$dir"
chmod 700 "$dir"

ai="$dir/ai-server.env"
jf="$dir/jellyfin.env"

if [ -e "$ai" ]; then
  echo "kept     secrets/ai-server.env"
else
  cat > "$ai" <<'EOF'
# AI server credentials. Git-ignored. Never commit, paste or share this file.
# One KEY=value per line. The value is used exactly as written; no quotes needed.

JELLYMIND_AI_API_KEY=
EOF
  echo "created  secrets/ai-server.env"
fi

if [ -e "$jf" ]; then
  echo "kept     secrets/jellyfin.env"
else
  cat > "$jf" <<'EOF'
# Jellyfin credentials. Git-ignored. Never commit, paste or share this file.
# One KEY=value per line. The value is used exactly as written; no quotes needed.

# The user whose library, watch history and favourites are read.
# Give the username, or the user id if you know it.
JELLYMIND_JELLYFIN_USERNAME=
JELLYMIND_JELLYFIN_USER_ID=

# Option A (preferred): an API key or access token you created by hand.
JELLYMIND_JELLYFIN_API_KEY=

# Option B: password sign-in. Only used when JELLYMIND_JELLYFIN_ALLOW_SIGN_IN=true
# in .env.local, because signing in creates a session and device record on the server.
JELLYMIND_JELLYFIN_PASSWORD=
EOF
  echo "created  secrets/jellyfin.env"
fi

chmod 600 "$ai" "$jf"
