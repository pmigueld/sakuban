---
name: delete-comment
description: Sort every code comment in a scope into tautology, stale, excuse or decision record, act on each, delete them, and tighten the comment ratchet.
disable-model-invocation: true
argument-hint: "[files or folders; default: every file that has comments]"
---

# Delete comments

The code carries no prose comments (ADR `docs/adr/0001-decisions-live-in-adrs-not-comments.md`). `scripts/comments.mjs` finds them with a real parser, and `bun run lint` fails on any file with more comment lines than `scripts/comment-ratchet.json` allows (none, unless a file is listed there). This skill clears a scope and tightens the ratchet. Directives the tools act on (`DIRECTIVES` in `scripts/comments.mjs`) are not comments and stay.

## 1. Fix the scope

The scope is the paths in the arguments, or else every file that has comments: the files `node scripts/comments.mjs --list` names, which include those `bun run lint` reports and those the ratchet holds. Leave out files that an open pull request changes (`gh pr list --state open`, then `gh pr view <n> --json files`), so this pass does not conflict with them; the ratchet keeps holding those. Include them anyway only if the user asks.

Done when you have the final file list and know which files were left out and why.

## 2. List

```sh
node scripts/comments.mjs --list <files>
```

Read each comment together with the code it sits on. A run of `//` lines is one comment.

## 3. Categorise every comment

Give each comment exactly one category:

- **Tautology**: says what the code already shows, through its names, types, signature or body, or code one jump away.
- **Stale**: describes code, behaviour or history that is no longer true or no longer relevant: a removed function, an old design, "found in review", "used to", a rule for screens that no longer exist.
- **Excuse**: lets a workaround stand by explaining it away: a swallowed error, a sleep or zero-delay timer that hopes for an ordering, a fallback for data older versions wrote, code that depends on a library's unmount or event order, a class "kept for now".
- **Decision record**: an important, non-obvious decision a reasonable reader would undo by mistake: a security boundary, a constraint of an outside tool or platform, a protocol fact, a trade-off between real alternatives.

When unsure between tautology and decision record, ask whether someone "cleaning up" the code would break something. If yes, it is a decision record.

Keep the categories in a scratch table (`path:line`, category, the ADR or issue it goes to). Done when every listed comment has a row.

## 4. Act on each category

- **Decision record**: search `docs/adr/` for an ADR on the same topic first, and extend it. Otherwise add `docs/adr/NNNN-slug.md`, numbered one above the highest. Format: a title that states the decision, a short paragraph of context, decision and reason, then bullets for the specific rules, each naming the file it governs. Done when the substance of every decision-record comment is in an ADR.
- **Excuse**: file one GitHub issue per workaround, grouping comments that excuse the same kind of workaround. Search open issues first (`gh issue list --search`) and add to a matching one. Each issue names every `path:line`, says what the comment excused, and says what a fix would look like. Done when every excuse comment has its issue.
- **Tautology and stale**: no record. If deleting one leaves a magic number or a vague name, give the value a named constant or the name a better word in the same change. If a stale comment guarded dead code, delete the dead code too.

## 5. Delete and tighten

```sh
node scripts/comments.mjs --strip <files>
bun run lint:comments --update
```

Read `git diff` for every file. JSX comments go with their braces and empty blocks close up; check that nothing else moved.

## 6. Verify

```sh
bun run lint
bun run test
```

If anything under `src-tauri/` changed, also run `bun run test:desktop`. Its build needs the helper at `src-tauri/binaries/sakuban-helper-<target triple>`: build it with `bun run desktop:helper`, or put an empty executable file there for the test run and delete it afterwards.

Done when all of them pass.

## 7. Report

Report the count in each category, the ADRs added or extended, the issues filed with their links, the lines removed (`git diff --shortstat`), and what remains (`node scripts/comments.mjs --count`).
