#!/usr/bin/env bash
# Test JellyMind settings and credentials against the two servers.
# Read-only: sends GET requests only. Prints pass/fail and status codes, never a credential.
#
#   scripts/env-test.sh               test the effective configuration
#                                     (secrets files first, then .env.local)
#   scripts/env-test.sh --env-local   test .env.local on its own
set -uo pipefail

# shellcheck source=scripts/load-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/load-env.sh"

only_local=0
[ "${1:-}" = "--env-local" ] && only_local=1

settings="$JELLYMIND_ROOT/.env.local"
passed=0; failed=0; warned=0
ok()   { printf '  ok    %s\n' "$1"; passed=$((passed + 1)); }
bad()  { printf '  FAIL  %s\n' "$1"; failed=$((failed + 1)); }
warn() { printf '  warn  %s\n' "$1"; warned=$((warned + 1)); }
note() { printf '        %s\n' "$1"; }

SETTING_KEYS="JELLYMIND_JELLYFIN_URL JELLYMIND_JELLYFIN_READ_ONLY JELLYMIND_JELLYFIN_ALLOW_TRANSCODE JELLYMIND_JELLYFIN_ALLOW_SIGN_IN JELLYMIND_AI_BASE_URL JELLYMIND_EMBEDDINGS_MODEL JELLYMIND_EMBEDDINGS_DIMENSIONS JELLYMIND_LLM_MODEL JELLYMIND_STT_MODEL"
AI_CRED_KEYS="JELLYMIND_AI_API_KEY"
JF_CRED_KEYS="JELLYMIND_JELLYFIN_API_KEY JELLYMIND_JELLYFIN_USERNAME JELLYMIND_JELLYFIN_PASSWORD JELLYMIND_JELLYFIN_USER_ID"

# First non-empty value of a key in one file, parsed the way load-env.sh parses it.
file_value() {
  [ -f "$1" ] || return 0
  awk -v key="$2" '
    {
      line = $0; sub(/\r$/, "", line)
      if (!found && index(line, key "=") == 1) {
        v = substr(line, length(key) + 2)
        gsub(/^[ \t]+|[ \t]+$/, "", v)
        if (length(v) >= 2) {
          f = substr(v, 1, 1); l = substr(v, length(v), 1)
          if (f == l && (f == "\"" || f == "\047")) v = substr(v, 2, length(v) - 2)
        }
        if (length(v)) { out = v; found = 1 }
      }
    }
    END { if (found) printf "%s", out }
  ' "$1"
}

# ---------------------------------------------------------------- 1. the file
echo "1. .env.local file"
if [ ! -f "$settings" ]; then
  bad ".env.local does not exist"
