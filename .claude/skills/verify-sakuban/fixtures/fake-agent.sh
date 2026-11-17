#!/bin/sh
# A stand-in agent for verification runs. It costs nothing and talks to no network.
# Sakuban starts it in the run's worktree with the context on stdin; $1 is the model.
#   fake-small  writes FAKE_AGENT.md and exits 0
#   fake-fail   prints an error and exits 1, writing nothing
bytes=$(wc -c | tr -d ' ')
printf 'Fake agent (%s) read %s bytes of context.\n' "$1" "$bytes"
if [ "$1" = "fake-fail" ]; then
  printf 'Fake agent failed on purpose.\n' >&2
  exit 1
fi
printf '# Fake agent output\n\nWritten by the verify-sakuban fake agent for run %s.\n' "$SAKUBAN_RUN_ID" > FAKE_AGENT.md
printf 'Wrote FAKE_AGENT.md.\n'
