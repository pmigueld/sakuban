---
title: Engine
---

# Engine <!-- section:id="server" status="done" -->

The engine is the part of Sakuban that touches the file system, git and agent processes. It runs inside the [[06-desktop|desktop app]], in the same process as the interface, and it is the only part that does any of this: the interface asks it and draws the answers. What can be asked and what comes back are the Rust types in `crates/sakuban-core/src/api.rs`, which both sides use.

## Process <!-- section:id="process" status="done" -->

The app opens an engine for one workspace folder and closes it when it opens another folder or quits. The engine answers requests on the app's worker threads, never on the one that draws, and tells the interface about changes through [[#api-events|events]]. A mistake inside the engine ends the request it happened in, with an error, and not the app.

A workspace that is not a git repository still opens and can be edited; history and runs are unavailable and the interface says why.

### Running agents or only editing <!-- section:id="run-mode" status="done" -->

Agents run from the [[06-desktop|desktop app]] and nowhere else. The commands `sakuban context` and `sakuban propose` start none, and neither does the web editor.

The **web editor** is the same interface in a browser with no engine behind it. It is a folder of static files that any web server can offer, over `https` or from the author's own machine. It edits the document and nothing more: it has no agents, no runs, no history and no queue of changes from programs, and it offers none of them. The document it edits is one of two things:

- A folder on the author's computer, in browsers that let a page open one, such as Chrome and Edge. The author picks the folder and allows the page to read and write it. Chapters are read from its specification folder as they are in the app.
- A document kept by the browser itself, for that site only. Markdown files can be brought into it, never replacing a chapter that is there, and a copy of it can be saved as a markdown file, or as a zip file when it has several chapters.

A write there follows the same rule as in the app: it is accepted only if the chapter is still the text the author saw. The page looks at an open folder every four seconds while it is visible, and when the author comes back to it, so changes made by other programs appear.

Only one program manages a workspace's runs at a time. A second one, such as an app started with another settings folder, opens the same workspace to edit it, but refuses every request that would start, stop or change a run, and says which process has them. It looks every two seconds whether that program is gone, and takes the runs over when it is.

Pointed at a specification folder instead of the project that holds it, Sakuban opens the project. Looking for a specification inside the specification folder would show an empty document while the chapters sit right there, and what the author means is plain. This is done only when the folder has no specification folder of its own, is not the root of a repository, has markdown in it, and is named as the specification folder by a folder above it: by that folder's `sakuban.config.json`, looking no higher than the repository, or by being called `spec` directly inside it. What counts is where the folder really is on disk: a link somewhere in the path to it does not lead into another project, and a name typed in different capitals is the same folder where the disk treats it as the same. Sakuban says which folder it opened.

### Who may call it <!-- section:id="access" status="done" -->

