# Phase 2: the plan

The goal: Sakuban as one Rust program with a Rune interface. Agents and the editor on macOS, then Linux; the editor alone in a browser; Windows later. The specification in `spec/` stays the acceptance list, apart from what it says about the local server, the Tauri shell and the browser copy.

## Tests come first, and the old program writes them

The TypeScript version is right by definition until the last day of the branch, so it is the oracle:

1. **Golden files.** Before porting a module, write a small Bun script in `scripts/golden/` that runs the old module over its own test inputs, the chapters in `spec/` and awkward cases, and writes the answers to `crates/<crate>/tests/golden/*.json`. A Rust test reads that file and compares. It fails until the port is right.
2. **Ported tests.** Every behaviour an old test or a bug-fix property names gets a Rust test, unless it is only about HTTP, React or Bun.
3. **Interface tests.** Drive `App::headless_runtime` with clicks and keys, then look at the state, at the requests the fake backend saw, and at the accessibility tree. No test compares pixels.
4. **Real processes.** Engine tests use real git repositories in temporary folders and a stand-in agent, never a real one.

See each test fail before making it pass. The generators go when the old code goes; the golden files stay.

## Shape

| Crate | Holds | May use |
| --- | --- | --- |
| `sakuban-core` | document model, edits, links, context compiler, merge, proposals, columns, API types | serde only, no I/O |
| `sakuban-engine` | files, git, runs, agents, isolation, the command line | core, libc, threads |
| `sakuban-ui` | every view and interaction machine, behind the `Backend` trait | core, rune, rune-kit |
| `sakuban-app` | the `sakuban` program: window, menu, folders, engine threads, `context`, `propose` | all of the above |
| `sakuban-web` | the browser editor: browser storage behind the same `Backend` | core, ui, web-sys |
| `xtask` | tests, web build, bundles, TLA+ checks, doctor | std |

Rules that hold across crates:

- `Request` and `Reply` in `sakuban_core::api` are the whole contract between interface and engine.
- No async runtime. The engine blocks; the app calls it on threads and pushes replies into the `Inbox`.
- `ApiError` is the only error that leaves the engine. The old status codes map 400 to `Invalid`, 404 to `NotFound`, 409 to `Refused` or `Conflict`, the rest to `Failed`.
- `Capabilities` decides what the browser leaves out. Views ask it; nothing checks the target.

## Packages

Each worker owns the files in its row and edits no others. A needed change elsewhere is made by its owner or by the lead.

| Package | Owns | Ports |
| --- | --- | --- |
| core-doc | `core/{parse,workspace,edit}.rs` | `src/core/{parse,workspace,edit}.ts` |
| core-context | `core/{context,merge,proposals,columns}.rs` | the same names, `src/lib/{columns,drop}.ts` |
| engine-files | `engine/{context,git,workspace,watch,history,incoming,cli}.rs` | `server/{context,git,workspace,history,cli}.ts`, `server/incoming` |
| engine-agents | `engine/{agents,parsers}/`, `engine/{isolation,places}.rs` | `server/agents*`, `server/runs/{parsers,places}.ts`, `server/isolation.ts` |
| engine-runs | `engine/runs/`, `engine/lib.rs`, the stand-in agent | `server/runs/{engine,lifecycle,store,scripts,continuation}.ts`, the wrapper |
| ui-store | `ui/{state,backend}.rs`, `ui/store/` | `src/store`, `src/api`, `src/lib/{runs,runSelectors,format,isolation}.ts` |
| ui-kit | `ui/{kit,theme}/`, fonts | `src/ui`, `src/styles`, `src/features/theme` |
| web | `sakuban-web`, the web page and its assets | new |
| shell | `ui/{shell,contents}/` | `src/features/{shell,contents}`, `src/App.tsx` |
| columns | `ui/columns/` | `src/features/columns` |
| document | `ui/document/` | `src/features/document`, `src/lib/sectionDraft.ts` |
| margin | `ui/margin/` | `src/features/margin` |
| compare | `ui/{compare,runs,incoming}/` | `src/features/{compare,runs,incoming}` |
| desktop | `sakuban-app`, `xtask`, `packaging/`, `.github/` | `src-tauri`, `scripts/{doctor,tla,test-run}.ts` |

The first eight start together. The views start when ui-store and ui-kit have committed their public functions. The lead merges, runs the whole suite and wires the seams.

## How a worker works

- **Signatures first.** Within the first few minutes, commit the public functions other packages need, with `todo!()` bodies where they are not done, and say so. Ported functions keep their names in snake case and their argument order.
- Work on your own branch `rune/<package>` in your own worktree. When you need another package, `git merge` its branch; all branches are in the same repository.
- Commit often, in small steps that compile. Nothing is pushed.
- No comments in code: names and tests carry it, and a decision that needs prose goes to `docs/adr/`. Write `forbid(unsafe_code)` wherever unsafe is not needed.
- Interaction phases are states in an enum, never a set of flags.
- Look Rune methods up in `docs/api-index.md` and `docs/kit-api-index.md` in the checkout; never guess.
- Before saying done: `cargo fmt --all --check`, `cargo clippy -p <crate> --all-targets`, `cargo test -p <crate>`, and for a view a picture of each scene looked at beside the old screen.

This Mac has 16 GB of memory and all workers share it. Build only your crate, never `--release`, never `--workspace`, and never start a second build beside your own. Tests are one binary per crate (`tests/all.rs` with modules) to keep linking cheap, take no fixed port, and leave no process or folder behind.

## Done

- `sakuban` opens a folder on macOS, edits it, starts a stand-in agent, follows the run, shows its diff, applies its code and accepts its proposals; the same checks pass on Linux.
- A bundle for macOS and packages for Linux come out of one command each and start.
- The browser editor opens, edits and saves a document in Chromium, Firefox and Safari, from a static folder.
- `.github/workflows` tests on both systems and builds every artefact on a tag.
- The old stack is gone, and the README, `spec/` and the decision records say what is true now.
- GPT-6.3-Astra has read every package, and what it found is fixed or answered.
