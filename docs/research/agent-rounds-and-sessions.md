# What each agent allows for rounds and reopening a session

Facts for two later decisions: how a run may repeat, and how a finished run can be found and opened in the tool it ran in. This note makes neither decision.

Checked on 2026-12-20 against Claude Code 2.1.353, codex-cli 0.179.0, Pi 1.5.2 and opencode 2.4.5, using official docs, `--help` output, and the source at each version's tag. Claude Code's facts come from its docs as published that day, which do not say which version each line describes unless noted. No agent was run: nothing here was tested, and anything I worked out instead of reading is marked *inferred*.

## Short answer

- **A cap on rounds.** Only Claude Code has a flag for it (`--max-turns`). opencode has a setting on an agent (`steps`). Codex and Pi have no cap.
- **A built-in loop toward a goal.** Claude Code, Codex and opencode each have one; Pi does not. Claude Code's works in a non-interactive run. Codex's does too since 0.178.0, but only if the prompt asks for a goal. I found no way to start opencode's from `opencode run`.
- **Continuing without a person.** All four can continue a finished session by ID with any new prompt.
- **Reopening by a person.** All four can open a non-interactive session by its ID. Claude Code and Codex leave such sessions out of their default pickers, so the person needs the ID.
- **What breaks reopening.** A removed worktree stops Pi's non-interactive resume. Claude Code resumes in the current folder instead. A session made inside a sandbox or on another machine stays there unless its file is moved.
- **Sakuban** can already continue a session with all four, but sets no cap or goal, stores no stop reason beyond its own categories, and shows no reopen command. Its token and cost counts are probably wrong in two cases: continued Claude Code runs, and Codex runs that follow a goal.

## Comparison

| | Claude Code 2.1.353 | Codex 0.179.0 | Pi 1.5.2 | opencode 2.4.5 |
|---|---|---|---|---|
| What one "turn" is | One model response with its tool calls | Everything done for one prompt | One model response with its tool calls | Called a "step": one model response |
| Cap per invocation | `--max-turns`, `--max-budget-usd` | None for turns; a goal can have a token budget | None | `steps` on an agent; no flag |
| Built-in goal loop | `/goal`, also with `-p` | Goals, also in `exec` | None; an extension can do it | `/goal`, interactive only as far as I found |
| Who decides the goal is met | A small fast model, from the conversation only | The working model itself | – | The session's model, as a reviewer |
| Built-in limit on that loop | None by default; write one into the condition | None by default; optional token budget | – | 50 rounds, or 3 without progress |
| Continue non-interactively | `claude -p --resume <id>` | `codex exec resume <id>` | `pi --mode json --session <id or path>` | `opencode run --session <id>` |
| Caller can choose the ID | Yes, `--session-id` | No | Yes, `--session-id` | Yes, `--session` creates a missing one |
| Turns in the output | Yes, `num_turns` | No | Count the `turn_end` events | Count the `step_finish` events |
| Stop reason in the output | Yes, `subtype` and `terminal_reason` | Only completed or failed | Per message, `stopReason` | Per step, `reason`; or an `error` event |
| Reopen by hand | `claude --resume <id>` | `codex resume <id>` | `pi --session <id or path>` | `opencode --session <id>` |
| In the default picker | No | No | Yes, if stored in the default place | Yes, unless `--archived` |
| Stored in | `~/.claude/projects/` | `~/.codex/sessions/` | `~/.pi/agent/sessions/` | One SQLite database |
| Session's folder is gone | Resumes in the current folder | Not confirmed | Non-interactive: error. Interactive: asks | Typed "not found" error |

## Claude Code (2.1.353)

**Cap**

- `--max-turns` works in print mode only and has no default ([CLI reference][cc-cli]). `claude --help` does not list it. `CLAUDE_CODE_MAX_TURNS` does the same ([environment variables][cc-env]).
- The count is each turn with tool calls, plus one for the final text. Reaching the cap ends the run with `error_max_turns` and no final answer ([agent loop][cc-loop]). The docs suggest resuming with a higher limit ([sessions, SDK][cc-sdk-sessions]).

**Goal** ([goal page][cc-goal])

- `claude -p "/goal <condition>"` runs the whole loop in one invocation.
- After each turn a small fast model answers "not yet met", "met" or "impossible". It sees only the conversation: it runs no commands and reads no files. The condition must be something the agent's own output can show.
- The condition can be up to 4,000 characters. The documented way to bound it is to write the bound in, for example "or stop after 20 turns".
- An active goal comes back when the session is resumed, with its turn count reset.
- A Stop hook can also keep a run going, up to 8 blocks in a row without a tool call ([hooks][cc-hooks]).

**Output.** The result event has `num_turns`, `subtype`, `stop_reason`, `terminal_reason`, `is_error` and `permission_denials` ([TypeScript reference][cc-ts]).

