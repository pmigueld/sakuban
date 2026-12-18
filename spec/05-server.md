---
title: Local Server
---

# Local Server <!-- section:id="server" status="done" -->

Sakuban runs as a small server on the author's machine. It is the only part that touches the file system, git and agent processes; the interface is a client of it, in a browser or in the window of the [[06-desktop|desktop app]]. The exact request and response shapes are the TypeScript types in `src/core/types.ts`, which both sides import.

## Process <!-- section:id="process" status="done" -->

The server is started in, or pointed at, a workspace directory. It serves the interface and the API on one port. In development, or when no build exists, it embeds the Vite dev server; otherwise it serves the built files.

A workspace that is not a git repository still opens and can be edited; history and runs are unavailable and the interface says why.

### Running agents or only reading <!-- section:id="run-mode" status="done" -->

A server either runs agents or only reads runs. Started as `sakuban`, it serves the document, its history and the record of runs, with their logs, diffs, proposals and contexts, but starts, stops and changes no run: agents run from the [[06-desktop|desktop app]]. Started with `--runs`, or in development (`--dev`, as `bun run dev` does), a browser copy runs agents as well. The desktop app's helper always does.

The interface is told which it is and offers nothing a reading server would refuse. Only one server manages a workspace's runs at a time, so a reading copy beside the desktop app shows what the app is doing.

Pointed at a specification folder instead of the project that holds it, Sakuban opens the project. Looking for a specification inside the specification folder would show an empty document while the chapters sit right there, and what the author means is plain. This is done only when the folder has no specification folder of its own, is not the root of a repository, has markdown in it, and is named as the specification folder by a folder above it: by that folder's `sakuban.config.json`, looking no higher than the repository, or by being called `spec` directly inside it. What counts is where the folder really is on disk: a link somewhere in the path to it does not lead into another project, and a name typed in different capitals is the same folder where the disk treats it as the same. Sakuban says which folder it opened.

### Who may call it <!-- section:id="access" status="done" -->

The server can write files and start processes, so it answers only its own page. It listens on the loopback interface only. It refuses any request whose `Host` is not a loopback name, which stops another site reaching it through a rebound domain name, and any request carrying an `Origin` that is not its own. Requests that change anything must be JSON, which a form on another site cannot send.

This is a boundary against other web pages, not against the machine: any program running as the author can call the API, just as it can run the same commands directly.

The desktop app goes further and opens no port at all: its server listens on a socket file only the author's account can reach, and answers only requests that carry a secret made up for that launch. See [[06-desktop#desktop-access|Who may reach the helper]].

Paths in requests are relative to the specification folder, must end in `.md`, may not name hidden files, and may not leave the folder even through a symlink. Git and agents are always started with argument lists, never through a shell.

### The command line <!-- section:id="command-line" status="done" -->

`sakuban` starts the server. Two commands of the same program also work on their own, against the workspace named by `--root` or found from the current folder:

```text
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

`workspaces` gives a workspace its [[03-execution#scripts|setup and check commands]], keyed by the workspace folder: an absolute path, or one starting with `~/`. It matches the folder as it really is on disk, links followed. A command is a list of a program and its arguments; there is no shell, so a pipeline or `&&` needs one named explicitly, such as `["sh", "-c", "…"]`. A command may also be written as the list alone, which takes the default time limit: 15 minutes for setup, 30 for check. An entry that is not valid is left out and reported once in the server's output.

## Storage <!-- section:id="storage" status="done" -->

| Path | Contents | In git |
| --- | --- | --- |
| `spec/**/*.md` | The specification | Yes |
| `sakuban.config.json` | Workspace configuration | Yes |
| `.sakuban/runs/<id>.json` | Run record | No |
| `.sakuban/runs/<id>.context.txt` | Compiled context given to the run | No |
| `.sakuban/runs/<id>.stdout.jsonl` | The agent's output, exactly as written | No |
| `.sakuban/runs/<id>.events.jsonl` | The parsed log | No |
| `.sakuban/runs/<id>.exit.json` | How the agent's process ended, and when | No |
| `.sakuban/runs/<id>.setup.log`, `<id>.check.log` | Output of the setup and check commands | No |
| `~/.sakuban/config.json` | The author's agent settings | No |
| `~/.sakuban/desktop.json` | Folders opened recently in the desktop app | No |
| `~/.sakuban/worktrees/<workspace>/<id>/` | Run worktree | No |
| `~/.sakuban/state/<workspace>/<id>.run` | Marks a run this machine created | No |
| `~/.sakuban/state/<workspace>/<id>.proc.json` | The process behind a run in progress | No |
| `~/.sakuban/state/<workspace>/<id>.script.json` | The setup or check command running in a run's worktree | No |
| `~/.sakuban/state/<workspace>/<id>.pi/` | The empty folder Pi starts in for a container run | No |
| `~/.sakuban/state/<workspace>/<id>.stage/` | The copy of a sandbox run's branch that its sandbox is made from | No |
| `~/.sakuban/state/<workspace>/incoming/<id>.json` | A change a program queued for the author's review | No |
| `~/.sakuban/state/<workspace>/incoming-decisions.json` | The author's decisions on queued changes | No |
| `~/.sakuban/state/<workspace>/pi-sessions/` | Pi's sessions for container runs | No |
| `~/.sakuban/pi/container-tools-<hash>.ts` | The extension that sends Pi's tools into a run's container | No |
| Docker volume and container `sakuban-<id>`; sandbox `sakuban-<id>` | An isolated run's copy of its work | No |

`.sakuban/` contains its own ignore file so nothing in it is ever staged. Chapters are written through a temporary file, so a reader never sees half a chapter. Changes to the specification folder made through the server take turns: a write is accepted only if the chapter is still what the author saw. A program outside Sakuban can still write between that check and the rename; what it wrote is queued for the author rather than lost, and Sakuban's text still wins on disk, see [[03-execution#incoming|Changes queued from outside]].

The queue of changes from programs is kept in the author's folder, never inside the workspace: one file per entry, written under a temporary name and renamed into place, so a program queues without a server and a reader never sees half an entry. It holds at most 200 entries and 2 MiB per text, and an unreadable or malformed entry is ignored rather than breaking the queue. The decisions on those entries live beside them and are written atomically.

### Records are not trusted because they are there <!-- section:id="record-trust" status="done" -->

`.sakuban/` is inside the workspace, and a workspace can be somebody else's repository. A run record names a worktree, a branch and commits, and the server acts on them, so a record that arrived with a repository must never be acted on.

A record is read only if this machine created the run, which Sakuban notes in the author's own folder where a repository cannot write, and only if its worktree and branch are the ones made for that run. Anything else in `.sakuban/runs/` is ignored and reported once in the server's output. The process id of a run in progress is kept in the author's folder for the same reason.

The note is kept per workspace folder. Moving the workspace, or pointing Sakuban at another settings folder, leaves earlier runs unread, so they are not shown; their branches remain in the repository.

## API <!-- section:id="api" status="done" -->

All routes are under `/api` and exchange JSON. Errors are `{ "error": string }` with a 4xx or 5xx status.

### Workspace <!-- section:id="api-workspace" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /workspace` | Name, paths, git state, whether this server [[#run-mode|runs agents or only reads runs]], whether runs are available, and every chapter with its content and hash. |
| `PUT /files` | Write a chapter. Body: `path`, `content`, `baseHash` (`null` to create). Answers 409 with the current file when `baseHash` is out of date. |
| `POST /files/rename` | Rename a chapter, rewrite the links that named it, and update the refs stored in run records. |
| `DELETE /files` | Delete a chapter. Body: `path`, `baseHash`. |

### Changes queued from outside <!-- section:id="api-incoming" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /incoming` | Every change a program has queued and the decisions recorded for it. |
| `POST /incoming/:id/proposals` | Record that an entry's proposal was accepted or declined, or forget the decision. Body: `key`, `decision`; the part that is not a section's own text is reviewed under the key `beyond`. |

The full paths are `GET /api/incoming` and `POST /api/incoming/:id/proposals`. They are document work and answer the same whether the server runs agents or only reads runs.

### Events <!-- section:id="api-events" status="done" -->

`GET /events` is a server-sent event stream. The server watches the specification folder and the state of the repository, and pushes:

| Event | When |
| --- | --- |
| `files` | Chapters changed or were removed on disk, by anyone. Carries the changed files, the git state and whether runs can start. |
| `git` | The branch, head or set of uncommitted chapters changed, or whether runs can start did: a repository was made, a first commit was made, a merge or rebase began or ended. Carries the git state and whether runs can start, with the reason when they cannot. |
| `run` | A run was created or changed. Carries the run. |
| `run-removed` | A run was deleted. |
| `run-event` | A line was appended to a run's log. |
| `incoming` | A program queued a change, a decision was recorded, or an entry stopped differing from the chapter. Carries nothing; the page reads the queue again. |

### Runs <!-- section:id="api-runs" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /agents` | Agents, whether each is installed and its isolation can be used, its isolation mode and the modes it supports, and its models. |
| `GET /runs` | Every run. |
| `POST /runs` | Start runs. Body: `sectionRef`, `scope`, `targets` (a list of agent, model and effort) and the `expectedRevision` the author was shown. One run per target; 409 when the revision no longer matches. |
| `GET /runs/:id/context` | The compiled context the run was given. |
| `GET /runs/:id/events` | The run's log so far. |
| `GET /runs/:id/diff` | Unified diff of the run's branch against its starting commit, optionally for one `path`, and for code, specification or both. With `against` set to another run’s id, it compares that result to this one. Both runs must have ended or the server returns 409. |
| `POST /runs/:id/cancel` | Stop a queued or running run. |
| `POST /runs/:id/continue` | Continue a finished run with what changed in the specification. |
| `POST /runs/:id/resume` | Resume a run that stopped before it finished, with the same specification. |
| `POST /runs/:id/bring-out` | Bring an ended isolated run's work out of its container or sandbox again, after an earlier attempt failed. The run takes back the ending its agent's work had when the work comes out; 409 for any other run. |
| `POST /runs/:id/verdict` | Record the author's verdict. |
| `POST /runs/:id/apply` | Apply the run's changes outside the specification to the author's checkout, staged. All or nothing; 409 with the reason when they do not apply. |
| `GET /runs/:id/proposals` | Each specification file the run changed, as it was where the run started and as the run left it. |
| `POST /runs/:id/proposals` | Record that a proposal was accepted or declined, or forget the decision. Body: `key`, `decision`. |
| `POST /runs/:id/remove-worktree` | Remove the worktree, and an isolated run's container volume or sandbox; keep the branch. |
| `DELETE /runs/:id` | Remove the worktree, the isolated copy, the branch and the record. |

A server that only reads runs answers the routes that change a run with 409 and the reason.

### History <!-- section:id="api-history" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /history?path=` | Commits touching a chapter, or the whole specification when `path` is omitted. |
| `GET /history/section?ref=` | The versions of one section, newest first, each with its source text. The working copy is the first entry when it differs from the last commit. |
| `POST /checkpoint` | Commit the specification folder. Body: `message`. |
