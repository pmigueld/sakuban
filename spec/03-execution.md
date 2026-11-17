---
title: Execution
---

# Execution <!-- section:id="execution" status="done" -->

A run is one model implementing one slice or chain. Runs happen in the background, each in its own git worktree, and everything about them is recorded.

## Runs <!-- section:id="runs" status="done" -->

A run is created from four choices: a section, a scope, an agent and a model. There is no free-text instruction, see [[00-vision#spec-only-input|The spec is the only input]].

Several runs can be started at once against the same slice, one per chosen model. They are compiled once, share a revision and a starting commit, and are therefore comparable.

A run records:

- the section ref and title, the scope, and every section it covers;
- the agent, its version, the model asked for and the model the agent says it used, the effort, and the exact command line;
- the revision, a hash of each part of the context, and the full context it was given;
- the commit and branch it started from, its own branch and its worktree path;
- its status, how it ended (see [[#endings]]), and timestamps, among them when the agent's process ended, apart from when Sakuban finished recording the run;
- what the workspace's setup and check commands did in its worktree, see [[#scripts]];
- its usage, see [[#usage]];
- its outcome: the model's closing summary, the commits it made, the files it changed with lines added and removed, and separately the specification files it changed;
- the author's verdict on it, see [[#verdict]].

## Agents <!-- section:id="agents" status="done" -->

An agent is a command-line coding harness installed on the machine. Sakuban does not call model APIs itself; it drives the tools the author already uses, with their existing credentials and settings.

| Agent | Invocation | Reports |
| --- | --- | --- |
| Claude Code | `claude -p --output-format stream-json --verbose`, context on standard input | Per-model input, output, cache read and cache write tokens; cost at list price; turns |
| opencode | `opencode run --format json`, context on standard input | Per-step input, output, reasoning, cache read and cache write tokens; cost |
| Custom | Any command from the author's settings | Whatever its output parser understands; plain text otherwise |

The context never travels on a command line. There it would be capped by the operating system, at about 128 KB for one argument on Linux, which a large chain can exceed, and it would be readable in the machine's process list. A custom agent can still ask for it as an argument, and then carries that limit.

Agents that are not installed are shown as unavailable, with the reason. Each agent offers a list of models; any other model name can be typed in and is passed through unchanged.

### Adapters <!-- section:id="adapters" status="done" -->

Each agent is one adapter: how it is found and started, how its output is read, and what it can do. What it can do is declared, not inferred from its name: whether a run can be carried on in the same session, whether Sakuban chooses the session id before the agent starts or the agent reports its own, whether it reports token usage, and whether it keeps its own record of a session to read back once it exits. The engine asks those questions and never which agent it is, so adding an agent is adding an adapter.

### Bring your own subscription <!-- section:id="sign-in" status="done" -->

Sakuban never asks for an API key, never stores one and has no setting for one. A run uses whatever the agent tool is already signed in to on the author's machine: a subscription plan, or a tool such as opencode that keeps provider credentials itself. Signing in, switching accounts and paying are the agent tool's business, done in that tool.

This is a rule, not a gap to fill later. Support for a new model provider arrives as support for an agent tool that can reach it, never as a place to paste a key.

### Permissions <!-- section:id="permissions" status="done" -->

A run has nobody to ask, so an agent is started with one standing permission: it may edit files and run commands inside its worktree, and it may not push. For Claude Code that is its `auto` permission mode, in which each action is reviewed before it runs, with prompts turned off and `git push` denied. For opencode it is `--auto`.

The author can change these flags, but only in their own settings folder, see [[05-server#config|Configuration]]. A workspace cannot: opening someone else's repository must not change what pressing Run executes.

## Worktrees and branches <!-- section:id="worktrees" status="done" -->

Each run gets a new branch named `sakuban/<section-id>-<run-id>` and its own worktree. The agent runs with that worktree as its working directory, so parallel runs cannot touch each other or the author's checkout.

Worktrees are kept outside the workspace, under `~/.sakuban/worktrees/<workspace>/<run-id>`. A full checkout inside the project would be picked up by the project's own type checker, test runner and file watchers.

A run starts from the current commit. If the specification has uncommitted changes, a snapshot commit holding them is made for the run to start from, without touching the author's index or files, so the agent sees the same text the author sees and the run's diff contains only the agent's work. The context is compiled from that same snapshot.

Removing a run's worktree keeps its branch. Deleting a run removes the worktree, the branch and the record.

Runs need a git repository with at least one commit, and are refused while a merge or rebase is in progress. The interface says which of these is the case.

## Run lifecycle <!-- section:id="lifecycle" status="done" -->

A run is `queued`, then `running`, then one of `succeeded`, `failed` or `cancelled`.

1. The specification is snapshotted and the context is compiled from the snapshot. If the result is not the revision the author was shown, nothing is started.
2. The branch and worktree are created at once, for every model chosen, so all of them start from the same place.
3. When a slot is free, the workspace's setup command runs in the worktree, if there is one, and then the agent is started. At most a configured number of runs execute at once; the rest wait as `queued`.
4. The agent's output is written to a file as it arrives, parsed line by line into events (text, tool calls, usage), and appended to the run's log.
5. When the agent exits, the run is finalised: the time it exited is kept, anything it left uncommitted is committed on its branch, the diff against the starting commit is measured, changes to specification files are set apart as proposals, and the closing summary is kept.
6. If the agent succeeded and the workspace has a check command, it runs in the worktree, and its result is kept with the run.

A run is `succeeded` when the agent exited cleanly and, where it reports one, said it finished without error. Every other ending is `failed` or `cancelled`, with the reason recorded. Finalising happens for every ending, so a cancelled or failed run still shows what it had written.

A run's duration is the agent's: from when its process started to when it exited. Committing, measuring and checking afterwards are Sakuban's work and are not counted in it, and a run that ended while the server was stopped is not made longer by the wait.

Cancelling stops the agent and everything it started. A run that exceeds the time limit is stopped the same way. Cancelling a run whose setup or check command is running stops that command the same way.

Between `queued` and its ending a run passes through phases its record does not name: its worktree is being made, it waits for a slot, its agent is being started, the agent runs, it has been asked to stop, it is being finalised. The server keeps these as one state machine per run, and a request means what it means in the phase the run is in. A cancel ends a waiting run without starting it. One that arrives while the agent is being started takes effect as soon as there is a process to stop. Once the agent has exited by itself a cancel changes nothing, so a run that finished is never recorded as cancelled. A run does not end while git is still making its worktree, so deleting it always finds the worktree and the branch to remove. Finalising one run never holds up following the others.

Agents run apart from the server. If the server stops, runs carry on; when it starts again it picks up the ones still going and finalises the ones that ended while it was away. Requests that arrive while it is picking them up wait until it has, so none is answered as if a live run were unknown. A run that was still waiting for a slot is not started later: it is marked as not started, to be run again. An agent is only ever started because the author asked for it while the server was up, never because of something found on disk, see [[05-server#record-trust|which records are read]].

Commits Sakuban makes on a run's branch carry trailers naming the run, the section, the revision and the model, so `git log` alone can answer what produced a line.

## Continuing a run <!-- section:id="continuing" status="done" -->

A finished run can be continued once the specification has changed since its revision. The continuation is a new run in the same worktree, on the same branch, in the same agent session. Its input is not a message from the author: it is the change to the specification, as a difference between the context the run was given and the context it would be given now.

This is how a run that is nearly right gets finished without starting over, and without a prompt box. The correction is written into the specification, where the next model will read it too.

A run cannot be continued while it is in progress, after its worktree is removed, when its agent cannot resume a session, or when nothing in its context has changed. When the run being continued did not finish, the note says so as well, and how it ended.

## Resuming a run <!-- section:id="resuming" status="done" -->

A run that stopped before it finished can be resumed: picked up in the same worktree, on the same branch, in the same agent session, with the same specification. This is for a run cut short by something other than its own work, such as a usage limit, a sign-in that expired, the provider failing, the time limit, a cancel, or the machine stopping.

Like a continuation, a resumed run is a new run, and its input is not a message from the author. It is a fixed note from Sakuban: the previous turn on this run ended before it was finished, how it ended, and to carry on with the same task from where the worktree stands.

A run can be resumed when it ended as `failed` or `cancelled`, its agent was started and can resume a session, its worktree is still there, it has not already been continued or resumed, and nothing in its context has changed. When the context has changed, the run is [[#continuing|continued]] instead, which gives the agent the change as well. A run that ended on a usage limit can be resumed at any time; the interface says when the limit resets, where the agent said.

## Why a run failed <!-- section:id="endings" status="done" -->

A failed run says why, from what its agent reported, never guessed from wording the agent does not use for it:

| Ending | Meaning |
| --- | --- |
| Agent error | The agent ran and reported an error, or exited without finishing. |
| Usage limit | The account behind the agent ran out of usage. When the agent reports when the limit resets, the run keeps that time. |
| Signed out | The agent is not signed in, or its sign-in was refused. Signing in again is done in the agent's own tool. |
| Provider error | The model provider failed: it was overloaded, answered with a server error, or could not be reached. |
| Setup failed | The workspace's setup command failed, so the agent was never started. |
| Time limit, cancelled, interrupted, could not start | As in [[#lifecycle]]. |

Only an agent error says something about the model's work. The others are the account's, the provider's, the machine's or the workspace's, so a tally of how a model's runs turned out leaves them out, and such a run can be [[#resuming|resumed]] as it stands. A run stopped at the time limit while its agent waited on a usage limit ended on the usage limit.

## Setup and check <!-- section:id="scripts" status="done" -->

The author can give a workspace two commands, in their own settings folder and never in the repository, see [[05-server#config|Configuration]]. Each is a program and its arguments, run without a shell in the run's worktree, in the same folder and with the same environment the agent gets, and stopped after its own time limit.

- **Setup** runs once a run has a slot, before its agent starts, so models do not spend tokens installing dependencies. If it fails, the agent is not started and the run ends as setup failed. A continued or resumed run works in a worktree that was already set up, so setup does not run again. What it creates should be ignored by git, as installed dependencies usually are; anything else becomes part of the run's changes.
- **Check** runs after an agent that succeeded, such as the project's tests, so runs can be compared by whether they pass. Its result is kept with the run and does not change how the run ended. Whatever it changes in the worktree, other than ignored files, is undone afterwards, so a later continuation does not commit it.

While either runs, the run holds its slot and can be cancelled. Their output is kept with the run's files, and the last lines are shown with the run. A command has finished only when nothing it started is left: when it ends, by itself or because it was stopped, whatever it left running is stopped too, asked first and killed after a grace period.

A command still running when the server stops is stopped with it, and the server lets go of the workspace only once the command is gone and what a check changed is undone, so the next server never finds a worktree something is still writing in. A server that dies cannot stop its command; the next one stops what it left behind, its leader or whatever the leader started, before recording it as interrupted and undoing what a check changed.

## Proposals <!-- section:id="proposals" status="done" -->

An agent may edit specification files in its worktree. Those edits are reported apart from its code, as proposals, and are never part of the author's specification unless the author accepts them. They are how an agent says the specification is wrong, incomplete or could be split.

A proposal is one section: reworded, added, or removed together with what is beneath it. A chapter the run created or deleted is one proposal as well. Each is shown as a comparison with the author's text as it is now, not as it was when the run started, and says so when the author has edited that text since.

Accepting a proposal writes that one section into the document. Declining takes it off the list and can be undone. A proposal the document already matches is not listed, so the list shrinks as proposals are accepted. Both decisions are kept on the run's record.

Markers and status belong to the author, so a run that only changes them proposes nothing. Changes that are not a section's own text (front matter, a chapter's opening text, sections moved around) are not offered one by one; the comparison of the whole file shows them.

## Usage <!-- section:id="usage" status="done" -->

Every run reports four token counts, taken from the agent's own accounting and never estimated:

- **Input**: uncached tokens sent to the model.
- **Output**: tokens the model produced.
- **Cache read**: input tokens served from the prompt cache.
- **Cache write**: input tokens written to the prompt cache.

Where the agent reports them, reasoning tokens, cost, number of turns and a per-model breakdown are kept as well. Reasoning tokens are shown beside the output count and never added to it, because agents differ on whether output already includes them.

Counts update while a run is in progress and are marked as provisional until the agent reports its final totals. If an agent ends without reporting them, the run says so. When an agent reports nothing, the counts are shown as unknown rather than zero.

Cost is what the agent computes from list prices. On a subscription login it is not what was charged, and it is labelled as an estimate.

## Verdict <!-- section:id="verdict" status="done" -->

The author can mark a run as adopted or rejected. The verdict is the author's record of what was kept; over time the ledger shows which models' work survives.

## The ledger <!-- section:id="ledger" status="done" -->

The ledger is every run in the workspace. It is stored as plain files under `.sakuban/runs/`: for each run a JSON record, the context it was given, the agent's raw output, and the parsed log. The folder is local to the machine and ignored by git.

The ledger answers, for any run: which revision of which section it implemented, with which model, on which branch and worktree, what it cost in tokens, and what it changed.

## History <!-- section:id="history" status="done" -->

The history of the specification is its git history.

- A chapter's history is the list of commits that touched its file.
- A section's history is the subset of those commits in which that section's text changed, found by reading the section at each commit. Each entry can be compared with the one before it.
- Uncommitted changes are shown as such. A checkpoint commits the specification folder, and only that folder, with a message.

## Adopting work <!-- section:id="adopting" status="done" -->

A run's result reaches the author's own checkout in two ways, kept apart because code and specification are different things.

- **Code**: one action applies everything the run changed outside the specification folder to the author's checkout and stages it. Nothing is committed: the author reviews the staged changes with their own tools and commits them. It is all or nothing. If any file does not apply to the checkout as it stands, nothing is changed and the reason is shown; the run's branch can still be merged or cherry-picked with git. Applying marks the run as adopted.
- **Specification**: each of the run's [[#proposals]] is accepted or declined on its own.

This action is the only way Sakuban writes to the author's files outside the specification, and it happens only when the author asks.

## Later <!-- section:id="later" status="draft" -->

Ideas that fit the principles and are not designed yet.

- Comments on lines of a run's diff, sent to the agent when the run is continued.
- A direct diff between two runs of the same file.
- A Codex adapter: its command-line tool signs in with a ChatGPT plan and reports events as JSON, so it can be a third built-in agent with token counts and continuation. Planned for the next version, as an [[#adapters|adapter]].
- Running each agent inside a container, such as Docker, with only its worktree mounted. Agents run unattended and are trusted to stay in their worktree; a container would enforce that instead of relying on the agent's own permission mode.
