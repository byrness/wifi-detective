#!/bin/bash
# Quits the app at several moments while it's opening, and once after. It has to stop every time. An app that shows an
# error or waits for something instead never closes, and only some of these moments used to show that.
#
#   electron/check-quit.sh <the app's program> [arguments]
#
# It uses its own empty data folder and finds its own copy's address, so it can run while Wi-Fi Detective is open.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; cat "$work/log" >&2; exit 1; }

work=$(mktemp -d)
pid=""
cleanup() {
  [ -n "$pid" ] && kill -9 "$pid" 2> /dev/null && wait "$pid" 2> /dev/null
  rm -rf "$work"
}
trap cleanup EXIT

listening() { lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN > /dev/null 2>&1; }

for pause in 0 0.05 0.1 0.2 0.4 3; do
  "$@" --user-data-dir="$work/data" > "$work/log" 2>&1 &
  pid=$!
  # The window starts loading as soon as the server is ready
  for _ in $(seq 600); do
    listening && break
    kill -0 "$pid" 2> /dev/null || fail "the app closed while starting"
    sleep 0.02
  done
  listening || fail "the app didn't start"
  sleep "$pause"
  kill "$pid"
  for _ in $(seq 100); do
    kill -0 "$pid" 2> /dev/null || break
    sleep 0.1
  done
  if kill -0 "$pid" 2> /dev/null; then fail "the app was still open 10 seconds after quitting it, ${pause}s after it started loading"; fi
  wait "$pid" 2> /dev/null || true
  pid=""
done
echo "ok: the app quits, even while it's opening"
