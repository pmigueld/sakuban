---
title: "Sakuban — Living Specification"
mode: "agentic"
---

Sakuban (策盤, "strategy board") is a desktop and web app for writing **living specifications**: one Markdown file, organized as a tree of cards, that humans and AI agents read and edit together instead of long chat threads. This file is Sakuban's own spec and the app's default sample. It is complete enough that an agent given only this file can rebuild Sakuban from scratch, and it is kept current as the project grows.

**How to read it.** Each heading is a card. Hidden `card:` comments hold the card id, status, role, revision and collaboration data. Cards marked `done` describe what exists today and record where it lives in their outcome; `ready` cards are work an agent can pick up; `draft` cards are ideas not yet specified.

**How to keep it living.** Every change to Sakuban updates this file in the same commit: new behavior goes into the card that owns it (or a new child card), finished work gets an outcome, and decisions go into the card's log with `sakuban note`. If this file and the code disagree, the code is wrong or this file is stale; fix whichever is out of date.

**How to rebuild from it.** Work through the cards in document order. Spec and constraint cards define behavior; task cards carry acceptance criteria. The tables in "Agent interfaces" and "Desktop shell" are the exact external contract (command names, flags, tool names, exit codes).

# Product <!-- card:id="product" status="done" role="context" -->
**Problem.** Planning work with AI agents in chat threads loses context: decisions scroll away, parallel agents cannot share state, and nothing documents itself. **Solution.** Keep the plan as a structured spec file that is the single source of truth. Each card can be compiled into a self-contained **context slice** for an agent; agents **claim** cards, work on them in parallel, log their decisions and record **outcomes**, so the spec is always current and readable by the next human or model.

**Principles**
- The Markdown file is the source of truth. The app, CLI and MCP server are views onto it, and it stays readable and diffable in git.
- Context is deterministic: the same spec and card always compile to the same slice.
- Parallel work is safe by default: claims, revisions, locks and merges prevent silent overwrites.
- Nothing is lost: every write is logged with who did it and why.

## Glossary <!-- card:id="glossary" status="done" role="context" -->
| Term | Meaning |
|---|---|
| Spec | One Markdown file: frontmatter, a document brief, then cards as headings |
| Card | A heading plus its body; has an id, status, optional role and collaboration metadata |
| Brief | Markdown before the first heading; included at the top of every slice |
| Slice | The compiled context for one card (or the whole spec) handed to an agent |
| Claim | An agent's lease on a card (`owner` + `claim-until`); expired claims are released automatically |
| Revision | `rev`, incremented on every write; writers can require an expected revision |
| Workable | Ready, unblocked, unclaimed, and all children done |
| Outcome | Summary written when a card is done: what was delivered, where, what is left |
| Log | Append-only history of actions and notes on a card |
| Agent session | One card handed to an agent in the desktop app: its own git branch and worktree, a transcript, proposed spec changes, and a review before merging |
| Proposal | A change to the spec suggested by an agent (update, add child, note, complete) that the user applies or dismisses |

## Non-goals <!-- card:id="non-goals" status="done" role="constraint" -->
- No hosted service or accounts: specs are local files (optionally in git).
- No rich-text editing: bodies are Markdown text.
- No embedded HTML rendering of user content (XSS-safe by construction).
- Not a task tracker replacement for large teams; it is a planning and context tool for small human + agent teams.

# Spec file format <!-- card:id="file-format" status="done" role="spec" -->
UTF-8 Markdown with optional YAML-style frontmatter. Parsing and serialization live in `src/lib/markdownEngine.ts` (`parseSpecMarkdown`, `markdownToTree`, `treeToMarkdown`). Serializing a parsed spec and parsing it again must give an identical document (round-trip stable).

<!-- card:outcome -->
Implemented in `src/lib/markdownEngine.ts`; round-trip fidelity covered by `src/test/features/markdownRoundTrip.test.ts`.
<!-- /card:outcome -->

## Frontmatter and brief <!-- card:id="format-frontmatter" status="done" role="spec" -->
- Frontmatter between `---` lines. Recognized keys: `title` (default "Untitled Specification") and `mode` (`plain` | `agentic`). Values may be double-quoted with `\"` and `\\` escapes. Unknown lines are preserved verbatim and written back.
- Text between the frontmatter and the first heading is the **brief** (`preamble`).
- A file with no headings becomes a single root card containing all text.

## Cards and metadata <!-- card:id="format-cards" status="done" role="spec" -->
A card is an ATX heading (`#` to `######`, up to 3 leading spaces) followed by its body. Heading depth is tree depth: a heading's parent is the nearest previous heading with a lower level. Card metadata is a trailing HTML comment on the heading line:

```
## API <!-- card:id="api" status="in-progress" role="task" rev="3" updated="2026-11-04T15:40:00.000Z" owner="agent-b" claim-until="2026-11-04T16:10:00.000Z" depends="schema,auth" -->
```

| Attribute | Values / meaning |
|---|---|
| `id` | `[a-zA-Z0-9_-]+`, unique; generated from the title (slugified) when missing |
| `status` | `draft` (default), `ready`, `in-progress`, `done`, `blocked` |
| `role` | `context`, `spec`, `task`, `constraint`; agentic-mode cards default to `spec` |
| `rev` | Integer revision |
| `updated` | ISO-8601 time of the last write |
| `owner`, `claim-until` | Active claim holder and lease expiry |
| `depends` | Comma-separated ids that must be `done` first |
| `parent` | Only written for cards deeper than 6 levels (see [[#format-escaping|Escaping and round-trip rules]]) |

Attributes may appear in any order; values escape `&`, `"` and `>` as `&amp;`, `&quot;`, `&gt;`. For compatibility, a metadata comment on one of the first lines below the heading is also accepted.

## Acceptance, outcome and log sections <!-- card:id="format-sections" status="done" role="spec" -->
After the body, a card may contain these blocks, in this order:

```
<!-- card:acceptance -->
- [ ] criteria as a Markdown checklist
<!-- /card:acceptance -->

<!-- card:outcome -->
What was delivered.
<!-- /card:outcome -->

<!-- card:log
{"at":"2026-11-04T15:40:00.000Z","actor":"agent-b","action":"claimed"}
{"at":"2026-11-04T15:52:00.000Z","actor":"agent-b","action":"noted","note":"Chose SQLite"}
-->
```

Log entries are one JSON object per line with `at`, `actor`, `action` and optional `note`; `>` is written as `\u003e` so a note can never close the comment. Unreadable lines are skipped with a warning.

## Escaping and round-trip rules <!-- card:id="format-escaping" status="done" role="constraint" -->
- Lines inside fenced code blocks (backticks or tildes, 3+) are never headings or metadata.
- Body lines that look like headings are written with a leading backslash (`\## Notes`) and unescaped on read; existing backslashes gain one more, so the mapping is reversible.
- A body that ends inside an unclosed fence gets a closing fence on write, so following cards are not swallowed.
- Cards deeper than 6 levels are written as `######` with `parent="<id>"`.
- Duplicate or invalid ids are renamed (`x` → `x-1`) with a warning; explicit ids are reserved first so generated slugs never take them.
- Titles are written on one line (newlines become spaces).
- Parse problems are reported as warnings with line numbers, never as silent data loss.

## Links between cards <!-- card:id="format-links" status="done" role="spec" -->
`[[#card-id]]` or `[[#card-id|Label]]` links to another card. The editor offers autocomplete after typing `[[`. Renaming a card rewrites the label of every link to it. Links feed slices (linked cards are included) and backlinks ("Referenced by").

# Core library <!-- card:id="core" status="done" role="spec" -->
Pure TypeScript in `src/lib/` with no UI or runtime dependencies, shared by the app, CLI and MCP server so humans and agents follow identical rules.

<!-- card:outcome -->
`src/types/index.ts`, `src/lib/specOps.ts`, `src/lib/treeOps.ts`, `src/lib/contextCompiler.ts`, `src/lib/search.ts`, `src/lib/documentSync.ts`, `src/lib/templates.ts`.
<!-- /card:outcome -->

## Data model <!-- card:id="data-model" status="done" role="spec" -->
`DocumentState { title, mode, cards: Record<id, CardNode>, preamble?, frontmatterExtra? }`

`CardNode { id, title, body, status, role?, parentId (null for roots), order (among siblings), links (ids from [[#…]]), rev?, updatedAt?, owner?, claimExpiresAt?, dependsOn?, acceptance?, outcome?, log? }`

`CardLogEntry { at, actor, action, note? }`. The human user's actor name is `human`; agents use their own names; automatic actions use `system`.

## Spec operations <!-- card:id="spec-ops" status="done" role="spec" -->
Every mutating operation returns a new document, bumps the card's `rev`, sets `updatedAt` and appends a log entry. Repeated identical actions by the same actor within 10 minutes are coalesced into one entry.

| Operation | Rules |
|---|---|
| `claimCard` | Fails if claimed by someone else (`CLAIMED_BY_OTHER`), done, or waiting on dependencies (`BLOCKED`). Sets owner, a lease (default 30 min) and status `in-progress`. Re-claiming renews. |
| `releaseCard` | Owner only (unless forced). Clears the claim; status becomes `ready` if it was `in-progress`, or the given status. |
| `updateCard` | Optional `expectedRev` (`STALE_REVISION` on mismatch). Rejects edits to cards claimed by others unless forced. Validates status, role and dependencies (unknown ids or cycles → `INVALID`). Setting `done` requires an outcome (`OUTCOME_REQUIRED`). Title changes update link labels. |
| `completeCard` | `done` with a required outcome; clears the claim. |
| `addNote` | Log entry with a note (decisions, findings, questions). |
| `addChildCards` | Creates cards under a parent (or root); new siblings may depend on each other. |
| `expireClaims` | Releases claims whose lease passed (logged as `system`). Run before every CLI/MCP write. |
| `listWorkable` | Cards that are workable (see [[#glossary|Glossary]]), in document order. |

## Structural edits and undo <!-- card:id="tree-ops" status="done" role="spec" -->
`src/lib/treeOps.ts`, pure like the spec operations; each logs on the cards it changes.

| Operation | Rules |
|---|---|
| `indentCard` | Becomes the last child of the sibling above (none above: no change) |
| `outdentCard` | Moves out of its parent to just below it (root cards: no change) |
| `splitCard(body, offset)` | Text after the cursor becomes a new sibling below; a short first line (≤ 80 characters, more lines after it) becomes its title, otherwise "<title> (continued)" |
| `mergeWithPrevious` | Appends the card's title (bold) and body to the sibling above, moves its children there, and repoints links and dependencies to it |

**Undo.** The editor keeps up to 100 local changes as `{ before, after }` pairs. Undo is a three-way merge, not a snapshot restore: `mergeDocuments(after, before, current)` reverts the change on top of the current document, so edits agents wrote to the file since are kept. Redo is the reverse. Revisions only go up, so an agent holding an old `rev` can't overwrite a restored card. Undoing a new card's commit removes the card entirely. Loading another document clears the history.

## Three-way merge <!-- card:id="merge" status="done" role="spec" -->
`mergeDocuments(base, mine, theirs)` merges field by field: if only one side changed a field, take that side; if both changed it differently, keep `mine` and report a conflict. Logs are unioned and sorted by time; `rev` is the max of both sides (+1 when both changed the card). A card deleted on one side and edited on the other is kept. Cards whose parent disappeared become roots.

## Context slices <!-- card:id="context-slices" status="done" role="spec" -->
`compileCardContextSlice(cardId, cards, { preamble, budgetTokens, linkDepth, siblingBodies, childBodies })` returns Markdown and XML with, in order:
1. **Document brief**.
2. **Ancestor lineage** from the root to the parent (bodies included).
3. **Explicit linked references** from the target and its ancestors; with `linkDepth: 2`, also **indirect references** (what those cards link to). A card that is both linked and a dependency is listed once, as a dependency.
4. **Dependencies** (with their outcomes).
5. **Inherited constraints**: `constraint` cards that are siblings along the lineage.
6. **Parallel work awareness**: sibling, child and backlink cards as title/status/owner only (no bodies). `siblingBodies` / `childBodies` include those cards in full instead (`<immediate_siblings>` / `<immediate_children>` in XML).
7. **Target card** with id, parent, revision, claim, dependencies, body, acceptance and outcome.

Token estimate is `ceil(chars / 4)` of the XML. With a budget, bodies of supporting cards are trimmed to 600 characters, farthest context first (full siblings and children, indirect references, constraints, dependencies, references, then root-most ancestors); `overBudget` reports a slice that still exceeds it. XML bodies use CDATA with `]]>` split so content can never break the document. `compileFullDocumentContextSlice(doc)` renders the whole spec with hierarchical section numbers (`1.2.3`).

## Search <!-- card:id="search" status="done" role="spec" -->
`searchDocument(doc, query, limit)` in `src/lib/search.ts`. All terms must match somewhere in a card: title, id, body, acceptance, outcome or log notes. `"quoted phrases"` match exactly; `status:<s>`, `role:<r>` and `owner:<agent>` filter. An outline number (`2.1`) matches that card and its descendants (exact first, then shallower ones); `#card-id` matches one card exactly. Results carry the card's outline number. Scoring weights title 6, id 4, body 2, acceptance/outcome 1.5, log 1, ×1.5 at word starts, +10 for an exact title. Results carry up to three snippets (48 characters of context around the match). Used by the sidebar search, the command palette, `sakuban search` and the `spec_search` MCP tool.

# Concurrency protocol <!-- card:id="concurrency" status="done" role="constraint" -->
Any program writing a spec file (desktop app, CLI, MCP server) must follow this protocol exactly:
- Hold an exclusive lock file `<spec>.lock` (created with exclusive-create, containing `{"pid","at","by"}`) only around read-modify-write.
- A lock older than **15 s** is stale and may be removed; give up after **5 s** of waiting.
- Write atomically: write `.<name>.<pid>.tmp` in the same directory, then rename over the spec.
- Never write when the serialized text is unchanged.
- The app merges with whatever is on disk ([[#merge|Three-way merge]]) instead of overwriting; the CLI and MCP re-read under the lock and check revisions.

<!-- card:outcome -->
TypeScript side: `cli/fileStore.ts`. Rust side: `src-tauri/src/lib.rs` (`lock_spec`, `unlock_spec`, `write_spec`); processes and confined files in `src-tauri/src/process.rs`. Verified by a 10-agent race test and Rust unit tests.
<!-- /card:outcome -->

# Agent interfaces <!-- card:id="agent-interfaces" status="done" role="spec" -->
Agents work on the spec through a CLI or an MCP server, both in `cli/` and run with Bun. The spec path comes from `--file`, then `$SAKUBAN_SPEC`, then `./SPEC.md`; the actor name from `--as`, then `$SAKUBAN_AGENT`, then the MCP client name, then `agent`.

## CLI <!-- card:id="cli" status="done" role="spec" -->
`bun cli/sakuban.ts <command>` (or the compiled `dist-cli/sakuban` from `bun run cli:build`). Every command accepts `--json`.

| Command | Purpose |
|---|---|
| `status` | Progress counts, workable count, active claims |
| `list [--workable] [--status S] [--owner N] [--under ID]` | Card tree or filtered list |
| `show <id>` | Card with metadata, acceptance, outcome and log |
| `slice <id\|all> [--format markdown\|xml] [--budget N] [--links 1\|2] [--siblings] [--children]` | Compiled context slice |
| `search <query…>` | Full-text search (see [[#search|Search]]) |
| `validate` | Parse warnings, dependency cycles, round-trip stability (exit 1 on problems) |
| `next [--claim] [--under ID] [--ttl MIN]` | First workable card; with `--claim`, claim it and print its slice |
| `claim <id> [--ttl MIN]` / `release <id> [--status S] [--note T]` | Manage claims |
| `update <id> [--title] [--body T\|-] [--body-file F] [--status] [--role] [--acceptance] [--depends a,b] [--rev N] [--note] [--force]` | Edit fields |
| `done <id> --outcome T [--rev N]` | Complete with an outcome |
| `note <id> <text…>` | Add a log note |
| `add <parent\|root> --title T [--body] [--role] [--acceptance] [--depends] [--status]` | Add a card |
| `init [--title T] [--brief T]` | Create a new spec from the template |
| `mcp` | Run the MCP server on stdio |

Exit codes: `0` success, `1` error, `3` stale revision, `4` claimed by someone else. Option values may start with `-` (checklists).

## MCP server <!-- card:id="mcp" status="done" role="spec" -->
`sakuban mcp` (stdio, `@modelcontextprotocol/sdk`). Server instructions describe the [[#agent-workflow|Agent workflow]]. Tools:

| Tool | Purpose |
|---|---|
| `spec_status` | Progress and claims |
| `spec_list` | Cards with filters `workable`, `status`, `owner`, `under` |
| `spec_get` | One card in full |
| `spec_search` | Full-text search |
| `spec_slice` | Context slice (`markdown`/`xml`, optional `budget_tokens`, `link_depth`, `sibling_bodies`, `child_bodies`, id `all`) |
| `spec_next` | Claim the next workable card and return its slice |
| `spec_claim` / `spec_release` | Manage claims |
| `spec_update` | Edit fields with optional `expected_rev` and `note` |
| `spec_complete` | Mark done with an outcome |
| `spec_note` | Record a decision or finding |
| `spec_add_cards` | Add sub-cards (decompose), with dependencies between new siblings |

Errors come back as tool errors whose text starts with the error code (e.g. `STALE_REVISION: …`).

## Agent workflow <!-- card:id="agent-workflow" status="done" role="constraint" -->
1. `spec_next` (or `sakuban next --claim`) to claim one workable card and read its slice.
2. Stay within the target card; sibling cards may be in progress by other agents.
3. If the card is too big, add sub-cards with acceptance criteria and dependencies instead of doing everything at once.
4. Record non-obvious decisions with `spec_note` as you go.
5. Edit with `expected_rev` set to the revision you read; on `STALE_REVISION`, re-read and retry.
6. Finish with `spec_complete` and an outcome that says what changed and where; or `spec_release` with a note if blocked.
7. Keep this spec in sync with the code you changed.

# Desktop shell <!-- card:id="desktop" status="done" role="spec" -->
Tauri v2 app in `src-tauri/` (chosen over Electron for size and memory). The web UI is the same React app; desktop-only behavior lives behind `isDesktop()` in `src/lib/desktop.ts`. `bun run desktop:dev` runs it; `bun run desktop:build` bundles it (macOS `.app` ≈ 11 MB).

## Rust commands <!-- card:id="tauri-commands" status="done" role="spec" -->
| Command | Behavior |
|---|---|
| `initial_spec_path` | First `.md` CLI argument or `$SAKUBAN_SPEC`, so `open -a Sakuban SPEC.md` works |
| `read_spec(path)` | File text, or null when missing |
| `write_spec(path, text)` | Atomic write (concurrency protocol) |
| `lock_spec(path)` / `unlock_spec(path)` | Lock file per the protocol |
| `watch_spec(path)` / `unwatch_spec` | Watches the file's folder, emits `spec-changed` |
| `list_workspace(root)` | Tree of folders and `.md`/`.markdown` files; skips hidden entries, `node_modules`, `target`, `dist`, `build`, `out`, `vendor`; only folders that contain specs; depth ≤ 12, ≤ 5000 entries |
| `create_spec_file(root, path, text)` | Create-new only |
| `create_folder(root, path)` | Create a folder |
| `rename_path(root, from, to)` | Refuses to overwrite |
| `trash_path(root, path)` | Moves to the system Trash (recoverable); refuses the root itself |
| `reveal_path(path)` | Reveal in Finder / Explorer / file manager |
| `watch_workspace(root)` / `unwatch_workspace` | Recursive watch, emits `workspace-changed` |
| `run_process(program, args, cwd, stdin?, env?, timeoutMs?)` | Runs to completion; returns `{code, stdout, stderr, timedOut}` (output over 200 KB is cut in the middle). Used for `git` and approved agent commands |
| `spawn_process(id, program, args, cwd, stdin?, env?)` | Long-running process (external agents); emits `process-output {id, stream, line}` per line and `process-exit {id, code}` |
| `kill_process(id)` | Stops a spawned process |
| `read_text_file(root, path)` / `write_text_file(root, path, text)` | Text files confined to `root` (symlinks resolved, `..` refused); used by the agent's file tools inside a worktree |

Processes get the user's login-shell `PATH` (apps started from the Finder otherwise miss Homebrew, npm and `~/.local/bin` tools), with `GIT_TERMINAL_PROMPT=0` so git never waits for input. Every command that takes `root` refuses paths outside the workspace folder. The app's capabilities allow only the dialog plugin's open/save/message/ask beyond core.

## Files and folders <!-- card:id="workspace" status="done" role="spec" -->
- **Open folder…** makes a folder the workspace (remembered). The Files panel shows its spec tree and refreshes when files change on disk.
- Right-click a file or folder: open, new spec here, new folder here, rename, reveal in Finder, move to Trash (with confirmation). Renaming or trashing the open file follows it (or falls back to browser storage).
- **New spec** creates a file from the template (`src/lib/templates.ts`: Overview, Architecture, Constraints, Roadmap) and opens it.
- **Open spec file…** (⌘O), **Save as…** (⌘⇧S) and **Recent** files work without a workspace folder.
- The last opened file reopens on launch.
- **In the browser** (Chromium, File System Access API): Files offers Open spec file… and New spec file…; Save as… writes a new file. `BrowserFileBackend` (`src/lib/browserFile.ts`) saves in place and polls the file every 2 s, merging edits other programs make. The browser can't take the lock file, so the merge is what keeps concurrent edits safe. The handle is remembered in IndexedDB and reopened on load when the browser still grants access.

## Document sync in the app <!-- card:id="app-sync" status="done" role="spec" -->
`DocumentSync` (`src/lib/documentSync.ts`) wraps a backend (`TauriFileBackend` on desktop, `BrowserBackend` storing Markdown in localStorage otherwise). Saves are debounced 300 ms, taken under the lock, and three-way merged with the file on disk. File-watch events refresh the document without marking it dirty; edits made while a save was in flight are merged again inside the state machine, so nothing is dropped. Conflicts appear as a toast.

# User interface <!-- card:id="ui" status="done" role="spec" -->
React 19 + Tailwind CSS 4 + shadcn/ui (Radix, "nova" style) components in `src/components/ui/`. Editor state is an XState machine (`src/machines/workspaceMachine.ts`).

## Layout <!-- card:id="ui-layout" status="done" role="spec" -->
Full-window, no wasted space:
- **Sidebar** (left, ⌘B to toggle): Files, Outline and Search panels switched by a segmented control; Settings at the bottom.
- **Top bar** (one slim row): sidebar toggle, breadcrumb of the selected card's lineage, "Search or run a command… ⌘K", reading-mode and inspector toggles, and one overflow menu (new/open/save as, raw Markdown, download, settings, replace with sample).
- **Canvas** (center): Miller columns of cards.
- **Inspector** (right, resizable, ⌘I): **Card** tab (status/role, availability, dependencies, acceptance, outcome, referenced-by, full history), **Slice** tab (this card / whole spec, Markdown / XML, link depth, siblings and children in full, a 1k–16k token budget, a meter showing size against the budget and the share of the whole spec, copy) and **Agent** tab ([[#studio|Agent studio]]; widens the inspector to at least 42%).
- **Status bar** (bottom): save state, file path, warnings, branch focus, progress, active claims, selected card id/rev/branch tokens, document mode and theme.

## Canvas and cards <!-- card:id="ui-canvas" status="done" role="spec" -->
Column 0 is the document card (title + brief); each following column holds the children of the previous column's cards. Columns shift vertically so the selected card's children are centered on it (`useCanvasLayout`, gaps of 8 px within a sibling group and 24 px between groups). The selected card is outlined in the accent color; its lineage and descendants are full opacity, others dimmed. **Branch focus** (Z) hides everything except the selected card's ancestors and descendants (numbers stay those of the full tree). Space+drag pans; the canvas auto-scrolls to the selection.

A card shows its number (`1.2.3`), status menu, role menu (agentic mode), token estimate (agentic mode), and on hover move/delete/decompose actions. Below the body: an agent session row when one is working or waiting for review (opens the Agent tab), claim (with Release), "waits on" dependencies, acceptance, outcome and collapsible history. Double-click edits title or body; the editor also has acceptance, outcome and dependency fields. Markdown rendering supports headings, lists, task lists, quotes, tables, code blocks, inline code/bold/italic and card links, and highlights search terms.

## Keyboard <!-- card:id="ui-keyboard" status="done" role="spec" -->
| Keys | Action |
|---|---|
| ⌘K | Command palette (search cards + commands) |
| ⌘⇧F / ⌘⇧E / ⌘⇧O | Search / Files / Outline panel |
| ⌘B / ⌘I | Toggle sidebar / inspector |
| ⌘O / ⌘⇧S / ⌘, | Open spec / Save as / Settings |
| ↑ ↓ ← → | Sibling / parent / child navigation |
| ↵ / Esc | Edit / cancel |
| ⌘↵ | New sibling (save while editing) |
| ⌘→ / ⌘A / ⌘⌫ | New child / select document / delete card |
| ⌘Z / ⌘⇧Z (or ⌘Y) | Undo / redo (see [[#tree-ops|Structural edits and undo]]) |
| ⌥→ / ⌥← | Indent under the card above / outdent |
| ⌥↑ / ⌥↓ | Move among siblings |
| ⌘⇧M | Merge into the card above |
| ⌥↵ or ⌘J (while editing) | Split the card at the cursor |
| Z / / | Branch focus / command palette |

In the command palette, search also takes outline numbers and `#id`, and ⌘↵ on a card opens it in the agent studio. Canvas keys are ignored while typing or while a dialog or menu is open.

## Themes <!-- card:id="ui-themes" status="done" role="spec" -->
Themes set shadcn CSS variables on `<html>` (`src/index.css`): Warm Paper (default), Ocean, Solarized Light, Dark Studio, Solarized Dark, and System (follows the OS). Extra tokens: `--canvas` (column backdrop) and `--highlight` (focused card, chosen from blue/emerald/violet/amber). Status colors are fixed (draft grey, ready sky, in-progress amber, done emerald, blocked rose).

## Decomposition <!-- card:id="ui-decompose" status="done" role="spec" -->
"Decompose" proposes sub-cards for a card from its context slice; proposals are editable and only added after review. Providers (`src/features/agentic/providers.ts`): **Claude** via the Anthropic SDK (`claude-opus-5-5`, structured output, server-side refusal fallback, API key stored only on the device) and an offline **outline splitter** that turns existing sub-headings or list items into cards. Applied sub-cards keep acceptance criteria and dependencies (matched by title) and log the provider.

# Agent studio <!-- card:id="studio" status="done" role="spec" -->
Hand a card to an agent from the desktop app: the agent works on real code in its own git branch and worktree, the user reviews the actual diff, and merges it. Several cards can have agents at once without touching each other's files or the user's checkout. Nothing is simulated: commits, diffs and merges are git's own.

Requires the desktop app and a spec inside a git repository (the studio offers `git init` plus a first commit otherwise). Code: `src/lib/studio/` (git, session, agent loop, tools, proposals, storage) and `src/features/studio/` (panel and state hook).

<!-- card:outcome -->
`src/lib/studio/git.ts`, `src/lib/studio/session.ts`, `src/lib/studio/claudeAgent.ts`, `src/lib/studio/agentTools.ts`, `src/lib/studio/proposals.ts`, `src/lib/studio/store.ts`, `src/features/studio/AgentStudio.tsx`, `src/features/studio/useStudio.ts`, `src-tauri/src/process.rs`. Verified against real repositories by `studioGit.test.ts`, `studioSession.test.ts` and `agentStudioUi.test.tsx`, and end to end with Claude Code editing, the studio diffing and merging a real change.
<!-- /card:outcome -->

## Worktrees and branches <!-- card:id="studio-git" status="done" role="spec" -->
- Branch `sakuban/<card-id>`, checked out in `<repo parent>/.sakuban-worktrees/<repo name>/<card-id>` (outside the repository, so watchers and tools don't see it). A new branch starts at the main checkout's HEAD; an existing branch is reattached as it is.
- **Changes** are everything between the base commit and the worktree, committed or not: `git add -A` then `git diff --cached -M <base>` (numstat for counts, patch for the diff view). Files are added, modified, deleted or renamed; one file can be put back to its base version.
- **Merge** commits the worktree (message: card title, the agent's last summary, `Sakuban-Card: <id>` and `Agent: <name>` trailers), then runs `git merge --no-ff` in the main checkout. On a conflict the merge is aborted, leaving the checkout exactly as it was, and the error is shown. Uncommitted edits to other files in the main checkout survive the merge. Optionally the worktree and branch are removed afterwards.
- The spec file itself is never merged from a branch: if the branch changed it, that change is reverted before merging (spec changes go through proposals).
- Commits work without a configured git identity (falls back to `Sakuban <sakuban@localhost>`).

## Agents <!-- card:id="studio-agents" status="done" role="spec" -->
The first message of a session is the card's context slice plus how to work (and the user's optional instructions). Two kinds of agent:

**Built-in Claude** (`src/lib/studio/claudeAgent.ts`): a streaming tool-use loop with the Anthropic SDK, model `claude-opus-5-5` (default), `claude-sonnet-5-5` or `claude-haiku-5-5`, effort low/medium/high/extra high, adaptive thinking with summarized thoughts shown collapsed, top-level prompt caching, server-side refusal fallback (`fallbacks: "default"`, not on Haiku), eager tool-input streaming with schema validation. The conversation is append-only and saved, so a follow-up message continues it. Up to 60 steps per turn; a tool call cut off at `max_tokens` is answered with an error instead of being run. Token usage and an approximate cost are shown.

| Tool | Behavior |
|---|---|
| `list_files` | Tracked and new files (`git ls-files`), optional folder |
| `read_file` | Numbered lines, `offset`/`limit` |
| `write_file` / `edit_file` | Whole file / one exact unique replacement; refuses the spec file |
| `search` | `git grep -n -E` including untracked files |
| `run_command` | `sh -c` in the worktree after the user approves it (Run / Decline / allow all in this session); 120 s default, 600 s max |
| `get_card` | Any card of the live spec |
| `propose_spec_change` | `update_card`, `add_child`, `add_note` or `complete_card` (outcome required), with a rationale |

**External CLI agents** run in the worktree with the kickoff prompt on stdin and `SAKUBAN_SPEC` / `SAKUBAN_AGENT` set, so they can use the `sakuban` CLI: **Claude Code** (`claude -p --output-format stream-json --verbose --permission-mode acceptEdits`, whose stream is parsed into messages, tool calls, usage and cost), **Codex CLI** (`codex exec --full-auto -`) or any other command. Output streams into the transcript; Stop kills the process.

## Review, proposals and claims <!-- card:id="studio-review" status="done" role="spec" -->
- During a run the agent claims the card as `<agent>:<card-id>` (60-minute lease, renewed each run). Afterwards the claim is released but the card stays `in-progress`, because its changes wait for review and no other agent should pick it up. Closing a session without merging hands the card back as `ready`.
- The card log records the session start (with the branch) and the merge (with the commit).
- **Proposals** appear in the Spec view. Applying one runs the same operations as the CLI as the agent (`updateCard`, `addChildCards`, `addNote`, `completeCard`) and is one undo step; failures (e.g. a missing card) are shown on the proposal.
- Cards with a working or reviewable session show it on the canvas; the Agent tab shows a dot while any session needs attention.

## Session storage <!-- card:id="studio-storage" status="done" role="spec" -->
`<spec folder>/.sakuban/sessions/<card-id>.json` holds the session (branch, base commit, agent, transcript, Anthropic conversation, proposals, usage) and `index.json` a summary per card. `.sakuban/.gitignore` contains `*`, so transcripts never end up in commits. A session saved while working reopens as ready for review.

# Engineering <!-- card:id="engineering" status="done" role="context" -->
**Stack:** Bun (package manager and CLI runtime), Vite 8, React 19, TypeScript 7, Tailwind 4, shadcn/ui, XState 5, Vitest, Tauri 2 (Rust), `@modelcontextprotocol/sdk`, `@anthropic-ai/sdk`.

**Layout:** `src/lib` core (`src/lib/studio` for the agent studio), `src/features/*` UI features (shell, outliner, inspector, studio, workspace, agentic, settings, theme, markdown-sync), `src/components/ui` shadcn components, `src/machines` state machines, `cli/` CLI + MCP, `src-tauri/` desktop shell, `SPEC.md` this file, `AGENTS.md` instructions for coding agents, `.github/workflows/ci.yml` CI.

## Verification <!-- card:id="verification" status="done" role="constraint" -->
Before finishing any change, all of these pass:
- `bun run lint` (type check)
- `bun run test` (Vitest: parser round-trips, spec operations, structural edits and undo, merge, sync, slices, search, machines, CLI/MCP integration, app shell and Files panel rendering, the browser file backend, the agent studio against real git repositories (worktrees, diffs, merges, conflicts, a scripted Claude driving the real tools, and the studio panel clicked through end to end), and this spec's self-consistency)
- `cd src-tauri && cargo test` (locking, atomic writes, workspace commands, path confinement, process timeouts)
- `bun run build`, plus `bun run desktop:build` for shell changes

`bun run ci` runs the type check, tests, web build and a CLI bundle; `.github/workflows/ci.yml` runs it on every push and pull request, plus `cargo test` on macOS.

**Desktop UI in a browser.** `bun run dev` and open `http://localhost:3000/?mock-tauri`: `src/dev/tauriMock.ts` stands in for the Rust commands with an in-memory workspace, so file and folder features can be developed and tested without the desktop shell. Add `&studio-demo` to give every card a scripted agent session (`src/dev/studioDemo.ts`) for working on the studio's UI; it runs no processes. Both are dev-only.

## Spec self-consistency <!-- card:id="spec-tests" status="done" role="constraint" -->
`src/test/features/livingSpec.test.ts` keeps this file honest: it must parse without warnings, round-trip exactly, mention every CLI command, MCP tool, desktop command, status and role, and every top-level `done` card except Product must name where it is implemented (a `src/`, `cli/` or `src-tauri/` path) in its body or outcome. Adding a command without documenting it here fails the tests.

# Roadmap <!-- card:id="roadmap" status="ready" role="task" -->
Planned work, in rough priority order. Each item is a card an agent can claim once it is `ready`.

## Store the API key in the OS keychain <!-- card:id="keychain" status="ready" role="task" -->
On desktop, keep the Anthropic API key in the macOS Keychain / Windows Credential Manager / Secret Service instead of webview local storage.

<!-- card:acceptance -->
- [ ] Rust commands to get, set and delete the key via the platform keychain
- [ ] The decompose dialog uses them on desktop and keeps local storage in the browser
- [ ] An existing local-storage key is migrated once and then removed
<!-- /card:acceptance -->

## Agent sessions from the CLI and MCP <!-- card:id="studio-cli" status="ready" role="task" -->
Let agents outside the app use the same worktree flow, so a terminal agent can start, inspect and finish a card's branch.

<!-- card:acceptance -->
- [ ] `sakuban worktree <id>` creates or reattaches the card's worktree (same branch and path as the studio) and prints its path
- [ ] `sakuban diff <id>` prints the changes against the base commit
- [ ] `spec_worktree` MCP tool with the same behavior
- [ ] Sessions created this way show up in the app's Agent tab
<!-- /card:acceptance -->

## Show git history for a card <!-- card:id="git-history" status="draft" role="task" -->
When the spec lives in a git repository, show the commits that changed a card (from `git log -L` on its heading range) in the inspector.

## Windows and Linux packages <!-- card:id="packaging" status="draft" role="task" -->
Build, sign and smoke-test installers for Windows (MSI) and Linux (AppImage/deb) in CI.

<!-- card:acceptance -->
- [ ] CI builds all three platforms on tag
- [ ] Reveal-in-file-manager and Trash verified on each platform
<!-- /card:acceptance -->

## Multiple windows <!-- card:id="multi-window" status="draft" role="task" -->
Open several specs side by side in separate windows, each with its own watcher.
