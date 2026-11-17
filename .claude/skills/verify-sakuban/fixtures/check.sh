#!/bin/sh
# The workspace's check command for verification runs: runs in the worktree after an agent that
# succeeded. It passes when the fake agent left its file behind.
if [ -f FAKE_AGENT.md ]; then echo 'verify-sakuban check: FAKE_AGENT.md is there'; exit 0; fi
echo 'verify-sakuban check: FAKE_AGENT.md is missing' >&2
exit 1