else
  ok "exists"
  mode="$(stat -f '%Lp' "$settings" 2>/dev/null || stat -c '%a' "$settings")"
  if [ "$mode" = "600" ]; then ok "readable only by you (mode 600)"; else warn "mode is $mode, expected 600 (chmod 600 .env.local)"; fi
  if git -C "$JELLYMIND_ROOT" check-ignore -q "$settings"; then ok "git-ignored"; else bad "NOT git-ignored"; fi
  if git -C "$JELLYMIND_ROOT" ls-files --error-unmatch .env.local > /dev/null 2>&1; then bad "tracked by git"; else ok "not tracked by git"; fi

  lint="$(awk -v known="$SETTING_KEYS $AI_CRED_KEYS $JF_CRED_KEYS" '
    BEGIN { n = split(known, a, " "); for (i = 1; i <= n; i++) kn[a[i]] = 1 }
    {
      line = $0; sub(/\r$/, "", line)
      if (line ~ /^[ \t]*$/ || line ~ /^#/) next
      if (line !~ /^[A-Z_][A-Z0-9_]*=/) { malformed = malformed " " NR; next }
      k = line; sub(/=.*/, "", k)
      if (seen[k]++ == 1) dups = dups " " k
      if (!(k in kn) && !(k in unk)) { unk[k] = 1; unknown = unknown " " k }
    }
    END { print "malformed=" malformed; print "dups=" dups; print "unknown=" unknown }
  ' "$settings")"
  malformed="$(printf '%s\n' "$lint" | sed -n 's/^malformed= *//p')"
  dups="$(printf '%s\n' "$lint" | sed -n 's/^dups= *//p')"
  unknown="$(printf '%s\n' "$lint" | sed -n 's/^unknown= *//p')"
  if [ -z "$malformed" ]; then ok "every line is a comment, blank, or KEY=value"; else bad "lines the loader cannot read (line numbers): $malformed"; fi
  if [ -z "$dups" ]; then ok "no key appears twice"; else warn "keys defined more than once (the first non-empty one wins): $dups"; fi
  if [ -z "$unknown" ]; then ok "no unrecognised keys"; else warn "keys JellyMind does not use: $unknown"; fi
fi

# ------------------------------------------------- 2. where credentials live
echo "2. Where each credential is defined"
conflicts=0; stray=0
check_cred() { # key, secrets file
  local key="$1" sfile="$2" a b where
  a="$(file_value "$settings" "$key")"
  b="$(file_value "$sfile" "$key")"
  if [ -n "$a" ] && [ -n "$b" ]; then
    if [ "$a" = "$b" ]; then where=".env.local and ${sfile#"$JELLYMIND_ROOT"/} (same value)"
    else where=".env.local and ${sfile#"$JELLYMIND_ROOT"/} (DIFFERENT values)"; conflicts=$((conflicts + 1)); fi
    stray=$((stray + 1))
  elif [ -n "$a" ]; then where=".env.local only"; stray=$((stray + 1))
  elif [ -n "$b" ]; then where="${sfile#"$JELLYMIND_ROOT"/} only"
  else where="not set anywhere"; fi
  printf '        %-32s %s\n' "$key" "$where"
}
for key in $AI_CRED_KEYS; do check_cred "$key" "$JELLYMIND_ROOT/secrets/ai-server.env"; done
for key in $JF_CRED_KEYS; do check_cred "$key" "$JELLYMIND_ROOT/secrets/jellyfin.env"; done
if [ "$conflicts" -gt 0 ]; then
  warn "$conflicts credential(s) differ between the files; the secrets file wins unless you run this test with --env-local"
fi
if [ "$stray" -gt 0 ]; then
  warn "$stray credential(s) are in .env.local; scripts/secrets-import.sh moves them into secrets/"
fi

# ------------------------------------------------------------ 3. load values
if [ "$only_local" -eq 1 ]; then
  JELLYMIND_ENV_FILES=("$settings")
  source_label=".env.local only"
else
  source_label="secrets files, then .env.local"
fi
jellymind_load_env
val() { printenv "$1" || true; }

echo "3. Settings (loaded from: $source_label)"
for key in JELLYMIND_JELLYFIN_URL JELLYMIND_AI_BASE_URL; do
  if printf '%s' "$(val "$key")" | grep -Eq '^https?://[^/[:space:]]+(/[^[:space:]]*)?$'; then ok "$key is a valid http(s) address"
  elif [ -z "$(val "$key")" ]; then bad "$key is empty"
  else bad "$key is not a valid http(s) address"; fi
done
for key in JELLYMIND_JELLYFIN_READ_ONLY JELLYMIND_JELLYFIN_ALLOW_TRANSCODE JELLYMIND_JELLYFIN_ALLOW_SIGN_IN; do
  case "$(val "$key")" in
    true|false) ok "$key is $(val "$key")" ;;
    '') warn "$key is empty; the default applies" ;;
    *) bad "$key must be true or false" ;;
  esac
done
[ "$(val JELLYMIND_JELLYFIN_READ_ONLY)" = "false" ] && warn "read-only mode is OFF"
[ "$(val JELLYMIND_JELLYFIN_ALLOW_TRANSCODE)" = "true" ] && warn "transcoding on the server is allowed"
[ "$(val JELLYMIND_JELLYFIN_ALLOW_SIGN_IN)" = "true" ] && warn "password sign-in is allowed (creates a session on the server)"
dims="$(val JELLYMIND_EMBEDDINGS_DIMENSIONS)"
if [ -n "$dims" ] && ! printf '%s' "$dims" | grep -Eq '^[1-9][0-9]*$'; then bad "JELLYMIND_EMBEDDINGS_DIMENSIONS must be a whole number"; fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

# ------------------------------------------------------------- 4. Jellyfin
echo "4. Jellyfin server (GET requests only)"
jf="$(val JELLYMIND_JELLYFIN_URL)"; jf="${jf%/}"
if [ -z "$jf" ]; then
  bad "no server address, skipped"