**Continue**

- `claude -p --resume <id>` takes any new prompt. An absolute path to the session's `.jsonl` file works in place of the ID ([CLI reference][cc-cli]).
- The model is restored. The permission mode is that of a new `-p` run ([sessions][cc-sessions]).
- **Since 2.1.277 a resumed run reports the whole session's cost and usage, earlier runs included.** Before that, each run started at zero ([cost tracking][cc-cost]).
- Two processes on one session write to one file, and messages can be lost ([sessions][cc-sessions]).

**Store and reopen**

- Files are at `~/.claude/projects/<folder>/<id>.jsonl` and are deleted after 30 days by default ([sessions][cc-sessions]).
- `-p` sessions are left out of the picker and of `claude --continue`, but `claude --resume <id>` opens them ([sessions][cc-sessions]). The ID is found from any folder on the machine ([headless][cc-headless]).

**What breaks it**

- *Removed worktree:* it resumes in the current folder. The docs say this for a session chosen in the picker ([sessions][cc-sessions]) and for worktrees Claude Code made itself ([worktrees][cc-worktrees]). For a worktree made by another program and a session opened by ID, I expect the same (*inferred*).
- *Container, sandbox or other machine:* session files stay where they were made. The file has to be moved under `~/.claude/projects/` on the new machine ([sessions, SDK][cc-sdk-sessions]).

## Codex CLI (0.179.0)

**Cap.** `codex exec --help` lists none.

**Goal**

- Goals are on by default ([features][cx-features]). The model creates one with a tool, "only when explicitly requested by the user or system/developer instructions" ([goal_spec.rs:58][cx-goalspec]). An interactive user can type `/goal` ([CLI docs][cx-cli]); I found no handling of `/goal` in `codex exec`.
- **Since 0.178.0, `codex exec` keeps going through a goal's follow-up turns** ([release][cx-178], [exec/src/lib.rs:1443][cx-follow]). It does not when `--output-schema` is given or the thread resumed in plan mode. If the next goal turn does not start in 30 seconds, it stops with an error ([lib.rs:1781][cx-wait]).
- The model may mark a goal "blocked" only after the same obstacle in three turns in a row ([continuation.md:46][cx-cont]).

**Output.** The events are `thread.started`, `turn.started`, `turn.completed` with usage, `turn.failed` with a message, `item.*` and `error` ([exec_events.rs][cx-events]). There is no turn count, stop reason or goal status.

**Continue**

- `codex exec resume <id or name> [prompt]`; `-` reads the prompt from stdin (`--help`).
- The saved folder and sandbox are restored unless overridden. A `sandbox_mode` given with `-c` counts as an override ([lib.rs:1925-1951][cx-perm]).
- `--worktree` is refused when resuming ([lib.rs:380][cx-worktree]).

**Store and reopen**

- Files are under `~/.codex/sessions/`, by date, with the ID at the end of the name. `CODEX_HOME` moves them.
- `codex resume <id>` opens one. The picker and `--last` need `--include-non-interactive` to show `exec` sessions (`codex resume --help`).

**What breaks it**

- *Different folder:* the interactive tool asks whether to use the session's folder or the current one ([session_resume.rs:84][cx-cwd]).
- *Removed worktree:* not confirmed. That function does not check that the saved folder exists.
- *Container or other machine:* the file and its index are local to the machine (*inferred* from where they are stored).

## Pi (1.5.2)

**Cap and goal**

- I found neither in the docs or source. An extension can keep a run going by returning `continue: true`; the docs warn that doing so without a condition can loop forever ([extensions][pi-ext]).
- One invocation can carry several prompts. Each extra message argument is sent as its own prompt after the one before it settles ([print-mode.ts:138-144][pi-print]).

**Output**

- JSON mode prints `turn_start` and `turn_end` for each response but no total. Each assistant message has a `stopReason`: `stop`, `length`, `toolUse`, `error`, `aborted`, `deferred` or `pending` ([types.ts:497][pi-stop]).
- JSON mode can exit 0 after a provider error, because only text mode sets the failing exit code ([print-mode.ts:146-169][pi-print]).

**Continue.** `--session <path or id>`, `--session-id <id>` (opens or creates), `--continue` or `--fork` (`pi --help`).

**Store and reopen.** Files are under `~/.pi/agent/sessions/`, grouped by folder. `--session-dir`, `PI_CODING_AGENT_SESSION_DIR` or the `sessionDir` setting moves them ([sessions][pi-sessions]). I found no automatic deletion.

**What breaks it**

- *Different folder:* a session always runs in the folder it was created in ([sessions][pi-sessions]).
- *Removed worktree:* interactive Pi offers Continue here, Fork or Cancel. Other modes exit with an error ([sessions][pi-sessions], [main.ts:745-767][pi-main]).
- *Custom session folder:* searching by ID finds only sessions from the current folder ([session-manager.ts:1890-1907][pi-find]). Passing the file's path avoids this.

