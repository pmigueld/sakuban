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
| Pi | `pi --mode json` with only its read, write, edit and shell tools, and none of its own extensions, skills, prompt templates, instruction files or MCP servers; context on standard input | Per-message input, output, reasoning, cache read and cache write tokens; cost; turns |
| opencode | `opencode run --format json`, context on standard input | Per-step input, output, reasoning, cache read and cache write tokens; cost |
| Custom | Any command from the author's settings | Whatever its output parser understands; plain text otherwise |

The context never travels on a command line. There it would be capped by the operating system, at about 128 KB for one argument on Linux, which a large chain can exceed, and it would be readable in the machine's process list. A custom agent can still ask for it as an argument, and then carries that limit.

Agents that are not installed are shown as unavailable, with the reason. Each agent offers a list of models; any other model name can be typed in and is passed through unchanged.

### Adapters <!-- section:id="adapters" status="done" -->

Each agent is one adapter: how it is found and started, how its output is read, and what it can do. What it can do is declared, not inferred from its name: whether a run can be carried on in the same session, whether Sakuban chooses the session id before the agent starts or the agent reports its own, whether it reports token usage, whether it keeps its own record of a session to read back once it exits, and which [[#isolation|isolation]] modes it supports. The engine asks those questions and never which agent it is, so adding an agent is adding an adapter.

### Bring your own subscription <!-- section:id="sign-in" status="done" -->

Sakuban never asks for an API key, never stores one and has no setting for one. A run uses whatever the agent tool is already signed in to on the author's machine: a subscription plan, or a tool such as opencode that keeps provider credentials itself. Signing in, switching accounts and paying are the agent tool's business, done in that tool.

This is a rule, not a gap to fill later. Support for a new model provider arrives as support for an agent tool that can reach it, never as a place to paste a key.

A subscription is not always billed the same way through every tool. Pi warns that a Claude subscription used through it draws on paid extra usage rather than the plan, while Claude Code itself uses the plan; the interface repeats such a warning where the agent gives one.

### Permissions <!-- section:id="permissions" status="done" -->

A run has nobody to ask, so an agent is started with one standing permission: it may edit files and run commands inside its worktree, and it may not push. For Claude Code that is its `auto` permission mode, in which each action is reviewed before it runs, with prompts turned off and `git push` denied. For opencode it is `--auto`.

Pi has no permission system: it never asks before an action and has no sandbox of its own. It is started with its four tools only, read, write, edit and a shell, and by default those tools run in a container, see [[#isolation]].

With isolation `off`, Sakuban cannot stop Pi from pushing or reaching the network: Pi's shell is an ordinary shell with the author's network and git credentials. An author who needs that enforced uses `container`.

The author can change these flags, but only in their own settings folder, see [[05-server#config|Configuration]]. A workspace cannot: opening someone else's repository must not change what pressing Run executes.

### Isolation <!-- section:id="isolation" status="done" -->

A permission mode is the agent reviewing itself. Isolation puts a boundary around the run instead, so that what the agent does cannot reach the author's machine. Each agent has one isolation mode, set in the author's own settings and never by a workspace, see [[05-server#config|Configuration]].

| Mode | Where the work happens | The sign-in | Network | Agents |
| --- | --- | --- | --- | --- |
| Off | The agent and its commands run on the author's machine, in the run's worktree | With the agent, on the machine | Open | Every agent |
| Container | The agent runs on the author's machine; its file and shell tools run in a Docker container holding a copy of the run's work and nothing of the machine | With the agent, outside the container | None | Pi |
| Sandbox | The agent and its commands run in a Docker Sandbox, a virtual machine per run holding a copy of the run's work | In the author's keychain; the sandbox adds it to the agent's requests | Blocked, except what the agent needs and the author allows | Claude Code |

Pi's mode is Container unless the author chooses otherwise; every other agent's is Off. When an agent's mode cannot be used, because Docker is not running or the sandbox tool is missing or signed out, the agent is shown as unavailable with the reason, and its runs are refused rather than started without their boundary. Off is always the author's choice, never a fallback.

Both isolated modes keep one rule: nothing the agent wrote is ever run on the author's machine. The agent works in a copy. When it ends, its work is committed inside, brought out as git objects, checked, and put on the run's branch. Git itself is never run on the author's machine in a folder the agent could write to, since a folder's own git settings can name programs to run.

- **Container.** Each run has a Docker volume holding a clone of its branch, and a container with no network, no folder of the author's mounted, no added privileges, running as an ordinary user. Pi stays on the author's machine with its sign-in and is given an extension that sends its four tools into the container. What Pi itself does stays outside the boundary: it reads its own settings, and writes its session and the files it keeps long command output in on the author's machine. Pi's sessions for container runs are kept in the author's Sakuban folder, so a chat harness that picks up Pi sessions does not resume one with its tools on the machine. The container's image is `node:24-bookworm` unless the author names another. Docker pulls it once, on the machine; the container itself has no network. The boundary covers what the tools read and write and what commands run: a file's contents and the commands run in the container, and nothing of the machine. It does not hide whether a path exists on the machine: for some file paths Pi still checks the machine, and it can then use a variant of the name. A timeout or an abort stops the command and the processes still in its process group. A process that starts its own session keeps running until the container is removed when the run ends.
- **Sandbox.** Each run has a [Docker Sandbox](https://docs.docker.com/ai/sandboxes/) made from a copy of its branch alone, so nothing else of the author's repository is inside, and no file git does not track, such as `.env`. No SSH agent and no GitHub sign-in reach it, the repository's own remotes are blocked for it, and the agent's own MCP servers are turned off. Signing the agent in is done once, in the sandbox tool; the sign-in stays on the machine and a sandbox run uses the same subscription as the agent itself. What else a sandbox may reach is the author's policy in the sandbox tool, which Sakuban reports and never changes. The sandbox is kept, stopped, after the agent ends, so the run can be continued.

Neither mode runs the workspace's setup or check commands for now, since they would run the agent's code on the author's machine, and a run's changes are shown when its agent ends rather than as it works.

## Worktrees and branches <!-- section:id="worktrees" status="done" -->

Each run gets a new branch named `sakuban/<section-id>-<run-id>` and its own worktree. The agent runs with that worktree as its working directory, so parallel runs cannot touch each other or the author's checkout.

Worktrees are kept outside the workspace, under `~/.sakuban/worktrees/<workspace>/<run-id>`. A full checkout inside the project would be picked up by the project's own type checker, test runner and file watchers.

A run starts from the current commit. If the specification has uncommitted changes, a snapshot commit holding them is made for the run to start from, without touching the author's index or files, so the agent sees the same text the author sees and the run's diff contains only the agent's work. The context is compiled from that same snapshot.

An [[#isolation|isolated]] run has a worktree too, and its result arrives there: the agent works in a copy inside the container or sandbox, and the worktree is brought up to date with the run's branch once the agent ends.

Removing a run's worktree keeps its branch, and removes an isolated run's copy as well. Deleting a run removes the worktree, the copy, the branch and the record.

Runs need a git repository with at least one commit, and are refused while a merge or rebase is in progress. The interface says which of these is the case.

## Run lifecycle <!-- section:id="lifecycle" status="done" -->

A run is `queued`, then `running`, then one of `succeeded`, `failed` or `cancelled`.

1. The specification is snapshotted and the context is compiled from the snapshot. If the result is not the revision the author was shown, nothing is started.
2. The branch and worktree are created at once, for every model chosen, so all of them start from the same place. An [[#isolation|isolated]] run's container volume or sandbox is made then too, from the same branch.
3. When a slot is free, the workspace's setup command runs in the worktree, if there is one and the run is not isolated, and then the agent is started. At most a configured number of runs execute at once; the rest wait as `queued`.
4. The agent's output is written to a file as it arrives, parsed line by line into events (text, tool calls, usage), and appended to the run's log.
5. When the agent exits, the run is finalised: the time it exited is kept, anything it left uncommitted is committed on its branch (inside the container or sandbox for an isolated run, whose branch is then brought out), the diff against the starting commit is measured, changes to specification files are set apart as proposals, and the closing summary is kept.
6. If the agent succeeded, the run is not isolated, and the workspace has a check command, it runs in the worktree, and its result is kept with the run.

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
| Work not brought out | The agent ended, but its work could not be brought out of its container or sandbox. The work stays there, and the author can bring it out again from the run; a continuation or a resume also brings it out when that run ends. When the work comes out, the run takes back the ending its agent's work had. |
| Time limit, cancelled, interrupted, could not start | As in [[#lifecycle]]. |

Only an agent error says something about the model's work. The others are the account's, the provider's, the machine's or the workspace's, so a tally of how a model's runs turned out leaves them out, and such a run can be [[#resuming|resumed]] as it stands. A run stopped at the time limit while its agent waited on a usage limit ended on the usage limit.

## Setup and check <!-- section:id="scripts" status="done" -->

The author can give a workspace two commands, in their own settings folder and never in the repository, see [[05-server#config|Configuration]]. Each is a program and its arguments, run without a shell in the run's worktree, in the same folder and with the same environment the agent gets, and stopped after its own time limit.

- **Setup** runs once a run has a slot, before its agent starts, so models do not spend tokens installing dependencies. If it fails, the agent is not started and the run ends as setup failed. A continued or resumed run works in a worktree that was already set up, so setup does not run again. What it creates should be ignored by git, as installed dependencies usually are; anything else becomes part of the run's changes.
- **Check** runs after an agent that succeeded, such as the project's tests, so runs can be compared by whether they pass. Its result is kept with the run and does not change how the run ended. Whatever it changes in the worktree, other than ignored files, is undone afterwards, so a later continuation does not commit it.

While either runs, the run holds its slot and can be cancelled. Their output is kept with the run's files, and the last lines are shown with the run. A command has finished only when nothing it started is left: when it ends, by itself or because it was stopped, whatever it left running is stopped too, asked first and killed after a grace period.

A command still running when the server stops is stopped with it, and the server lets go of the workspace only once the command is gone and what a check changed is undone, so the next server never finds a worktree something is still writing in. A server that dies cannot stop its command; the next one stops what it left behind, its leader or whatever the leader started, before recording it as interrupted and undoing what a check changed.

An [[#isolation|isolated]] run skips both commands and says so in its log: run on the author's machine, they would run the agent's code outside its boundary.

## Proposals <!-- section:id="proposals" status="done" -->

An agent may edit specification files in its worktree. Those edits are reported apart from its code, as proposals, and are never part of the author's specification unless the author accepts them. They are how an agent says the specification is wrong, incomplete or could be split.

A proposal is one section: reworded, added, or removed together with what is beneath it. A chapter the run created or deleted is one proposal as well. Each is shown as a comparison with the author's text as it is now, not as it was when the run started, and says so when the author has edited that text since.

Accepting a proposal writes that one section into the document. Declining takes it off the list and can be undone. A proposal the document already matches is not listed, so the list shrinks as proposals are accepted. Both decisions are kept on the run's record.

Markers and status belong to the author, so a run that only changes them proposes nothing. Changes that are not a section's own text (front matter, a chapter's opening text, sections moved around) are not offered one by one; the comparison of the whole file shows them.

### From any branch <!-- section:id="branch-proposals" status="done" -->

Specification edits do not only come from runs. An agent in a [[00-vision#alongside-chat|chat harness]] works on a branch of its own, and so does a person. Any local branch that changed the specification can be reviewed the way a run is: its changes to specification files, from where it left the author's current commit (their merge base) to its tip, are listed as proposals, compared with the author's text as it is now, and accepted or declined one by one.

Nothing is checked out and nothing on the branch changes. The decisions are kept in the author's own Sakuban folder, by branch, since a branch name can come from anyone's repository and a decision is the author's alone. A run's own branch is reviewed through its run.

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
- A Codex adapter. Codex models are reached through Pi, which signs in with a ChatGPT plan; the Codex tool itself could still be an [[#adapters|adapter]] of its own.
- The workspace's setup and check commands inside an isolated run's container or sandbox.
- Pi in a sandbox. The sandbox can keep a Claude sign-in out of it today; Pi's ChatGPT sign-in reads the token itself, which the sandbox never hands over.
- The whole agent in a container, for agents that cannot send their tools elsewhere, with the sign-in inside it and the author told so.
- Threads from a chat harness shown beside a section's runs.