else
  code="$(curl -sS -m 8 -o "$tmp" -w '%{http_code}' "$jf/System/Info/Public" 2>/dev/null)"
  if [ "$code" = "200" ]; then
    ok "server reachable, version $(node -e 'try{console.log(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).Version||"?").slice(0,20))}catch{console.log("?")}' "$tmp")"
  else
    bad "server not reachable (http $code)"
  fi

  if [ -z "$(val JELLYMIND_JELLYFIN_API_KEY)" ]; then
    bad "JELLYMIND_JELLYFIN_API_KEY is empty"
  else
    code="$(curl -sS -m 8 -o "$tmp" -w '%{http_code}' \
      -H "Authorization: MediaBrowser Token=\"$(val JELLYMIND_JELLYFIN_API_KEY)\"" "$jf/Users" 2>/dev/null)"
    case "$code" in
      200)
        ok "API key accepted"
        JF_NAME="$(val JELLYMIND_JELLYFIN_USERNAME)" JF_ID="$(val JELLYMIND_JELLYFIN_USER_ID)" node -e '
          const users = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
          const norm = s => String(s || "").replace(/-/g, "").toLowerCase();
          const name = process.env.JF_NAME, id = process.env.JF_ID;
          const out = (tag, msg) => console.log(tag + "|" + msg);
          const byName = name ? users.filter(u => String(u.Name).toLowerCase() === name.toLowerCase()) : [];
          if (!name) out("warn", "JELLYMIND_JELLYFIN_USERNAME is empty");
          else if (byName.length === 1) out("ok", "username matches a user on the server");
          else out("bad", "username does not match any user on the server");
          if (!id) {
            if (byName.length === 1) out("ok", "user id is empty; it will be looked up from the username");
            else out("bad", "user id is empty and the username does not identify a user");
          } else if (!/^[0-9a-f]{32}$/.test(norm(id))) {
            out("bad", "JELLYMIND_JELLYFIN_USER_ID is not a Jellyfin id (it has " + id.length + " characters; an id is 32 hex characters). Leave it empty to use the username");
          } else if (!users.some(u => norm(u.Id) === norm(id))) {
            out("bad", "user id does not match any user on the server");
          } else if (byName.length === 1 && norm(byName[0].Id) !== norm(id)) {
            out("bad", "user id belongs to a different user than the username");
          } else out("ok", "user id matches a user on the server");
        ' "$tmp" | while IFS='|' read -r tag msg; do
          case "$tag" in ok) echo "  ok    $msg" ;; warn) echo "  warn  $msg" ;; *) echo "  FAIL  $msg" ;; esac
        done > "$tmp.out"
        cat "$tmp.out"
        passed=$((passed + $(grep -c '^  ok' "$tmp.out")))
        warned=$((warned + $(grep -c '^  warn' "$tmp.out")))
        failed=$((failed + $(grep -c '^  FAIL' "$tmp.out")))
        rm -f "$tmp.out"
        ;;
      401|403) bad "API key rejected (http $code)" ;;
      *) bad "could not check the API key (http $code)" ;;
    esac
  fi
  if [ -n "$(val JELLYMIND_JELLYFIN_PASSWORD)" ] && [ "$(val JELLYMIND_JELLYFIN_ALLOW_SIGN_IN)" != "true" ]; then
    note "a password is set but not tested or used: sign-in is off, so no sign-in request is sent"
  fi
fi

# ------------------------------------------------------------ 5. AI server
echo "5. AI server (GET requests only)"
ai="$(val JELLYMIND_AI_BASE_URL)"; ai="${ai%/}"
if [ -z "$ai" ]; then
  bad "no server address, skipped"
elif [ -z "$(val JELLYMIND_AI_API_KEY)" ]; then
  bad "JELLYMIND_AI_API_KEY is empty"
else
  code="$(curl -sS -m 10 -o "$tmp" -w '%{http_code}' \
    -H "Authorization: Bearer $(val JELLYMIND_AI_API_KEY)" "$ai/models" 2>/dev/null)"
  case "$code" in
    200)
      ok "API key accepted"
      for key in JELLYMIND_EMBEDDINGS_MODEL JELLYMIND_LLM_MODEL JELLYMIND_STT_MODEL; do
        want="$(val "$key")"
        if [ -z "$want" ]; then
          warn "$key is not chosen yet"
        elif WANT="$want" node -e '
            const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
            process.exit((d.data || []).some(m => m.id === process.env.WANT) ? 0 : 1);
          ' "$tmp"; then
          ok "$key names a model the server offers"
        else
          bad "$key names a model the server does not list"
        fi
      done
      note "models offered: $(node -e 'try{const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log((d.data||[]).map(m=>String(m.id).slice(0,40)).sort().join(", ")||"none")}catch{console.log("?")}' "$tmp")"
      ;;
    401|403) bad "API key rejected (http $code)" ;;
    000) bad "server not reachable" ;;
    *) bad "could not list models (http $code)" ;;
  esac
fi

echo
echo "Result: $passed passed, $failed failed, $warned warnings"
[ "$failed" -eq 0 ]
