#!/usr/bin/env bash
# Start a disposable Sakuban instance and a headless Chrome to drive it.
#
#   .claude/skills/verify-sakuban/scripts/up.sh [--from-repo-spec]
#
# Prints VERIFY_RUN=<id>. Pass that to every other script: VERIFY_RUN=<id> doctor.sh, browser.mjs, down.sh.
# The workspace is a fresh git repository seeded from fixtures/spec (or, with --from-repo-spec, a copy of
# this checkout's spec/). SAKUBAN_HOME is private to the run: it offers one agent, the free fake agent,
# and gives the workspace setup and check commands (fixtures/setup.sh, fixtures/check.sh).
set -euo pipefail

SKILL="$(cd "$(dirname "$0")/.." && pwd)"
APP="$(cd "$SKILL/../../.." && pwd)"
TMP="${TMPDIR:-/tmp}"
BASE="${SAKUBAN_VERIFY_DIR:-${TMP%/}/sakuban-verify}"
BASE="${BASE%/}"
CHROME="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"

[ -x "$CHROME" ] || { echo "No Chrome at $CHROME. Set CHROME_PATH." >&2; exit 1; }
[ -d "$APP/node_modules/tsx" ] || (cd "$APP" && bun install >/dev/null)
[ -d "$SKILL/scripts/node_modules/playwright-core" ] || (cd "$SKILL/scripts" && bun install >/dev/null)

RUN="$(date +%Y%m%d-%H%M%S)-$$"
DIR="$BASE/runs/$RUN"
EVIDENCE="$BASE/evidence/$RUN"
mkdir -p "$DIR/home" "$DIR/workspace/spec" "$DIR/chrome" "$EVIDENCE"

# Workspace: a git repository with one commit, which runs need.
if [ "${1:-}" = "--from-repo-spec" ]; then cp -R "$APP/spec/." "$DIR/workspace/spec/"
else cp -R "$SKILL/fixtures/spec/." "$DIR/workspace/spec/"; fi
(
  cd "$DIR/workspace"
  git init -q -b main
  git -c user.name=verify -c user.email=verify@localhost add -A
  git -c user.name=verify -c user.email=verify@localhost commit -q -m "Seed verification workspace"
)

# The author's Sakuban folder: one fake agent (no network, no cost), and setup and check commands
# for this workspace, so every run shows its setup and check results.
cat > "$DIR/home/config.json" <<JSON
{
  "runTimeoutMinutes": 5,
  "agents": {
    "fake": {
      "label": "Fake agent",
      "command": ["$SKILL/fixtures/fake-agent.sh", "{model}"],
      "prompt": "stdin",
      "parser": "text",
      "models": ["fake-small", "fake-fail"]
    }
  },
  "workspaces": {
    "$DIR/workspace": {
      "setup": ["$SKILL/fixtures/setup.sh"],
      "check": ["$SKILL/fixtures/check.sh"]
    }
  }
}
JSON

free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
PORT="$(free_port)"
CDP="$(free_port)"

(
  cd "$APP"
  SAKUBAN_HOME="$DIR/home" nohup node node_modules/.bin/tsx server/index.ts --dev --root "$DIR/workspace" --port "$PORT" \
    >"$DIR/server.log" 2>&1 &
  echo $! >"$DIR/server.pid"
)
nohup "$CHROME" --headless=new --remote-debugging-port="$CDP" --user-data-dir="$DIR/chrome" \
  --no-first-run --no-default-browser-check --disable-extensions --window-size=1440,900 about:blank \
  >"$DIR/chrome.log" 2>&1 &
echo $! >"$DIR/chrome.pid"

cat >"$DIR/state.env" <<ENV
RUN=$RUN
APP=$APP
URL=http://localhost:$PORT
PORT=$PORT
CDP=http://127.0.0.1:$CDP
WORKSPACE=$DIR/workspace
SAKUBAN_HOME=$DIR/home
EVIDENCE=$EVIDENCE
ENV

# Ready means the workspace answers with its chapters and the page itself is served.
for _ in $(seq 1 60); do
  if curl -sf "http://localhost:$PORT/api/workspace" | grep -q '"files"' \
    && curl -sf "http://localhost:$PORT/" | grep -q 'id="root"' \
    && curl -sf "http://127.0.0.1:$CDP/json/version" >/dev/null; then
    cat "$DIR/state.env"
    echo "VERIFY_RUN=$RUN"
    exit 0
  fi
  sleep 0.5
done
echo "Not ready after 30s. Server log: $DIR/server.log" >&2
tail -20 "$DIR/server.log" >&2
exit 1