## opencode (2.4.5)

**Cap.** An agent's `steps` setting limits its model steps ([agents][oc-agents]). On the last step tools are off and the model is told to summarise ([llm.ts:277-300][oc-llm], [max-steps.ts][oc-max]). The run then appears to end like any other (*inferred*). The setting can also be passed in the `OPENCODE_CONFIG_CONTENT` variable, without a file ([config.ts:328][oc-config]).

**Goal** ([goal.ts][oc-goal])

- After each round a reviewer answers done, continue, blocked, paused or wait. The goal pauses after 50 rounds, 3 rounds without progress, or 30 idle minutes.
- `opencode run` sends its text as a plain prompt ([noninteractive.ts:218][oc-run]), so `/goal` there looks unsupported. I did not confirm how the server treats it.
- **Starting a second server pauses goals that are active in the first.** A source comment says the code "assumes one server process per database" ([goal.ts:326-329][oc-goal-boot]).

**Output.** `--format json` prints `step_start`, `step_finish` (reason, cost, tokens), `text`, `tool_use`, `error` and a few others. There is no total and no final success event ([noninteractive.ts][oc-run]).

**Continue.** `opencode run --session <id>`, `--continue` or `--fork`. An ID that does not exist is created, not refused (`opencode run --help`).

**Store and reopen**

- Sessions are in one SQLite file, `opencode.db`, in the data folder, normally `~/.local/share/opencode`. `OPENCODE_DB` changes it ([database-path.ts][oc-db]).
- `opencode --session <id>` opens one. `opencode session list` lists the current project's sessions. `--archived` keeps a run out of the interactive lists ([commands][oc-cmds]).

**What breaks it**

- *Different folder:* nothing; it uses the session's own folder ([session-target.ts:46-53][oc-target]).
- *Removed worktree:* the server returns a "location not found" error ([location.ts:26][oc-loc]). I did not confirm what the interactive tool shows.
- *Container or other machine:* `opencode session export` and `session import --directory` move a session ([commands][oc-cmds]).

## What Sakuban does today

Line numbers are from commit `f3291d1`.

| | Claude Code | Codex | Pi | opencode |
|---|---|---|---|---|
| Resumes a session | Yes | Yes | Yes | Yes |
| Sakuban chooses the ID | Yes | No | Yes | No |
| Reads the session back after the run | No | Yes | No | Yes |
| Isolation | off, sandbox | off | off, container | off |
| Declared at | `server/agents/claude.ts:9` | `server/agents/codex.ts:77` | `server/agents/pi.ts:29` | `server/agents/opencode.ts:12` |

- **No cap and no goal.** No adapter declares or passes either. An author can add flags such as `--max-turns` through `extraArgs` (`server/agents/claude.ts:20`). A Claude Code run that hits that cap would be recorded as failed with an agent error (`server/runs/parsers.ts:337-339`, `server/runs/engine.ts:1332-1337`).
- **One follow-up per run, with fixed input.** A continuation or resume is a new run in the same worktree and session. It is refused if the worktree is gone, the isolation changed, or the run was already followed up. A continuation also needs a changed specification; a resume needs an unfinished run (`server/runs/engine.ts:1739-1860`). The input is always a note Sakuban writes (`server/runs/continuation.ts`).
- **`usage.turns` means different things.** It is `num_turns` for Claude Code, assistant messages for Pi, steps for opencode, and rises in the token count for Codex (`server/runs/parsers.ts:395`, `:788`, `:504`; `server/agents/codex.ts:68`).
- **No reopen command.** The session ID is stored (`src/core/types.ts:267`), but I found the interface using it only to decide whether a run can be followed up (`src/lib/runs.ts:64`, `src/features/margin/RunDetail.tsx:347`).

**Where it differs from the agents as they are now**

1. **Claude Code usage is probably counted twice.** The parser takes `modelUsage` and `total_cost_usd` as this run's own (`server/runs/parsers.ts:367-394`). Since 2.1.277 a resumed session's totals include its earlier runs. I found no test or code that subtracts them.
2. **Codex usage is probably too low when a goal runs.** `sessionRecord` starts again at every `task_started`, so only the last turn counts (`server/agents/codex.ts:58-64`). ADR 0009 describes this as intended, for one turn per run. *Inferred*, assuming each goal turn writes that event.
3. **opencode now accepts a chosen session ID**, while the adapter declares that it does not.
4. **opencode's final step may no longer be missing.** ADR 0004 and 0009 say standard output drops it. The 2.4.5 source prints events it missed before it exits ([noninteractive.ts:364][oc-reconcile]).
5. **Sakuban may pause the author's own opencode goals.** It starts each run with `--standalone`, a second server on the same database (`server/agents/opencode.ts:47`). *Inferred* from the source comment above.

