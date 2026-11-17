#!/bin/sh
# Model-check UndoInterleavings.tla with TLC.
#   verify/undo/tlc.sh [ordered|reorder|reorder-fix]...   (default: ordered reorder-fix)
# ordered      what the server guarantees today; must pass
# reorder-fix  the event stream may lag behind answers, with the proposed revision fix; must pass
# reorder      the same without the fix; fails on the known findings (see the skill)
# Needs Java 11+ and tla2tools.jar: set JAVA and TLA2TOOLS, or install them as pstack's /statechart does
# (mise install java@temurin-25 and tla2tools 1.7.4). TLC output for each config is kept in $OUT.
set -u
here=$(cd "$(dirname "$0")" && pwd)
JAVA=${JAVA:-$HOME/.local/share/mise/installs/java/temurin-25/bin/java}
TLA2TOOLS=${TLA2TOOLS:-$HOME/.local/share/mise/installs/http-tla2tools/1.7.4/tla2tools.jar}
[ -x "$JAVA" ] && [ -f "$TLA2TOOLS" ] || { echo "No Java or tla2tools.jar. Set JAVA and TLA2TOOLS." >&2; exit 2; }
tmp=${TMPDIR:-/tmp}
OUT=${OUT:-${tmp%/}/undo-tlc}
mkdir -p "$OUT"
[ $# -eq 0 ] && set -- ordered reorder-fix
status=0
for cfg in "$@"; do
  meta=$(mktemp -d "${tmp%/}/undo-tlc-meta.XXXX")
  "$JAVA" -XX:+UseParallelGC -cp "$TLA2TOOLS" tlc2.TLC -workers auto -metadir "$meta" \
    -config "$here/$cfg.cfg" "$here/UndoInterleavings.tla" >"$OUT/$cfg.out" 2>&1
  rm -rf "$meta"
  states=$(sed -n 's/.* \([0-9]*\) distinct states found.*/\1/p' "$OUT/$cfg.out" | tail -1)
  if grep -q "No error has been found" "$OUT/$cfg.out"; then
    echo "$cfg: all properties hold ($states distinct states)"
  else
    echo "$cfg: $(grep -m1 -E '^Error:' "$OUT/$cfg.out")  (full trace: $OUT/$cfg.out)"
    status=1
  fi
done
exit $status
