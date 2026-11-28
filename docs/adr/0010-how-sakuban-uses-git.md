# How Sakuban calls git, and whose commits are whose

The specification's history is its git history: commits touching a chapter, the versions of one section, and checkpoints (`server/history.ts`). Sakuban keeps no history of its own.

**Every git call** (`server/git.ts`) runs non-interactively, in English so its errors can be recognised, and without optional locks, so reading status never takes the author's index lock. A child's standard input is always closed, so a hook or credential helper waiting on it cannot hang the server. Git often exits before reading anything; writing to its closed pipe then fails with `EPIPE`, and an unhandled stream error would take the server down, so a failed write is ignored and the exit code decides.

**The repository is read when it has changed, not on a clock.** Whether runs can start depends on the repository (there is one, it has a commit, no merge or rebase is under way), and the author may change any of that in a terminal. The page used to learn it once, when it opened. The watcher that scans the specification folder now also keeps a mark of the repository made from the file system alone: `HEAD`, the ref it names, `packed-refs`, the index and the files git leaves while an operation is under way (`repositoryMark` in `server/git.ts`). A tick compares the mark and asks git only when it, or a chapter, has changed, so an idle workspace runs no git at all. The first read says nothing on the event stream; later ones publish a `git` event when the answer differs.

- A tick never takes the run lock. Asking whether runs can start goes through the engine, which would otherwise try to take over a lock another server holds, checking that server's process each time and recovering its runs if it has gone. That happens when the workspace is opened (`GET /workspace`), on the first read if that came from a write, or when a run is acted on; never on a timer. In between, the answer stays that another server has the lock.
- The answer names its blocker (`RunBlocker`) beside the sentence for the author, so the interface can offer the right next step without reading the sentence.

**Writes take turns.** Sakuban's own git writes are serialised per repository, keyed by the shared git directory, so two runs starting at once never race for `index.lock`, `config.lock` or a ref lock. Work that must not overlap, such as git writes to one repository or changes to one specification folder, waits in a queue per key (`server/serial.ts`). It is a queue rather than a state machine, because all there is to know about it is who goes next.

**Two kinds of commit.**

- Commits that belong to Sakuban, such as what an agent left uncommitted in its worktree, use the author's git identity when one is configured and `Sakuban <sakuban@localhost>` otherwise, are never signed, run no hooks, and carry trailers. A commit the agent was killed in the middle of leaves a stale `index.lock`, which is removed first.
- A checkpoint is the author's own commit of the specification folder, and only of it. Their identity, hooks and signing settings apply. Untracked chapters are included, and anything else the author has staged stays staged and uncommitted.
