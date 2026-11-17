#!/usr/bin/env bash
# Read-only: is this verification instance worth driving?   VERIFY_RUN=<id> doctor.sh
set -uo pipefail
TMP="${TMPDIR:-/tmp}"
BASE="${SAKUBAN_VERIFY_DIR:-${TMP%/}/sakuban-verify}"
BASE="${BASE%/}"
: "${VERIFY_RUN:?Set VERIFY_RUN to the id up.sh printed}"
DIR="$BASE/runs/$VERIFY_RUN"
[ -f "$DIR/state.env" ] || { echo "FAIL no run $VERIFY_RUN under $BASE/runs"; exit 1; }
# shellcheck disable=SC1091
. "$DIR/state.env"
fail=0
check() { if eval "$2" >/dev/null 2>&1; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }

check "server process $(cat "$DIR/server.pid") alive" "kill -0 $(cat "$DIR/server.pid")"
check "chrome process $(cat "$DIR/chrome.pid") alive" "kill -0 $(cat "$DIR/chrome.pid")"
ws="$(curl -sf "$URL/api/workspace" || true)"
check "$URL answers /api/workspace" "[ -n '$( [ -n "$ws" ] && echo y)' ]"
check "server is serving $WORKSPACE (not some other workspace)" "printf '%s' '$ws' | grep -q '\"root\":\"$WORKSPACE\"'"
spid="$(cat "$DIR/server.pid")"
owner="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1)"
check "port $PORT is owned by our server (pid $spid or its child)" "[ -n '$owner' ] && { [ '$owner' = '$spid' ] || [ \"\$(ps -o ppid= -p '$owner' | tr -d ' ')\" = '$spid' ]; }"
check "server runs this checkout ($APP)" "ps -o args= -p $(cat "$DIR/server.pid") | grep -q 'server/index.ts'; [ \"\$(lsof -a -p $(cat "$DIR/server.pid") -d cwd -Fn | sed -n 's/^n//p')\" = '$APP' ]"
check "fake agent is the configured agent" "curl -sf $URL/api/agents | grep -q '\"fake\"'"
check "config.json accepted (no config warnings in the server log)" "! grep -q 'config.json' '$DIR/server.log'"
check "chrome DevTools at $CDP" "curl -sf $CDP/json/version"
echo "app commit $(git -C "$APP" rev-parse --short HEAD)$(git -C "$APP" diff --quiet || echo ' (+ uncommitted changes)')"
echo "evidence  $EVIDENCE"
exit $fail
