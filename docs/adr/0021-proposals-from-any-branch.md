# Withdrawn on 2026-11-29: any local branch's specification edits are offered as proposals, without checking anything out

The review of other branches' proposals, and the Ledger that held it, were removed on 2026-11-29, until a later overhaul of the agentic workflow. None of it is built now. The decision below is kept as it stood.

## What was decided

An agent in a chat harness, or a person, works on a branch of its own. Any local branch other than the author's own and the runs' that changed the specification is reviewed the way a run's proposals are (ADR 0012): its specification files from where it left the author's current commit (their merge base) to its tip, offered a section at a time against the author's text as it is now (`server/branches.ts`). Nothing is checked out and nothing on the branch or in the author's checkout changes. A run's own branch is reviewed through its run.

- **Decisions are the author's.** They are kept in the author's own Sakuban folder, by branch, never in the workspace, because a branch name can come from anyone's repository and a decision is the author's alone. They are held in a `Map`, so a branch named `__proto__` is an ordinary key, and reading, changing and writing them take turns.
- **A branch name never becomes an option.** A name from a request is checked the way git checks one, and every command afterwards addresses it as `refs/heads/<name>`, which can never parse as an option.
- **It is document work.** The routes answer the same whether the server runs agents or only reads runs (ADR 0022).
