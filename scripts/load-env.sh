#!/usr/bin/env bash
# Shared loader. Source this file, then call jellymind_load_env.
#
# Reads KEY=value lines from the secrets files and from .env.local and exports them.
# Values are taken literally: no shell expansion, no command substitution, so a password
# containing $, #, quotes or spaces is safe. Surrounding whitespace and one pair of
# matching quotes are removed. Nothing is ever printed.
#
# Precedence, highest first:
#   1. variables already set in the environment
#   2. secrets/ai-server.env, secrets/jellyfin.env and secrets/database.env
#   3. .env.local

JELLYMIND_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

JELLYMIND_ENV_FILES=(
  "$JELLYMIND_ROOT/secrets/ai-server.env"
  "$JELLYMIND_ROOT/secrets/jellyfin.env"
  "$JELLYMIND_ROOT/secrets/database.env"
  "$JELLYMIND_ROOT/.env.local"
)

_jellymind_load_file() {
  local file="$1" line key val first last
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in ''|'#'*) continue ;; esac
    case "$line" in *=*) ;; *) continue ;; esac
    key="${line%%=*}"
    val="${line#*=}"
    [[ "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
    # Trim surrounding whitespace.
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    # Remove one pair of matching quotes.
    if [ "${#val}" -ge 2 ]; then
      first="${val:0:1}"
      last="${val:$((${#val} - 1)):1}"
      if [ "$first" = "$last" ] && { [ "$first" = '"' ] || [ "$first" = "'" ]; }; then
        val="${val:1:$((${#val} - 2))}"
      fi
    fi
    [ -n "$val" ] || continue
    # Do not override a value that is already set.
    [ -z "$(printenv "$key" || true)" ] || continue
    export "$key=$val"
  done < "$file"
}

jellymind_load_env() {
  local file
  for file in "${JELLYMIND_ENV_FILES[@]}"; do
    _jellymind_load_file "$file"
  done
}
