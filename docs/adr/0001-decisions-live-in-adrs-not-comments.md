# Decisions live in ADRs, not in code comments

Code comments drift from the code, repeat what it already says, and let a workaround stand because a sentence explains it away. From 2026-11-20 the code carries no prose comments. A comment that recorded a real decision moved into an ADR in this folder. A comment that excused a workaround was deleted and the workaround filed as an issue. Everything else was deleted. `cargo xtask comments` (`xtask/src/comments.rs`) fails when it finds a comment in the source, style, page, package or script files, and `cargo xtask check` runs it. The first line of a script that names its interpreter is not a comment.

There is no allowance. While the first pass was under way a file could be held at the number of comments it had; every file has been clear since, so that is gone.

## Consequences

- A reason that used to be a comment goes into a name, a type, a test name, or an ADR here.
- A pull request that adds a comment fails the check until it is removed.
- Many of the ADRs that follow were written from the comments this pass removed.
