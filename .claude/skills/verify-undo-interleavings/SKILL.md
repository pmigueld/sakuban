---
name: verify-undo-interleavings
description: Proves Sakuban's chapter edits, undo and redo stay correct in every order of server answers, file events and outside writes, with a TLA+ model checked by TLC (verify/undo/UndoInterleavings.tla) and an exhaustive interleaving check of the real store code (verify/undo/interleavings.check.ts). Use before merging any change to chapter writes, the edit queue, undo/redo, applyFiles or the server's write/flush order, and whenever a bug report mentions undo, redo, "changed since", a lost edit or stale chapter text.
---

# Verify undo interleavings

## What it proves

The promise: **undo and redo never overwrite text the author has not seen, and the outcome of the author's actions does not depend on network timing.** When it breaks, one of three things happens. The author silently loses text that someone else (an agent, an editor, git) wrote. An edit, undo or redo is refused with a false "changed since" message and dropped for good. Or an edit is silently skipped.

Two checks hold the same properties:

| Property | Plain statement |
| --- | --- |
| P1 `OthersTextSurvives` | Once another program's text is on disk, no write from the page removes it. |
| P2 `AskOrderWins` and `NoFalseConflict` | With no outside writer, the chapter ends exactly as if each action ran alone, in the order asked, and the author is never told of a conflict nobody caused. |
| P3 `Converges` | When everything has settled, the page shows what is on disk. |
| P4 | Every action asked for settles, so nothing deadlocks. This is TLC's deadlock check. In vitest it is "Finishes". |

1. **TLA+ model, `verify/undo/UndoInterleavings.tla`** (the main check). It is a model of the design, with each action commented with the code it stands for. The author asks for **any** mix of up to 5 status edits, undos and redos, and another program writes up to 2 times. TLC checks every reachable state: 5.0M distinct states under `ordered` and 12.3M under `reorder-fix`. It covers far more than the vitest check, but it is a hand model, so it is only as true as its comments.
2. **Real-code check, `verify/undo/interleavings.check.ts`.** It runs the real `src/store/actions.ts`, `history.ts` and `sessionMachine.ts`, with only `api.writeFile` and the event stream replaced by a fake server you can step. It explores every order of steps for a fixed list of short action scripts (`SCRIPTS`). Use it to confirm on the real code what the model says, one bug path at a time.

## Run it

```sh
bun run verify:tla                 # TLC: ordered + reorder-fix, both must pass (about 45 s)
bun run verify:tla reorder         # TLC without the fix: fails on the known findings below
bun run verify                     # real code, ordered transport (about 2.5 min)
VERIFY_TRANSPORT=reorder bun run verify   # real code, reorder: fails on the known findings
```

