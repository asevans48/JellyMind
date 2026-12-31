#!/bin/bash
# Runs a command. When it fails, the end of what it said is put in a note on the run, which can be read without
# opening the log.
#   .github/noted.sh <title> <command> [arguments]
title=$1
shift
log=$(mktemp)
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
[ "$status" = 0 ] && exit 0
# A note holds 4 KB and drops the end of anything longer.
text=$(tail -n 60 "$log" | tr -d '\r' | tail -c 3300 | sed -e 's/%/%25/g' | awk '{printf "%s%%0A", $0}')
echo "::error title=$title::exit code $status%0A$text"
exit "$status"
