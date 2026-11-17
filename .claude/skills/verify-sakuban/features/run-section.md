# Run a section

A user sends a section to an agent. The agent works in its own worktree and branch, with the workspace's setup command run before it and its check command after. The user then reads what the run did and applies its changes to their checkout, staged.

## Sub-features

- `run-launch` starts one run per ticked model from the margin's Runs tab.
- `run-list` lists the section's runs with model, status, duration, the check result and lines changed.
- `run-detail` shows the summary, branch, worktree, command, setup and check results, changes, log and context.
- `run-apply` applies the run's changes to the author's checkout, staged and not committed.
- `run-ledger` lists the run in the Ledger view.

## How to get to it (user POV)

- Select a section, then use the Runs tab's launcher in the margin.
- Select a section and press `R` to open the launcher.
- Choose `Run this section` (the play button) on a selected section.

## Driving it with browser.mjs

Preconditions:

- Baseline. Doctor reports `fake agent is the configured agent` and `config.json accepted`.
- Tick only `fake-small` (or `fake-fail`, see [Run endings](./run-endings.md)). A `claude`, `opencode` or other real model chip starts a real, billed run.

- **Select.** Run `b click --role heading --name Beds`. The margin's title reads `Beds 01-garden#beds` (text, not a heading), and the Runs tab shows `≈… tokens of context`.
- **`R` key.** Run `b click --role tab --name History`, `b click --role heading --name Beds` (this moves focus out of the tablist, which keeps its own keys), then `b press --key r`. The `Runs` tab is selected again.
- **Play button.** Run `b click --role tab --name History`, then `b click --role button --name "Run this section"`. The `Runs` tab is selected again.
- **Tick the model.** Run `b click --role button --name fake-small`. The chip is `[pressed]` and the button reads `Run on 1 model`.
- **Start.** Run `b click --role button --name "Run on 1 model"`, then `b wait --role button --name "Fake agent · fake-small Succeeded" --loose --timeout 30000`. The row reads `Succeeded Slice 0s just now Check passed Tokens not reported +3 −0 in 1 file`.
- **Detail.** Run `b click --role button --name "Fake agent · fake-small" --loose`. The detail shows:
  - The summary `Fake agent (fake-small) read N bytes of context. Wrote FAKE_AGENT.md.`
  - The branch `sakuban/beds-<runid>` and a worktree under `$SAKUBAN_HOME/worktrees/`.
  - The command `…/fake-agent.sh fake-small`.
  - The rows `Setup: Passed … fixtures/setup.sh` and `Check: Passed … fixtures/check.sh`, each with `Show output`.
  - No Resume button.
- **Proof, part 1.** Run `b snapshot --css '.margin' --out run-section/detail.aria.txt` now. The margin is not shown in the Ledger.
- **Second view.** `git -C "$WORKSPACE" branch` lists the run's branch, and `ls "$SAKUBAN_HOME"/worktrees/*/*/FAKE_AGENT.md` finds one file.
- **Setup and check output.** Run `b click --role button --name "Show output" --nth 0` and `--nth 1`. `b text --css '.margin'` contains `verify-sakuban setup ran in <worktree>` and `verify-sakuban check: FAKE_AGENT.md is there`.
- **Log.** Run `b click --role tab --name Log` and `b wait --text "Wrote FAKE_AGENT.md." --loose`. The log goes in this order: `Created worktree …`, `Setup: …`, `Setup passed in 0 s`, `Started Fake agent (fake-small) in …`, then the agent's two lines.
- **Context.** Run `b click --role tab --name Context --nth 1`. The margin has a `Context` tab too, so `--nth 1` is the run's. The panel starts `Exactly what this run was given.` followed by `<sakuban_run target="01-garden#beds" …>`.
- **Changes.** Run `b click --role tab --name "Changes 1"`. The panel shows `1 commit since <sha>, +3 −0`, `FAKE_AGENT.md +3 −0 added`, and an `Apply to main` button.
- **Apply.** Run `b click --role button --name "Apply to main"` and `b wait --text "applied to main and staged" --loose`. `git -C "$WORKSPACE" status --short` shows `A  FAKE_AGENT.md`. The button becomes `Apply again` with `Applied and staged <time>.`, and `Adopted` is `[pressed]`.
- **Proof, part 2.** Run `git -C "$WORKSPACE" status --short > "$EVIDENCE/run-section/git-status.txt"`.
- **Ledger.** Run `b click --role radio --name Ledger`. A row reads `Beds slice · <rev> Fake agent · fake-small Succeeded Check passed adopted <time> 0s — — — — — +3 −0 sakuban/beds-<runid>`, and the total row reads `Total of 1 run`. Save `b screenshot --out run-section/ledger.png`.

## Gotchas

- The fake agent reports no tokens or cost, so those cells read `—`. That is expected and not a failure of the token display. Prove token figures with a parser fixture, not this agent.
- The duration runs from the agent's start to its exit, so a fake run reads `0s`.
- The run row's accessible name includes live figures (`0s just now`), so always match it with `--loose`.
- Applying marks the run `adopted` in the ledger.
- The margin exists only in Columns and Document. Take margin snapshots before switching to the Ledger.
- The check runs only after an agent that succeeded, and only when `config.json` names this workspace under `workspaces`. `up.sh` does that. A run with no such entry has no Setup or Check rows and no `Check passed`.
- Resume is not reachable here. `canResume` needs a failed or cancelled run whose agent reported a session, and a custom agent never does. Proving it needs a built-in agent (`claude`, `opencode`), which means a real, billed run.
- A run needs at least one commit in the workspace. `up.sh` makes one, but a workspace you rebuild by hand needs one too.
