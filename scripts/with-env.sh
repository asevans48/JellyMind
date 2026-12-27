#!/usr/bin/env bash
# Run a command with JellyMind settings and secrets in its environment.
#
#   scripts/with-env.sh <command> [args...]
#
# The values go straight from the files on this machine into the command's environment.
# They are not printed and do not appear in the command line.
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/with-env.sh <command> [args...]" >&2
  exit 2
fi

# shellcheck source=scripts/load-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/load-env.sh"
jellymind_load_env

exec "$@"
