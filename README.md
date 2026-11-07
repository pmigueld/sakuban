# Sakuban 策盤

A living specification document that humans and agents work on together.

Instead of long chat threads, a project is described in one Markdown spec, organized as a
tree of **cards** in Miller columns. Each card can be compiled into a **context slice**: the
document brief, its ancestors, linked cards, dependencies, inherited constraints, and the
status of the work around it. Agents claim slices, work on them in parallel, log their decisions,
and record what they delivered, so the spec documents itself as it evolves.

```
┌──────────── SPEC.md (source of truth, lives in your repo) ────────────┐
│                                                                        │
│   Desktop app (Tauri)        sakuban CLI          MCP server           │
│   humans edit & review       scripts / agents     Claude Code, etc.    │
│                                                                        │
│      all three use the same lock file, atomic writes and per-card      │
│      revisions, so concurrent edits merge instead of overwriting       │
└────────────────────────────────────────────────────────────────────────┘
```

## Quick start

Requires [Bun](https://bun.sh) (and [Rust](https://rustup.rs) for the desktop app).

```sh
bun install
bun run dev            # web UI at http://localhost:3000 (browser storage, or open a .md file in Chromium)
bun run desktop:dev    # desktop app; open a folder or spec file from the sidebar
bun run test           # unit, integration and CLI/MCP tests
bun run ci             # everything CI runs: type check, tests, web build, CLI bundle
```

## Sakuban's own spec

[`SPEC.md`](SPEC.md) is Sakuban's living specification and the app's default sample. It describes
the file format, data model, collaboration rules, CLI/MCP surface, desktop shell and UI in enough
detail for an agent to rebuild the app from it, and `src/test/features/livingSpec.test.ts` fails if
the code grows a command, tool or status the spec doesn't document. Update it in the same change as
the code.

## The app

- **Sidebar** (⌘B): **Files** (open a folder; create, rename, move to Trash, reveal spec files; recent
  files), **Outline** (card tree with status and progress) and **Search** (⌘⇧F).
- **Top bar**: breadcrumb, ⌘K command palette (search cards and run any command), reading mode,
  inspector toggle, and one overflow menu.
- **Canvas**: Miller columns of cards; double-click to edit, keyboard navigation, space-drag to pan,
  undo/redo (⌘Z), indent/outdent (⌥→/⌥←), split at the cursor (⌥↵), merge (⌘⇧M), branch focus (Z).
- **Inspector** (⌘I): card details and history; the compiled context slice (link depth, siblings and
  children in full, token budget) to copy for an agent; and the **agent studio**.
- **Status bar**: save state, file path, progress, active claims, selected card, mode and theme.

Built with [shadcn/ui](https://ui.shadcn.com) components on Tailwind CSS variables; themes: Warm Paper,
Ocean, Solarized Light/Dark, Dark Studio, or System.

## Agent studio

Hand a card to an agent from the desktop app (Inspector → Agent, or ⌘↵ on a card in the ⌘K palette).
Each card gets its own branch, `sakuban/<card-id>`, checked out in a separate git worktree, so
several agents can work in parallel without touching each other's files or your checkout.

- **Agents:** the built-in Claude agent (Opus 5.5, Sonnet 5.5 or Haiku 5.5, with your API key), or
  any CLI agent run in the worktree with the context slice on stdin: Claude Code, Codex, or a command
  of your choice.
- **Tools:** the built-in agent reads, writes and searches files in the worktree, and runs commands
  only after you approve each one.
- **Spec changes:** agents never edit the spec file; they propose changes (notes, new cards,
  completion with an outcome) that you apply with one click (and can undo).
- **Review and merge:** review the real `git diff`, discard files you don't want, and merge. A
  conflicting merge is aborted and your checkout is left untouched. The card log records the branch
  and the merge commit.

Sessions are saved beside the spec in `.sakuban/sessions/` (ignored by git).

## The spec file

A spec is plain Markdown. Heading depth is the tree; a hidden comment holds card metadata.

```markdown
---
title: "Todo App"
mode: "agentic"
---

Build a small todo app. This brief is included at the top of every context slice.

# Backend <!-- card:id="backend" status="ready" role="spec" -->
REST API.

## API <!-- card:id="api" status="in-progress" role="task" rev="3" owner="agent-b" claim-until="2026-11-04T16:10:00.000Z" depends="schema" -->
CRUD endpoints. Link to other cards with [[#schema|Schema]].

<!-- card:acceptance -->
- [ ] GET /todos
- [ ] POST /todos
<!-- /card:acceptance -->

<!-- card:outcome -->
Written when the card is done.
<!-- /card:outcome -->

<!-- card:log
{"at":"2026-11-04T15:40:00.000Z","actor":"agent-b","action":"claimed"}
-->
```

| Attribute | Meaning |
|---|---|
| `status` | `draft`, `ready`, `in-progress`, `done`, `blocked` |
| `role` | `context`, `spec`, `task`, `constraint` (constraint cards are inherited by every slice beneath them) |
| `rev` | Revision, bumped on every write; edits can require an expected revision |
| `owner` / `claim-until` | Who holds the card, and when the lease expires (expired claims are released automatically) |
| `depends` | Card IDs that must be `done` first |

Headings inside code fences are ignored, heading-like lines in card bodies are escaped, cards
deeper than six levels carry an explicit `parent="…"`, and duplicate IDs are renamed with a
warning. `sakuban validate` checks a file.

## For agents

### CLI

```sh
export SAKUBAN_SPEC=./SPEC.md SAKUBAN_AGENT=claude-1
bun cli/sakuban.ts status                      # progress and active claims
bun cli/sakuban.ts next --claim                # claim the next workable card and print its slice
bun cli/sakuban.ts note api "Chose cursor pagination; offsets break under concurrent inserts."
bun cli/sakuban.ts add api --title "Pagination" --status ready --acceptance "- [ ] cursor param"
bun cli/sakuban.ts done api --outcome "Endpoints in src/api/todos.ts, tests in test/api.test.ts."
bun cli/sakuban.ts search "token status:ready"  # full-text search
bun cli/sakuban.ts --help                      # everything else (show, slice, update, release, …)
```

A card is **workable** when it is `ready`, its dependencies are done, its children (if any) are
done, and nobody holds an active claim. Exit codes: `3` stale revision, `4` claimed by someone else.

`bun run cli:build` compiles a standalone `dist-cli/sakuban` binary that needs no Bun installed.

### MCP server

`sakuban mcp` serves the same operations as MCP tools over stdio (`spec_status`, `spec_list`,
`spec_get`, `spec_search`, `spec_slice`, `spec_next`, `spec_claim`, `spec_release`, `spec_update`,
`spec_complete`, `spec_note`, `spec_add_cards`). Claims are attributed to the MCP client's name
unless the tool call passes `agent`. Example `.mcp.json` for Claude Code:

```json
{
  "mcpServers": {
    "sakuban": {
      "command": "bun",
      "args": ["/path/to/sakuban/cli/sakuban.ts", "mcp"],
      "env": { "SAKUBAN_SPEC": "./SPEC.md" }
    }
  }
}
```

Run several agents against the same spec, each with its own name; they will pick up different
cards and see each other's progress in their slices.

## Desktop app

The desktop shell is [Tauri v2](https://tauri.app) (`src-tauri/`). It reads and writes the spec
file through small Rust commands that use the same lock-file protocol as the CLI, watches the
file, and three-way merges agent edits with unsaved local edits. When both sides change the same
field, the local edit wins and a notice lists the conflict; every change is in the card log and
in git.

```sh
bun run desktop:build   # produces src-tauri/target/release/bundle/
```

Card decomposition can use Claude (Opus 5.5, with your Anthropic API key stored only on the
device) or an offline outline splitter. Proposals are always reviewed before they are added.

## Project layout

| Path | Contents |
|---|---|
| `src/lib/markdownEngine.ts` | Markdown ⇄ card tree parser/serializer |
| `src/lib/contextCompiler.ts` | Context slice compiler (Markdown and XML) |
| `src/lib/specOps.ts` | Claims, revisions, logging, workable cards, three-way merge |
| `src/lib/documentSync.ts` | Keeps the app in sync with a storage backend |
| `src/lib/search.ts` | Full-text search used by the app, CLI and MCP |
| `src/lib/treeOps.ts` | Indent, outdent, split, merge, and merge-aware undo |
| `src/lib/studio/` | Agent studio: worktrees, diffs and merges, agent loop and tools, sessions |
| `src/features/studio/` | Agent studio panel |
| `src/features/shell/` | Sidebar, top bar, status bar, command palette |
| `src/features/workspace/` | Folder browsing and file operations (desktop) |
| `src/components/ui/` | shadcn/ui components |
| `src/dev/tauriMock.ts` | `?mock-tauri`: desktop shell simulated in the browser for UI work (`&studio-demo` adds scripted agent sessions) |
| `src/machines/workspaceMachine.ts` | XState machine for the editor |
| `cli/` | `sakuban` CLI, file store with locking, MCP server |
| `src-tauri/` | Desktop shell (file I/O, locking, watching) |
