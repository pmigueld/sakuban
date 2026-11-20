# Decisions live in ADRs, not in code comments

Code comments drift from the code, repeat what it already says, and let a workaround stand because a sentence explains it away. From 2026-11-20 the code carries no prose comments. A comment that recorded a real decision moved into an ADR in this folder. A comment that excused a workaround was deleted and the workaround filed as an issue. Everything else was deleted. `bun run lint` runs `scripts/comments.mjs`, which fails when any file has more comment lines than `scripts/comment-ratchet.json` allows. The ratchet only tightens. Directives the tools act on (`@vitest-environment`, `@ts-expect-error`, `/// <reference`) are not prose and are allowed.

The first pass was stacked on pull request #14 and cleared its files too. It left the comments in the three files that only the parked draft #10 changes (`server/runs/store.ts`, `server/test/engine.test.ts`, `server/test/fixtures/fake-agent.mjs`), so that draft does not gain conflicts. The ratchet holds those files at their current counts until `/delete-comment` is run on them.

## Consequences

- A reason that used to be a comment goes into a name, a type, a test name, or an ADR here.
- New files start with an allowance of zero, so a pull request that adds comments fails the lint until they are removed.
- Many of the ADRs that follow were written from the comments this pass removed. They describe the code as it stood on 2026-11-20.