**Reopening a Sakuban run by hand**

- *Claude Code without a sandbox, and Codex:* works by ID, not from the default picker.
- *Claude Code in a sandbox:* the agent runs inside the sandbox (`server/runs/places.ts:561`), so its session should be there too and go when the sandbox is removed (*inferred*).
- *Pi:* Sakuban keeps all Pi sessions in its own folder, so `pi --resume` does not list them (`server/runs/engine.ts:1004`, `server/runs/places.ts:542`). `spec/05-server.md:117` says this is for container runs only, but the code does it for both.
- *Pi in a container:* the session belongs to an empty folder in Sakuban's state, not the worktree (`server/runs/places.ts:541`). Reopened without Sakuban's extension, Pi's tools would act on the author's machine. The specification keeps these sessions apart for that reason (`spec/03-execution.md:85`).
- *opencode:* works by ID. Runs should also appear in the interactive session list, because Sakuban does not pass `--archived` (*inferred*).

## Open questions

Each of these needs a real run, which this research was not allowed to start.

1. Does Claude Code accept `/goal` on standard input, which is how Sakuban sends every prompt? The docs show it only as an argument.
2. Do a Claude Code goal's verdicts appear in `stream-json`, and does `num_turns` restart on a resumed session?
3. What does `codex resume` do when the session's folder is gone?
4. What does interactive opencode show when the session's folder is gone, and does its server act on `/goal` sent through `opencode run`?
5. Where does Claude Code keep its session inside a Docker sandbox, and can it be copied out before the sandbox is removed?
6. How large is the Claude Code double count in practice? One continued run on 2.1.277 or later would show it.

[cc-cli]: https://code.claude.com/docs/en/cli-reference
[cc-env]: https://code.claude.com/docs/en/env-vars
[cc-loop]: https://code.claude.com/docs/en/agent-sdk/agent-loop
[cc-sdk-sessions]: https://code.claude.com/docs/en/agent-sdk/sessions
[cc-goal]: https://code.claude.com/docs/en/goal
[cc-hooks]: https://code.claude.com/docs/en/hooks
[cc-ts]: https://code.claude.com/docs/en/agent-sdk/typescript
[cc-sessions]: https://code.claude.com/docs/en/sessions
[cc-worktrees]: https://code.claude.com/docs/en/worktrees
[cc-cost]: https://code.claude.com/docs/en/agent-sdk/cost-tracking#accumulate-costs-across-multiple-calls
[cc-headless]: https://code.claude.com/docs/en/headless
[cx-features]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/features/src/lib.rs#L2565-L2569
[cx-goalspec]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tools/src/goal_spec.rs#L58
[cx-cli]: https://learn.chatgpt.com/docs/developer-commands?surface=cli
[cx-178]: https://github.com/openai/codex/releases/tag/rust-v0.178.0
[cx-follow]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/exec/src/lib.rs#L1443
[cx-wait]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/exec/src/lib.rs#L1781
[cx-cont]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/ext/goal/templates/goals/continuation.md?plain=1#L46
[cx-events]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/exec/src/exec_events.rs
[cx-perm]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/exec/src/lib.rs#L1925-L1951
[cx-worktree]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/exec/src/lib.rs#L379-L381
[cx-cwd]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/session_resume.rs#L84
[pi-ext]: https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/extensions.md?plain=1#L663-L750
[pi-print]: https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/src/modes/print-mode.ts#L138-L169
[pi-stop]: https://github.com/earendil-works/pi/blob/v1.5.2/packages/ai/src/types.ts#L497
[pi-sessions]: https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/sessions.md
[pi-main]: https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/src/main.ts#L745-L767
[pi-find]: https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/src/core/session-manager.ts#L1890-L1907
[oc-agents]: https://opencode.ai/docs/agents
[oc-llm]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/core/src/session/runner/llm.ts#L277-L300
[oc-max]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/core/src/session/runner/max-steps.ts
[oc-config]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/core/src/config.ts#L328
[oc-goal]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/core/src/plugin/goal.ts
[oc-goal-boot]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/core/src/plugin/goal.ts#L326-L329
[oc-run]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/cli/src/run/noninteractive.ts
[oc-reconcile]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/cli/src/run/noninteractive.ts#L364
[oc-db]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/cli/src/database-path.ts
[oc-cmds]: https://github.com/anomalyco/opencode/blob/v2.4.5/services/site/src/docs/content/cli/commands.mdx
[oc-target]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/cli/src/session-target.ts#L46-L53
[oc-loc]: https://github.com/anomalyco/opencode/blob/v2.4.5/packages/server/src/location.ts#L26
