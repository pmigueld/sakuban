---
title: Local Server
---

# Local Server <!-- section:id="server" status="done" -->

Sakuban runs as a small server on the author's machine. It is the only part that touches the file system, git and agent processes; the interface is a client of it, in a browser or in the window of the [[06-desktop|desktop app]]. The exact request and response shapes are the TypeScript types in `src/core/types.ts`, which both sides import.

## Process <!-- section:id="process" status="done" -->

The server is started in, or pointed at, a workspace directory. It serves the interface and the API on one port. In development, or when no build exists, it embeds the Vite dev server; otherwise it serves the built files.

A workspace that is not a git repository still opens and can be edited; history and runs are unavailable and the interface says why.

Pointed at a specification folder instead of the project that holds it, Sakuban opens the project. Looking for a specification inside the specification folder would show an empty document while the chapters sit right there, and what the author means is plain. This is done only when the folder has no specification folder of its own, is not the root of a repository, has markdown in it, and is named as the specification folder by a folder above it: by that folder's `sakuban.config.json`, looking no higher than the repository, or by being called `spec` directly inside it. What counts is where the folder really is on disk: a link somewhere in the path to it does not lead into another project, and a name typed in different capitals is the same folder where the disk treats it as the same. Sakuban says which folder it opened.

### Who may call it <!-- section:id="access" status="done" -->

The server can write files and start processes, so it answers only its own page. It listens on the loopback interface only. It refuses any request whose `Host` is not a loopback name, which stops another site reaching it through a rebound domain name, and any request carrying an `Origin` that is not its own. Requests that change anything must be JSON, which a form on another site cannot send.

This is a boundary against other web pages, not against the machine: any program running as the author can call the API, just as it can run the same commands directly.

The desktop app goes further and opens no port at all: its server listens on a socket file only the author's account can reach, and answers only requests that carry a secret made up for that launch. See [[06-desktop#desktop-access|Who may reach the helper]].

Paths in requests are relative to the specification folder, must end in `.md`, may not name hidden files, and may not leave the folder even through a symlink. Git and agents are always started with argument lists, never through a shell.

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
    "claude": { "permissionMode": "auto", "disallowedTools": ["Bash(git push *)"], "extraArgs": [] },
    "opencode": { "autoApprove": true, "extraArgs": [] },
    "my-agent": {
      "label": "My agent",
      "command": ["my-agent", "--model", "{model}"],
      "prompt": "stdin",
      "parser": "text",
      "models": ["small", "large"]
    }
  }
}
```

`prompt` is how a custom agent receives the context: `stdin`, `arg` (appended as the last argument) or `file` (a path substituted for `{promptFile}`). `parser` is `text`, `claude-stream-json` or `opencode-json`.

## Storage <!-- section:id="storage" status="done" -->

| Path | Contents | In git |
| --- | --- | --- |
| `spec/**/*.md` | The specification | Yes |
| `sakuban.config.json` | Workspace configuration | Yes |
| `.sakuban/runs/<id>.json` | Run record | No |
| `.sakuban/runs/<id>.context.txt` | Compiled context given to the run | No |
| `.sakuban/runs/<id>.stdout.jsonl` | The agent's output, exactly as written | No |
| `.sakuban/runs/<id>.events.jsonl` | The parsed log | No |
| `~/.sakuban/config.json` | The author's agent settings | No |
| `~/.sakuban/desktop.json` | Folders opened recently in the desktop app | No |
| `~/.sakuban/themes/<id>.json` | A published theme | No |
| `~/.sakuban/appearance.json` | The theme chosen from outside the interface | No |
| `~/.sakuban/worktrees/<workspace>/<id>/` | Run worktree | No |
| `~/.sakuban/state/<workspace>/<id>.run` | Marks a run this machine created | No |
| `~/.sakuban/state/<workspace>/<id>.proc.json` | The process behind a run in progress | No |

`.sakuban/` contains its own ignore file so nothing in it is ever staged. Chapters are written through a temporary file, so a reader never sees half a chapter. Changes to the specification folder made through the server take turns: a write is accepted only if the chapter is still what the author saw, and no other change can come between that check and the write.

### Records are not trusted because they are there <!-- section:id="record-trust" status="done" -->

`.sakuban/` is inside the workspace, and a workspace can be somebody else's repository. A run record names a worktree, a branch and commits, and the server acts on them, so a record that arrived with a repository must never be acted on.

A record is read only if this machine created the run, which Sakuban notes in the author's own folder where a repository cannot write, and only if its worktree and branch are the ones made for that run. Anything else in `.sakuban/runs/` is ignored and reported once in the server's output. The process id of a run in progress is kept in the author's folder for the same reason.

The note is kept per workspace folder. Moving the workspace, or pointing Sakuban at another settings folder, leaves earlier runs out of the ledger; their branches remain in the repository.

## Themes <!-- section:id="themes" status="done" -->

A published theme is a JSON file in `themes/` in the author's Sakuban folder. Its filename is its id: `nightfall.json` is the theme `nightfall`. An id is lower-case letters, digits and hyphens, and is never the name of a built-in theme.

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "colors": {
    "desk": "#16161e", "page": "#1a1b26", "panel": "#16161e", "raised": "#24283b", "code-bg": "#1f2335",
    "ink": "#c0caf5", "ink-2": "#a9b1d6", "ink-3": "#7982a9",
    "rule": "#292e42", "rule-strong": "#3b4261",
    "chrome": "#16161e", "chrome-ink": "#c0caf5", "chrome-ink-2": "#a9b1d6", "chrome-ink-3": "#7982a9", "chrome-rule": "#101014",
    "accent": "#7aa2f7", "accent-ink": "#7dcfff"
  }
}
```

