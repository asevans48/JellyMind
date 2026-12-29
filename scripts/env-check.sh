#!/usr/bin/env bash
# Report JellyMind settings and which credentials are filled in.
# Settings are shown. Credentials are only ever reported as "set" or "empty".
set -euo pipefail

# shellcheck source=scripts/load-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/load-env.sh"
jellymind_load_env

SETTINGS=(
  JELLYMIND_JELLYFIN_URL JELLYMIND_JELLYFIN_READ_ONLY JELLYMIND_JELLYFIN_ALLOW_TRANSCODE
  JELLYMIND_JELLYFIN_ALLOW_SIGN_IN
  JELLYMIND_AI_BASE_URL JELLYMIND_AI_MAX_PARALLEL JELLYMIND_EMBEDDINGS_MODEL JELLYMIND_EMBEDDINGS_DIMENSIONS
  JELLYMIND_LLM_MODEL JELLYMIND_STT_MODEL
)
CREDENTIALS=(
  JELLYMIND_AI_API_KEY
  JELLYMIND_JELLYFIN_API_KEY JELLYMIND_JELLYFIN_USERNAME JELLYMIND_JELLYFIN_PASSWORD
  JELLYMIND_JELLYFIN_USER_ID
)

echo "Settings"
for name in "${SETTINGS[@]}"; do
  value="$(printenv "$name" || true)"
  printf '  %-38s %s\n' "$name" "${value:-(empty)}"
done

echo "Credentials (values never shown)"
for name in "${CREDENTIALS[@]}"; do
  if [ -n "$(printenv "$name" || true)" ]; then state="set"; else state="empty"; fi
  printf '  %-38s %s\n' "$name" "$state"
done

echo "Files"
for file in "${JELLYMIND_ENV_FILES[@]}"; do
  rel="${file#"$JELLYMIND_ROOT"/}"
  if [ ! -f "$file" ]; then
    printf '  %-38s %s\n' "$rel" "missing"
    continue
  fi
  mode="$(stat -f '%Lp' "$file" 2>/dev/null || stat -c '%a' "$file")"
  if git -C "$JELLYMIND_ROOT" check-ignore -q "$file"; then ignored="git-ignored"; else ignored="NOT git-ignored"; fi
  note=""
  [ "$mode" = "600" ] || note=" (expected mode 600: run chmod 600 $rel)"
  printf '  %-38s mode %s, %s%s\n' "$rel" "$mode" "$ignored" "$note"
done

# Credentials belong in secrets/, not in .env.local.
settings_file="$JELLYMIND_ROOT/.env.local"
if [ -f "$settings_file" ]; then
  stray=""
  for name in "${CREDENTIALS[@]}"; do
    if grep -Eq "^${name}=[[:space:]]*[^[:space:]]" "$settings_file"; then stray="$stray $name"; fi
  done
  if [ -n "$stray" ]; then
    echo "Warning: .env.local holds credentials:$stray"
    echo "  Close .env.local in your editor, then run scripts/secrets-import.sh to move them."
  fi
fi
