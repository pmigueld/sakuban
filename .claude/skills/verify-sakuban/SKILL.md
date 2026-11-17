---
name: verify-sakuban
description: Drive the real Sakuban web interface (Express + Vite dev server, React page) in a headless Chrome against a disposable workspace, and capture proof that a change works the way a user sees it. Use after changing anything under src/, server/ or spec/04-interface.md, or whenever asked to prove, demo or screenshot Sakuban behavior. Does not cover the Tauri desktop shell.
---

# Verify Sakuban

Sakuban's user surface is the page served by `server/index.ts`: a document of spec chapters shown as columns, a flowing document or a ledger, with contents on the left and a margin of runs, context, history and links on the right. This skill starts a private copy of it on a throwaway workspace, drives it from a headless Chrome with Playwright, and keeps screenshots, ARIA snapshots and logs as proof.

Paths below are relative to this skill folder, `.claude/skills/verify-sakuban/`. Every helper is executable.

Not covered: the desktop app (`src-tauri/`, `bun run desktop:dev`), which needs a window and a Rust build. Say so instead of claiming a desktop change was verified here.

## Launch

```sh
scripts/up.sh                    # fixture workspace: chapters Garden (Beds, Watering, Harvest) and Tools (Lending)
scripts/up.sh --from-repo-spec   # same, but seeded from this checkout's spec/
```

What it does: copies the seed into `$TMPDIR/sakuban-verify/runs/<run>/workspace/spec`, makes it a git repository with one commit (runs need one), writes a private `SAKUBAN_HOME` whose `config.json` defines a **Fake agent** (`fixtures/fake-agent.sh`). Its model `fake-small` writes `FAKE_AGENT.md` and succeeds; `fake-fail` exits 1. The same `config.json` gives the workspace a setup command (`fixtures/setup.sh`) and a check command (`fixtures/check.sh`). It then starts `tsx server/index.ts --dev` from this checkout on a free port and a headless Chrome on a free DevTools port. It installs the app's and the driver's dependencies with `bun install` the first time.

It is ready when it prints `VERIFY_RUN=<run>`. It only prints that once `/api/workspace` returns the chapters, the page HTML is served and Chrome answers on DevTools. Shell variables don't carry between tool calls, so put `VERIFY_RUN=<run>` in front of every later command. The printed `state.env` also gives `URL`, `WORKSPACE`, `SAKUBAN_HOME` and `EVIDENCE`. Read them back with `. "${TMPDIR%/}/sakuban-verify/runs/$VERIFY_RUN/state.env"`.

Runs are isolated: each has its own port, workspace, `SAKUBAN_HOME` (so run worktrees land in `<run>/home/worktrees`, never `~/.sakuban`) and Chrome profile. Several can run side by side. Never drive a Sakuban you did not start, such as the author's `bun run dev` on port 3000.

## Doctor

```sh
VERIFY_RUN=<run> scripts/doctor.sh
```

This check is read-only. It confirms that:
- the server and Chrome are alive;
- the port belongs to our server;
- the server is serving this run's workspace and this checkout;
- the fake agent is configured, and the server accepted `config.json` with no warnings in its log;
- DevTools answers.

It also prints the app commit and whether there are uncommitted changes. Run it first, and again whenever anything looks off. Any `FAIL` means don't drive: run `down.sh`, then `up.sh` again.

## Drive

```sh
VERIFY_RUN=<run> node scripts/browser.mjs <command> [options]
```

| Command | Use |
| --- | --- |
| `open [path]` | Load the page. Paths are hash routes, e.g. `open '/#/s/01-garden#beds'` selects Beds. The page reads the hash only when it loads, and going to an address that differs only in its hash does not reload it, so follow such an `open` with `reload`. |
| `reload` | Reload the page, as Cmd+R would. |
| `click --role R --name N` | Also `--text T`, `--css S`, `--dbl` for a double click, `--nth i`. |
| `fill --role textbox --name N --value V` | Replaces the field's text. Use `$'...\n...'` for newlines. |
| `type --value V` / `press --key K` | Keys go to whatever has focus: `Enter`, `Escape`, `Meta+Enter`, `Meta+k`, `Meta+z`, `ArrowDown`. |
| `wait --text T` (or `--role/--name`, `--css`) | Add `--gone` to wait for it to disappear and `--timeout ms` to wait longer (default 5000). |
| `snapshot [--css S] [--out f]` | ARIA tree of the page or of S. This is the fastest way to find a handle. |
| `screenshot --out f` / `text [--css S]` / `url` | Proof and quick reads. |

