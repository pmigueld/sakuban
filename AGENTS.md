# Working on Sakuban

`SPEC.md` is Sakuban's living specification and the app's default sample document. Read its brief first: it explains the card format and how the file is organized. The cards under "Agent interfaces" and "Desktop shell" are the exact external contract.

## Keep SPEC.md in the same change as the code

Any change to behavior, commands, shortcuts, the file format, the agent studio or the build updates `SPEC.md` in the same commit:

- New or changed behavior goes into the card that owns it, or a new child card.
- Finished roadmap work gets `status="done"` and an outcome naming the files.
- Decisions worth keeping go into the card's log: `bun cli/sakuban.ts note <card-id> "..."`.

`src/test/features/livingSpec.test.ts` fails when the code has a CLI command, MCP tool, Tauri command, status or role the spec doesn't mention, or when the file isn't in canonical form. Edit the spec through the app or the CLI, or re-serialize it after hand edits (parse with `parseSpecMarkdown` and write `treeToMarkdown`), so the file stays canonical.

## Work through the spec

The repository's own spec works like any other Sakuban spec:

```sh
export SAKUBAN_SPEC=./SPEC.md SAKUBAN_AGENT=<your-name>
bun cli/sakuban.ts next --claim      # claim a ready card and print its context slice
bun cli/sakuban.ts done <id> --outcome "What changed, where, how it was verified"
```

Stay within the card you claimed; sibling cards may be in progress in other branches.

## Where things live

| Path | Contents |
|---|---|
| `src/lib/` | Core: parser, spec operations, structural edits and undo, slices, search, sync |
| `src/lib/studio/` | Agent studio: git worktrees, agent loop and tools, sessions |
| `src/features/` | UI features (shell, outliner, inspector, studio, workspace, settings, theme) |
| `src/machines/workspaceMachine.ts` | Editor state machine |
| `cli/` | `sakuban` CLI and MCP server |
| `src-tauri/` | Desktop shell (Rust) |

## Before you finish

```sh
bun run ci                     # type check, tests, web build, CLI bundle
cd src-tauri && cargo test     # when Rust changed
```

The agent studio tests create real git repositories in the system temp folder; they need `git` on the PATH.
