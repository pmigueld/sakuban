# Run endings

When a run fails, the run row, the run detail and the ledger say why, in a word or two after the status. The detail also gives the reason in full, and the log ends with it. The check is not run after an agent that failed.

## Sub-features

- `ending-label` shows `Failed · <ending>` in the row, the detail and the ledger. The endings are `Agent error`, `Usage limit`, `Sign-in`, `Provider error`, `Setup failed`, `Cancelled`, `Time limit`, `Interrupted` and `Could not start`.
- `ending-reason` gives the full reason under the detail's header, and as the log's last line.
- `ending-no-check` skips the check after a failed agent; the setup result is still shown.
- `ending-resume` offers Resume on a run that stopped early. This is not reachable with the fake agent; see Gotchas.

## How to get to it (user POV)

- Start a run that fails, then read its row in the margin's Runs tab, open it, or find it in the Ledger.

## Driving it with browser.mjs

Preconditions:

- Baseline. Doctor reports `fake agent is the configured agent`. The fake agent's `fake-fail` model prints an error and exits 1.

- **Start a failing run.** Run `b click --role heading --name Harvest`. If `fake-small` is still ticked from another feature, untick it with `b click --role button --name fake-small`. Then run `b click --role button --name fake-fail`, `b click --role button --name "Run on 1 model"`, and `b wait --role button --name "Fake agent · fake-fail Failed" --loose --timeout 30000`. The row reads `Failed · Agent error Slice 0s just now Tokens not reported +0 −0 in 0 files`, with no `Check …` word.
- **Detail.** Run `b click --role button --name "Fake agent · fake-fail" --loose`. The header shows `Failed · Agent error` and the paragraph `"The agent exited with code 1: Fake agent failed on purpose."`. There is a `Setup: Passed …` row, no `Check` row, and no Resume button.
- **Log.** Run `b click --role tab --name Log`. A `STDERR` line reads `Fake agent failed on purpose.`, and the last `ERROR` line reads `Finished: failed (The agent exited with code 1: Fake agent failed on purpose.)`.
- **Ledger.** Run `b click --role radio --name Ledger`. The Harvest row reads `… Fake agent · fake-fail Failed · Agent error … +0 −0 sakuban/harvest-<runid>`.
- **Proof.** Save `b snapshot --css '.margin' --out run-endings/detail.aria.txt` and `b screenshot --out run-endings/failed.png` from the detail, before switching to the Ledger.

## Gotchas

- Only `Agent error` is reachable with the fake agent. To reach `Setup failed`, `fixtures/setup.sh` would have to fail. `Usage limit`, `Sign-in` and `Provider error` come from the built-in agents' output parsers (`server/runs/parsers.ts`) and are proven by `server/test/parsers.test.ts` fixtures, not here.
- Resume needs a run that failed or was cancelled with a session id from its agent. Custom agents report none, so no Resume button appears here. Proving it needs a real, billed `claude` or `opencode` run.
- A failed run makes no commit, so it has no `Changes` to apply.