Names match exactly. Add `--loose` for a substring match, which you need for buttons whose names carry live figures such as the run row. A failed action exits 1 with Playwright's reason. Chrome and the page stay open between calls, so state carries from one command to the next.

Stable handles in this app, all seen in a real snapshot:

- Header: `radiogroup "View"` with radios `Columns`, `Document` and `Ledger`. Buttons `Find ⌘K`, `Reading mode`, `Appearance`, `Toggle the contents column` and `Toggle the margin column`. The branch button is named for the branch (`main`).
- Contents: `navigation "Contents"`, `button "New chapter"` and then `textbox "New chapter title"`, `tree "Chapters and sections"` with treeitems named `<title> <status>`, e.g. `Garden ready`. Each chapter row has a `button "Actions for <title>"`, invisible until its row is hovered (click the treeitem first). Its menu's items work from the keyboard but not the mouse, a product bug; see `features/chapters.md`.
- Columns: each card is an `article` (with `data-ref="<chapter>#<id>"`) holding a `heading` of its title. The selected card has `Run this section`, `Edit this section`, `More actions`, `Add a section above`, `Add a section below` and `Add a subsection`. The trail is `navigation "Path to the selected section"`.
- Document: each section is an unnamed `<section>`, and the `article` is the chapter. Every section carries its own `Edit this section`, `Run this section` and `More actions`, so select it and use keys rather than an exact-name click.
- Both: a selected section puts `#/s/<chapter>#<id>` in the URL. The section editor is `textbox "Section source"`, which holds the heading and body without the `<!-- section: -->` marker; Sakuban keeps the marker for you. While it is open, the section shows only `Save` and `Discard`.
- Margin (Columns and Document only, never the Ledger): `complementary "Margin"`, `tablist "About this section"` with tabs `Runs`, `Context`, `History` and `Links`. Model chips are buttons named for the model (`fake-small`, `fake-fail`). The run button is `Run on 1 model`. An opened run has the tabs `Summary`, `Changes N`, `Log` and `Context`; the margin also has a `Context` tab, so use `--nth 1` for the run's. It has `Setup` and `Check` rows with `Show output`, and its status reads `Failed · <ending>` when it failed.
- Quick switcher: `dialog "Find a chapter or section"`, `combobox "Find a chapter, a section, or some text"`.
- Notices: the page-level `status` region carries toasts such as `1 changed file applied to main and staged…`. The quick switcher's result count (`1 result`) is announced in a hidden page-level status region too, not inside its dialog.

Key handling is real keyboard input, so the shortcuts in `spec/04-interface.md#keyboard` work as written. They only reach the document when focus is not inside a textbox, menu or dialog. Press `Escape` first if unsure.

## Evidence

The proof standards:

- Go through the real user path: clicks and keys in the page. Never use `curl -X PUT /api/files` to "prove" an interface change. Read-only API calls and the files on disk are fine as a **second view** of a side effect.
- Capture the action and the resulting state: a snapshot or screenshot before, the action, and then after.
- Check the side effect, not only the screen: the chapter file in `$WORKSPACE/spec/`, `git -C "$WORKSPACE" status --short`, the run's branch and worktree under `$SAKUBAN_HOME/worktrees`.
- The only mocks are the agent and the setup and check commands. They sit at the real production boundary: commands in `config.json`, exactly as an author would configure them. **Only ever tick `fake-small` or `fake-fail`.** If `claude` and `opencode` are installed they appear as chips too, and ticking one starts a real, billed model run.

Write proof with relative `--out` paths. They land in `$TMPDIR/sakuban-verify/evidence/<run>/`, e.g. `--out edit-section/after.png`. That folder survives `down.sh`, which also copies `server.log` and `chrome.log` into it. Clear it yourself when you no longer need it. Report the evidence paths along with the feature ID (see `features/`) and the entry point you used.

## Cleanup

```sh
VERIFY_RUN=<run> scripts/down.sh
```

This kills only the server and Chrome PIDs that `up.sh` recorded (and the server's tsx child), copies the logs into the evidence folder, and deletes the run folder: the workspace, `SAKUBAN_HOME`, run worktrees and the Chrome profile. Run it after every session, failed ones included. It never touches `bun run dev` or any other Sakuban.

## Feature map

`features/README.md` is the index. Each feature file is a recipe with the user's entry points, exact commands and the observable end state. When a change touches a mapped feature, drive every entry point the file lists, not just the handiest one. When you add a user-facing feature, add or extend its file (see `/pstack:maintain-verification-skill`).