`colors` gives a colour to every role the [[04-interface#appearance|interface]] paints with, and every role is required. The folder belongs to the author and not to a workspace: a repository somebody else wrote must not be able to restyle the application.

### What a theme cannot do <!-- section:id="theme-limits" status="done" -->

The page that wears a theme can start agents and adopt their code, and a theme file can be written by any program running as the author, an agent that has been misled among them. So a theme is held to what cannot be turned against the reader, whoever wrote it.

- It carries colours and nothing else. There is no CSS, font, shadow or image in a theme. A file with any field besides `name`, `appearance` and `colors`, or with a colour for anything that is not a role, is refused whole rather than read in part.
- A colour is `#rgb` or `#rrggbb`. No other form is accepted, so a value cannot carry a second declaration, a variable or an address to fetch. It is set as one custom property, never written into a stylesheet.
- Text keeps a minimum contrast wherever the interface can draw it. On the surfaces a theme names, that is 4.5:1 for body text, header text and links, 3:1 for secondary text and for the accent where it marks something, and 2.5:1 for the faintest labels. The interface also blends surfaces of its own from a theme's colours: the wash under a removed word in a diff, a hovered row, the cards of the Columns view. Those are worked out exactly as the stylesheet works them out, and on each of them body text is held to 3:1 and everything else to 2:1. Every text colour is measured on every surface, not only where it happens to be drawn today, and so is each accent the reader can choose in place of the theme's own. A theme below any minimum is refused, so no choice of colours makes text vanish into what is behind it. Text the reader has selected is held to 1.4:1 while it is selected, over whatever wash it already had under it. A test holds this picture of the stylesheet to the stylesheet: a blend added there fails until it is measured here.
- The colours that mean succeeded, warning, failed and information are not part of a theme. A published theme has those of the built-in paper or dark theme and is held to the same minimums for them, so a failure cannot be made to look like a success or to disappear.
- `appearance` has to be the true one: `light` when the page is lighter than its text.
- A name is at most 48 characters, with no control or invisible characters, and is only ever shown as text.

The folder is read as untrusted input. `themes` has to be a real folder inside the author's Sakuban folder, not a link to another one. At most 32 files in it are read, each a regular file of at most 16 KB, never through a link and never waiting on a pipe, and listing stops after 1,024 entries. Reading goes by the folder's name and looks again afterwards; whatever was read is checked before it is used, so being led to another folder gains nothing.

Publishing and choosing do not go by the folder's name at all, because a name can be made to lead elsewhere at the very instant it is used. The command steps into the Sakuban folder and from there into `themes`, makes sure the folder it is then standing in is the real folder of that name and not where a link led, and writes by bare filename from inside it. Renaming the folder or putting a link in its place afterwards changes nothing about where those files go. Two things are outside this. A program that moves another real folder into the place of `themes` has made that folder the themes folder, and can already write wherever the author can. And on Windows a bare filename is turned back into a full path before the system sees it, so there the protection is only the look before and the look after.

The server runs the checks before it serves a file, and the page runs them again on what the server sent and on what it remembered from last time. A file that fails is not served. Why it failed is told by `sakuban theme show`, never to the page, since a file in the folder need not be a theme at all.

These limits are about what a theme can do, not about who may write one. A run's agent runs as the author and could write the folder; `sakuban theme` refuses to change anything from inside a run, which stops an agent doing so by mistake and not one that means to. Keeping a run out of the author's folder is what the container in [[03-execution#later|Later]] is for.

### The theme command <!-- section:id="theme-command" status="done" -->

```
sakuban theme guide                          the format, the roles and the limits, with two complete themes to start from
sakuban theme show                           the theme chosen here, the themes published, and the files refused and why
sakuban theme check <file.json>              whether a file would be accepted, with the contrast of every pairing
sakuban theme set <id | file.json> [--id x]  choose a theme; a file is checked, published under its filename, then chosen
sakuban theme clear                          forget the choice; windows keep what they show
```

The command works on the author's folder directly and does not need Sakuban to be running. `set` writes the choice to `appearance.json` with a mark that is new every time, which is how a page tells a choice it has not acted on from one it has. A published file is written from the checked theme, not from the text that was handed in, beside its destination and then renamed into place.

Whoever writes a theme from outside cannot see it, an agent least of all, so `check` and `set` report the contrast figures, and `guide` says everything else there is to know.

The command does what it was asked or nothing. An option it does not know, a value that is missing or an argument too many is an error before anything is written, so a request that was meant as a trial run cannot change the theme. Nothing it prints carries a control sequence to a terminal: the names of files and its own arguments are not its to trust.

## API <!-- section:id="api" status="done" -->

All routes are under `/api` and exchange JSON. Errors are `{ "error": string }` with a 4xx or 5xx status.

### Workspace <!-- section:id="api-workspace" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /workspace` | Name, paths, git state, whether runs are available, and every chapter with its content and hash. |
| `PUT /files` | Write a chapter. Body: `path`, `content`, `baseHash` (`null` to create). Answers 409 with the current file when `baseHash` is out of date. |
| `POST /files/rename` | Rename a chapter, rewrite the links that named it, and update the refs stored in run records. |
| `DELETE /files` | Delete a chapter. Body: `path`, `baseHash`. |

### Themes <!-- section:id="api-themes" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /themes` | The published themes that pass every check, and the theme chosen from outside. Read from the folder on each request. |

There is no route that publishes, chooses or removes a theme. The page cannot change its own theme files, and neither can anything else that reaches the API.

### Events <!-- section:id="api-events" status="done" -->

`GET /events` is a server-sent event stream. The server watches the specification folder and pushes:

| Event | When |
| --- | --- |
| `files` | Chapters changed or were removed on disk, by anyone. Carries the changed files and the git state. |
| `git` | The branch, head or set of uncommitted chapters changed. |
| `run` | A run was created or changed. Carries the run. |
| `run-removed` | A run was deleted. |
| `run-event` | A line was appended to a run's log. |

### Runs <!-- section:id="api-runs" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /agents` | Agents, whether each is installed, and their models. |
| `GET /runs` | Every run. |
| `POST /runs` | Start runs. Body: `sectionRef`, `scope`, `targets` (a list of agent, model and effort) and the `expectedRevision` the author was shown. One run per target; 409 when the revision no longer matches. |
| `GET /runs/:id/context` | The compiled context the run was given. |
| `GET /runs/:id/events` | The run's log so far. |
| `GET /runs/:id/diff` | Unified diff of the run's branch against its starting commit, optionally for one `path`, and for code, specification or both. |
| `POST /runs/:id/cancel` | Stop a queued or running run. |
| `POST /runs/:id/continue` | Continue a finished run with what changed in the specification. |
| `POST /runs/:id/verdict` | Record the author's verdict. |
| `POST /runs/:id/apply` | Apply the run's changes outside the specification to the author's checkout, staged. All or nothing; 409 with the reason when they do not apply. |
| `GET /runs/:id/proposals` | Each specification file the run changed, as it was where the run started and as the run left it. |
| `POST /runs/:id/proposals` | Record that a proposal was accepted or declined, or forget the decision. Body: `key`, `decision`. |
| `POST /runs/:id/remove-worktree` | Remove the worktree, keep the branch. |
| `DELETE /runs/:id` | Remove the worktree, the branch and the record. |

### History <!-- section:id="api-history" status="done" -->

| Route | Purpose |
| --- | --- |
| `GET /history?path=` | Commits touching a chapter, or the whole specification when `path` is omitted. |
| `GET /history/section?ref=` | The versions of one section, newest first, each with its source text. The working copy is the first entry when it differs from the last commit. |
| `POST /checkpoint` | Commit the specification folder. Body: `message`. |
| `GET /git/worktrees` | Worktrees on disk and their branches. |