`verify:tla` needs Java 11+ and `tla2tools.jar`. `verify/undo/tlc.sh` finds the copies installed by mise (`java@temurin-25` and tla2tools 1.7.4, the versions pstack's `/statechart` pins). Set `JAVA` and `TLA2TOOLS` to use others. TLC's full output for each config lands in `$TMPDIR/undo-tlc/<config>.out`.

**Read every TLC result with the pstack `/statechart` skill.** It turns an invariant violation into its shortest path in plain words, and charts the states when the check passes. Work on a copy of the spec and config in a scratch folder. The model has more states than its chart budget, so expect bug paths rather than a full chart. After the first break it bounds each rerun, so check the rules it lists as "not checked" with plain TLC by removing the broken invariants from a copy of the config.

## Configs and bounds

| Config | Transport | Fix | Expected |
| --- | --- | --- | --- |
| `ordered.cfg` | The page receives events and answers in the order the server sent them. The server publishes a write's event before answering, because `PUT /api/files` in `server/app.ts` awaits `watcher.flush()`. | off | pass |
| `reorder.cfg` | Events and answers come down separate connections, so an event can arrive after later answers. Nothing in the page's code assumes otherwise. | off | fails: the findings below |
| `reorder-fix.cfg` | as reorder | on: `applyFiles` takes a file only if its server revision is newer than the page's copy | pass |

All three configs set `MaxAsks = 5` and `MaxOthers = 2`, over one chapter with two sections and three statuses. The vitest scripts are listed in `SCRIPTS`: 3 or 4 actions, with at most one outside write.

**Not modeled:** two pages open on one workspace, snapshot reloads after the first open (`applySnapshot` with `first: false`), chapter rename and delete, a dropped stream, network errors other than 409, edits other than status changes (they share the same `editChapter` → `queueChapterEdit` → `writeChapterEdit` path), and the order `recordEdit` keeps by `seq` (with one chapter, edits land in the order asked). The fix in `reorder-fix` is a proposal. It is not in the code, and the server sends no revision today.

## Known findings (recorded 2026-11-17 at 80336ca, still present at 74daaae)

All three need the event stream to deliver a write's event after a later answer: the `reorder` transport. Under `ordered`, every property holds. Over HTTP the event stream and write answers are separate connections, so their order is likely but not guaranteed. The desktop app's transport may differ. The root cause is the same in all three: `applyFiles` in `src/store/actions.ts` takes any file whose hash differs from the page's copy, even an older one.

1. **The page shows old text after another program writes** (`Converges`). The path: you change a status, it is written and answered, then another program writes. Your edit's late event then arrives and puts your older text back on screen, where it stays until the next event.
2. **An undo or redo is refused and dropped** (`NoFalseConflict`). The path: two edits land, then the first edit's event arrives late, so the page shows stale text. Undo compares it with what it expects, says "That chapter has changed since…", and drops the entry for good. The same happens to a redo after an undo.
3. **An edit is silently lost** (`AskOrderWins`). The path: you set a status to A, then B, then A again. Edit 1's late event makes the page think the status is already A, so the third edit changes nothing on the page and is never written. Disk stays at B, and no message is shown.

All three were replayed on the real code with `VERIFY_TRANSPORT=reorder bun run verify`. Finding 3 is the script `edit, edit back, edit again`. `reorder-fix` shows that a revision check in `applyFiles` removes all three within the bounds.

## Is my change covered?

The model and the real-code check cover these. If your change touches any of them, run both:

- `src/store/actions.ts`: `applyFiles`, `handleServerEvent` (`files`), `writeChapterEdit`, `editChapter`, `queueChapterEdit`, `settleChapterEdits`, `moveEntry`, `undo`, `redo`, `takeHistoryTurn` (with `historyAsked`, `historyDone`, `waitingEdits`), `setStatus`, `onSection`
- `src/store/history.ts`: everything
- `src/store/sessionMachine.ts`: `SERVER_EVENT` handling in the `workspace` region (real-code check only)
- `server/workspace.ts` `writeSpecFile` (the CAS on `baseHash`, and the 409 carrying the current file), and `server/app.ts` `PUT /api/files` awaiting `watcher.flush()` before answering

**Sync commit: `74daaae`** (develop, after PR #9 "run-endings"). Both checks were last confirmed to describe the code at that commit. Work lands on `develop`; `main` is far behind, so diff against the sync commit, not against `main`. `git diff 74daaae -- src/store/actions.ts src/store/history.ts src/store/sessionMachine.ts server/workspace.ts server/app.ts` shows what changed since.

Also look past those files for new code that reaches the guarded state: anything that writes into the workspace's `spec/` folder, publishes a `files` event, or calls `applyFiles`, `setFiles`, `editChapter` or `clearHistory`. Such code is a new writer or a new way into the page's copy, and the model has to say so. The `run` and `run-event` messages that the run engine publishes (`publish` in `server/runs/engine.ts`) share the event stream but never touch chapters, so the model leaves them out.

Sync history: `80336ca` created. `74daaae` checked PR #9's 13 commits. They added `resumeRun` and run types in `src/store/actions.ts`, `src/api/client.ts` and `src/core/types.ts`, and setup and check commands that run in the run's worktree (`server/runs/scripts.ts`). None of them touches chapter writes or `files` events, so nothing in either check had to change.

Move the sync commit forward only after reading that diff and confirming that each TLA+ action still matches the code its comment names, and that the fake server in the vitest check still behaves as the server does.

## Reading a failure

- **Real bug:** the path is something the real page and server can do, and a property broke. Replay it on the real code. Add it to `SCRIPTS` if no script covers it, run under the matching `VERIFY_TRANSPORT`, and report it with the path in plain words. Never weaken a property, shrink a bound or remove an action to make it pass.
- **Modeling error:** the path does something the code cannot do. For example, a job starts while another is in flight, an undo starts before the queue is empty, or (under `ordered`) an event overtakes an answer sent before it. If the real code does not reproduce the path, assume the model is wrong until shown otherwise. Fix the model and say which comment was wrong.
- **vitest-specific:** if new code waits on a timer, the checker's `flush()` (three zero-delay timeouts) may stop before a resting point. P4 then reports actions that never settled.

## When you change the behavior on purpose

Update the TLA+ action, and its comment, that stands for the code you changed, and the fake server or `SCRIPTS` in the vitest check. Update this file's findings and scope, then confirm both checks can still fail. Here are two breaks that must be caught, in the code or in a copy of the model:

- Undo's guard: in `moveEntry`, return `to` without comparing `chapter.content === from`. In the model, make `PageWrites` never take the stale branch. **P1** must fail.
- The undo wait: drop the `historyDone < historyAsked` branch in `editChapter`. In the model, make `AskEdit` always queue directly. **P2** must fail.

Both were caught on 2026-11-17, by vitest on the real code and by TLC on the model. The undo guard break was caught again on the code at `74daaae`. Drop the scratch change, rerun, and move the sync commit.
