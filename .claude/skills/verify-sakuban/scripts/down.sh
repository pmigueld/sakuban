#!/usr/bin/env bash
# Stop the server and Chrome this run started, and delete its scratch state. Evidence is kept.
#   VERIFY_RUN=<id> down.sh
set -uo pipefail
TMP="${TMPDIR:-/tmp}"
BASE="${SAKUBAN_VERIFY_DIR:-${TMP%/}/sakuban-verify}"
BASE="${BASE%/}"
: "${VERIFY_RUN:?Set VERIFY_RUN to the id up.sh printed}"
DIR="$BASE/runs/$VERIFY_RUN"
[ -d "$DIR" ] || { echo "No run $VERIFY_RUN"; exit 0; }

for name in server chrome; do
  pidfile="$DIR/$name.pid"
  [ -f "$pidfile" ] || continue
  pid="$(cat "$pidfile")"
  # Only the pid we recorded, and its children (tsx starts a node child). Never by name.
  kids="$(pgrep -P "$pid" 2>/dev/null || true)"
  kill "$pid" $kids 2>/dev/null || true
  for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  kill -9 "$pid" $kids 2>/dev/null || true
done

# Logs are evidence too: keep them next to the proof before the run folder goes.
mkdir -p "$BASE/evidence/$VERIFY_RUN"
cp "$DIR"/*.log "$BASE/evidence/$VERIFY_RUN/" 2>/dev/null || true
rm -rf "$DIR"
echo "Stopped $VERIFY_RUN. Evidence kept in $BASE/evidence/$VERIFY_RUN"