The engine can write files and start processes, so only the app it is part of can call it. The app opens no network port: no web page and no other computer can reach it. What a second start of the app may ask of the one that is running is described in [[06-desktop#desktop-access|Who may reach the app]].

This is a boundary against web pages, not against the machine: any program running as the author can run the same commands directly.

Paths in requests are relative to the specification folder, must end in `.md`, may not name hidden files, and may not leave the folder even through a symlink. Git and agents are always started with argument lists, never through a shell.

### The command line <!-- section:id="command-line" status="done" -->

`sakuban` opens the app. Two commands of the same program work on their own, without a window, against the workspace named by `--root`, or else the current folder:

```text
sakuban [folder]
sakuban context [ref] [--chain] [--root <folder>]
sakuban propose <chapter.md> [file] [--from <label>] [--root <folder>]
```

`sakuban context` runs the same compiler a run uses, see [[02-context#cli|Outside Sakuban]]. `sakuban propose` reads the proposed text from the file, or from standard input when no file is named, and queues it for the author's review, see [[03-execution#incoming|Changes queued from outside]]; it never writes a chapter. `--from` labels who queued the change and defaults to `a program`. The chapter path is checked as a write's is: relative to the specification folder, ending in `.md`, and never leaving the folder even through a symlink.

## Configuration <!-- section:id="config" status="done" -->

Configuration is split by whether it can run a command.

`sakuban.config.json` in the workspace root travels with the repository and holds only settings that cannot execute anything. Every key is optional.

```json
{
  "specDir": "spec",
  "maxParallelRuns": 3
}
```

`config.json` in the author's own Sakuban folder (`~/.sakuban`, or the folder named by `SAKUBAN_HOME`) holds everything about how agents are started. A workspace cannot override it.

```json
{
  "runTimeoutMinutes": 90,
  "worktreeRoot": "/absolute/path/for/worktrees",
  "agents": {
    "claude": { "permissionMode": "auto", "disallowedTools": ["Bash(git push *)"], "extraArgs": [], "isolation": "sandbox" },
    "pi": { "isolation": "container", "extraArgs": [] },
    "codex": { "sandbox": "workspace-write" },
    "opencode": { "autoApprove": true, "extraArgs": [] },
    "my-agent": {
      "label": "My agent",
      "command": ["my-agent", "--model", "{model}"],
      "prompt": "stdin",
      "parser": "text",
      "models": ["small", "large"]
    }
  },
  "workspaces": {
    "~/code/my-project": {
      "setup": { "command": ["bun", "install"], "timeoutMinutes": 15 },
      "check": { "command": ["bun", "run", "test"], "timeoutMinutes": 30 }
    }
  },
  "container": { "image": "node:24-bookworm", "docker": "/usr/local/bin/docker" },
  "sandbox": { "memory": "4g", "cpus": 4, "sbx": "/opt/homebrew/bin/sbx" }
}
```

`agents.codex.sandbox` chooses Codex's own sandbox. It takes `read-only`, `workspace-write` (the default) or `danger-full-access`. An unrecognised value selects `workspace-write`.

`prompt` is how a custom agent receives the context: `stdin`, `arg` (appended as the last argument) or `file` (a path substituted for `{promptFile}`). `parser` is `text`, `claude-stream-json`, `codex-json`, `opencode-json` or `pi-json`.

`isolation` is `off`, `container` or `sandbox`, see [[03-execution#isolation|Isolation]]. Left out, Pi's is `container` and every other agent's is `off`. An agent given a mode its adapter does not support is unavailable, with the reason. `container.image` is the image a container run's tools work in. It needs `sh`, `git` and `setsid` (util-linux or busybox): without `setsid` a command could not be stopped, so Pi's bash refuses to run one. `sandbox.memory` and `sandbox.cpus` size each sandbox, which otherwise takes half the machine's memory. `docker` and `sbx` name those programs when they are not on PATH; they must be absolute paths.

`workspaces` gives a workspace its [[03-execution#scripts|setup and check commands]], keyed by the workspace folder: an absolute path, or one starting with `~/`. It matches the folder as it really is on disk, links followed. A command is a list of a program and its arguments; there is no shell, so a pipeline or `&&` needs one named explicitly, such as `["sh", "-c", "…"]`. A command may also be written as the list alone, which takes the default time limit: 15 minutes for setup, 30 for check. An entry that is not valid is left out and reported on the app's standard error.

## Storage <!-- section:id="storage" status="done" -->

| Path | Contents | In git |
| --- | --- | --- |
| `spec/**/*.md` | The specification | Yes |
| `sakuban.config.json` | Workspace configuration | Yes |
| `.sakuban/runs/<id>.json` | Run record | No |
| `.sakuban/runs/<id>.context.txt` | What the run's agent was given: the compiled context, or for a continued or resumed run a note on what came before | No |
| `.sakuban/runs/<id>.compiled.txt` | For a continued or resumed run, the whole compiled context | No |
| `.sakuban/runs/<id>.stdout.jsonl`, `<id>.stderr.log` | The agent's output, exactly as written | No |
| `.sakuban/runs/<id>.events.jsonl` | The parsed log | No |
| `.sakuban/runs/<id>.setup.log`, `<id>.check.log` | Output of the setup and check commands | No |
| `.sakuban/server.lock` | Which program manages this workspace's runs | No |
| `~/.sakuban/config.json` | The author's agent settings | No |
| `~/.sakuban/desktop.json` | Folders opened recently in the desktop app | No |
| `~/.sakuban/preferences.json` | The author's choices in the interface, and where the window was | No |
| `~/.sakuban/desktop.lock` | Held by the running desktop app | No |
| `~/.sakuban/worktrees/<workspace>/<id>/` | Run worktree | No |
| `~/.sakuban/state/<workspace>/<id>.run` | Marks a run this machine created, and says which worktree, branch, commits and place are its own | No |
| `~/.sakuban/state/<workspace>/<id>.proc.json` | The process behind a run in progress | No |
| `~/.sakuban/state/<workspace>/<id>.exit.json` | How the agent's process ended, and when | No |
| `~/.sakuban/state/<workspace>/<id>.script.json` | The setup or check command running in a run's worktree | No |
| `~/.sakuban/state/<workspace>/<id>.pi/` | The empty folder Pi starts in for a container run | No |
| `~/.sakuban/state/<workspace>/<id>.stage/` | The copy of a sandbox run's branch that its sandbox is made from | No |
| `~/.sakuban/state/<workspace>/drafts/<id>.json` | Text that could not be saved when the desktop app had to stop | No |
| `~/.sakuban/state/<workspace>/incoming/<id>.json` | A change a program queued for the author's review | No |
| `~/.sakuban/state/<workspace>/incoming-decisions.json` | The author's decisions on queued changes | No |
| `~/.sakuban/state/<workspace>/incoming-lost-<id>.md` | A program's text that could not be queued | No |
| `~/.sakuban/state/<workspace>/pi-sessions/` | Pi's sessions for container runs | No |
| `~/.sakuban/pi/container-tools-<hash>.ts` | The extension that sends Pi's tools into a run's container | No |
| Docker volume and container `sakuban-<id>`; sandbox `sakuban-<id>` | An isolated run's copy of its work | No |

`.sakuban/` contains its own ignore file so nothing in it is ever staged. A chapter's new text is written to a hidden file beside it, which then takes its place in one step, so a reader never sees half a chapter. Changes to the specification folder made by the engine take turns: a write is accepted only if the chapter is still what the author saw. A program outside Sakuban can still write between that check and that step; what it wrote is queued for the author rather than lost, and Sakuban's text still wins on disk, see [[03-execution#incoming|Changes queued from outside]].

The queue of changes from programs is kept in the author's folder, never inside the workspace: one file per entry, written under a temporary name and renamed into place, so a program queues whether or not the app is running and a reader never sees half an entry. It holds at most 200 entries and 2 MiB per text, and an unreadable or malformed entry is ignored rather than breaking the queue. The decisions on those entries live beside them and are written atomically.

### Records are not trusted because they are there <!-- section:id="record-trust" status="done" -->

`.sakuban/` is inside the workspace, and a workspace can be somebody else's repository. A run record names a worktree, a branch and commits, and the engine acts on them, so a record that arrived with a repository must never be acted on.

A record is read only if this machine created the run, which Sakuban notes in the author's own folder where a repository cannot write, and only if its worktree and branch are the ones noted there for that run. What the engine removes, resets or commits is what the note says, and only when it is still there as noted: a worktree on another branch, or another folder in its place, is left alone and the author is told. The commit a run ended with comes from the note as well. The note of an older version holds nothing, so there the record's commit is used, and only if it is on the run's own branch. Anything else in `.sakuban/runs/` is ignored, and how many there were is reported on the app's standard error. The process id of a run in progress, and how it ended, are kept in the author's folder for the same reason. Files in `.sakuban/runs/` are never opened through a link.

The note is kept per workspace folder. Moving the workspace, or pointing Sakuban at another settings folder, leaves earlier runs unread, so they are not shown; their branches remain in the repository.

## Requests <!-- section:id="api" status="done" -->

The interface asks for everything through one list of requests, and each is answered once, with a reply or with an error. An error says what kind it is, so the interface can act on it, and carries a sentence for the author where one is needed:

| Error | Meaning |
| --- | --- |
| `Conflict` | The chapter is no longer the text the request was based on. Carries the chapter as it is now. |
| `Outdated` | The specification no longer has the [[02-context#revision|revision]] the author was shown. |
| `Refused` | The request cannot be done as things stand; the reason says why. |
| `Invalid` | The request itself is wrong, such as a path outside the specification folder. |
| `NotFound` | There is no such chapter, section or run. |
| `Unsupported` | This Sakuban does not do that. The [[#run-mode|web editor]] answers this to everything but the requests under [[#api-workspace|Workspace]]. |
| `Failed` | Something went wrong that no rule covers, such as a disk that is full. |

### Workspace <!-- section:id="api-workspace" status="done" -->

| Request | Purpose |
| --- | --- |
| `Workspace` | Name, paths, git state, [[#run-mode|whether this Sakuban runs agents]], whether runs are available, and every chapter with its content and hash. |
| `WriteFile` | Write a chapter: its path, its content and the hash of the text it is based on, or none to create it. Answers `Conflict` when that hash is out of date. |
| `RenameFile` | Rename a chapter, rewrite the links that named it, and update the refs stored in run records. The answer names the chapters whose links could not be rewritten because they had just changed on disk. |
| `DeleteFile` | Delete a chapter, given its path and the hash of the text the author saw. |

### Changes queued from outside <!-- section:id="api-incoming" status="done" -->

| Request | Purpose |
| --- | --- |
| `Incoming` | Every change a program has queued and the decisions recorded for it. |
| `DecideIncoming` | Record that an entry's proposal was accepted or declined, or forget the decision. The part that is not a section's own text is reviewed under the key `beyond`. |

They are document work and are answered the same whether or not this program manages the workspace's runs.

### Events <!-- section:id="api-events" status="done" -->

The engine watches the specification folder, the queue and the state of the repository, and tells the interface:

| Event | When |
| --- | --- |
| `Files` | Chapters changed or were removed on disk, by anyone. Carries the changed files, the git state and whether runs can start. |
| `Git` | The branch, head or set of uncommitted chapters changed, or whether runs can start did: a repository was made, a first commit was made, a merge, rebase, cherry-pick or revert began or ended. Carries the git state and whether runs can start, with the reason when they cannot. |
| `Run` | A run was created or changed. Carries the run. |
| `RunRemoved` | A run was deleted. |
| `RunEvent` | A line was appended to a run's log. |
| `Incoming` | A program queued a change, a decision was recorded, or an entry stopped differing from the chapter. Carries nothing; the interface reads the queue again. |
| `IncomingLost` | A program's change was found while Sakuban saved and could not be queued. Carries the chapter, the reason, and where the text was put instead when it had any. |

It is told of changes by the file system and looks again 80 milliseconds after the last one, or after a second when they keep coming. Where the file system cannot be relied on to tell, as with a network folder, it looks every four seconds.

### Runs <!-- section:id="api-runs" status="done" -->

| Request | Purpose |
| --- | --- |
| `Agents` | Agents, whether each is installed and its isolation can be used, its isolation mode and the modes it supports, and its models. |
| `Runs` | Every run. |
| `StartRuns` | Start runs: the section, the scope, up to 12 targets (each an agent, a model and an effort) and the revision the author was shown. One run per target; `Outdated` when the revision no longer matches. |
| `RunContext` | The compiled context the run was given. |
| `RunEvents` | The run's log so far. |
| `RunDiff` | Unified diff of the run's branch against its starting commit, optionally for one path, and for code, specification or both. Given another run as well, it compares that result to this one; both runs must have ended or it is refused. |
| `CancelRun` | Stop a queued or running run. |
| `ContinueRun` | Continue a finished run with what changed in the specification. |
| `ResumeRun` | Resume a run that stopped before it finished, with the same specification. |
| `BringOutRun` | Bring an ended isolated run's work out of its container or sandbox again, after an earlier attempt failed. The run takes back the ending its agent's work had when the work comes out; refused for any other run. |
| `SetVerdict` | Record the author's verdict. |
| `ApplyRun` | Apply the run's changes outside the specification to the author's checkout, staged. All or nothing; refused with the reason when they do not apply. |
| `RunProposals` | Each specification file the run changed, as it was where the run started and as the run left it. |
| `DecideProposal` | Record that a proposal was accepted or declined, or forget the decision. |
| `RemoveWorktree` | Remove the worktree, and an isolated run's container volume or sandbox; keep the branch. |
| `DeleteRun` | Remove the worktree, the isolated copy, the branch and the record, or only the record while another run shares the rest. |

While another program manages the workspace's runs, every request here that starts or changes a run is refused with the reason.

### History <!-- section:id="api-history" status="done" -->

| Request | Purpose |
| --- | --- |
| `History` | The last 200 commits touching a chapter, or the whole specification when no chapter is named. |
| `SectionHistory` | The versions of one section, newest first, each with its source text, from the last 150 commits of its chapter. The working copy is the first entry when it differs from the last commit. |
| `Checkpoint` | Commit the specification folder, with a message of at most 10,000 characters. |
