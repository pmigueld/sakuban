# How Sakuban calls git, and whose commits are whose

The specification's history is its git history: commits touching a chapter, the versions of one section, and checkpoints (`server/history.ts`). Sakuban keeps no history of its own.

**Every git call** (`server/git.ts`) runs non-interactively, in English so its errors can be recognised, and without optional locks, so reading status never takes the author's index lock. A child's standard input is always closed, so a hook or credential helper waiting on it cannot hang the server. Git often exits before reading anything; writing to its closed pipe then fails with `EPIPE`, and an unhandled stream error would take the server down, so a failed write is ignored and the exit code decides.

**The repository is read when it has changed, not on a clock.** Whether runs can start depends on the repository (there is one, it has a commit, no merge or rebase is under way), and the author may change any of that in a terminal. The page used to learn it once, when it opened. The watcher that scans the specification folder now also keeps a mark of the repository made from the file system alone: `HEAD`, the ref it names, `packed-refs`, the index and the files git leaves while an operation is under way (`repositoryMark` in `server/git.ts`). A tick compares the mark and asks git only when it, or a chapter, has changed, so an idle workspace runs no git at all. The first read says nothing on the event stream; later ones publish a `git` event when the answer differs.

- A tick never takes the run lock. Asking whether runs can start goes through the engine, which would otherwise try to take over a lock another server holds, checking that server's process each time and recovering its runs if it has gone. That happens when the workspace is opened (`GET /workspace`), on the first read if that came from a write, or when a run is acted on; never on a timer. In between, the answer stays that another server has the lock.
- The answer names its blocker (`RunBlocker`) beside the sentence for the author, so the interface can offer the right next step without reading the sentence.

**Writes take turns.** Sakuban's own git writes are serialised per repository, keyed by the shared git directory, so two runs starting at once never race for `index.lock`, `config.lock` or a ref lock. Work that must not overlap, such as git writes to one repository or changes to one specification folder, waits in a queue per key (`server/serial.ts`). It is a queue rather than a state machine, because all there is to know about it is who goes next.

**One question, one process.** A git process costs a few milliseconds of CPU here, and a busy run asked git the same things over and over: before this change a full server test run started 8,709 git processes, and most of them came from Sakuban asking for two or three answers in separate processes. Each answer below now comes from one call, and the answer must be the same in every state a repository can be in, which the property tests in `server/test/regressions/perf-server-git-calls.property.test.ts` keep honest by running the old commands beside the new one.

- `HEAD`'s commit and its branch come from `rev-parse HEAD^{commit} --abbrev-ref=loose HEAD`. `--abbrev-ref=loose` is the name `symbolic-ref --short` prints, including its shortening of refs outside `refs/heads/` and its choice between a tag and a branch of the same name; the option has existed since git 1.7.2. An unborn branch is the one state the pair cannot answer in one process, because `HEAD^{commit}` fails and rev-parse prints nothing after it, so that state falls back to `symbolic-ref --quiet --short HEAD`, as before. A detached HEAD prints `HEAD` and means no branch.
- A snapshot's commit, tree and starting branch come from `rev-parse HEAD^{commit} HEAD^{tree} --abbrev-ref=loose HEAD`. Peeling `HEAD` to its tree is the same tree as peeling the commit it just printed.
- The author's name and email come from `config -z --get-regexp '^user\.(name|email)$'`. The last value for each key is the one `config --get` printed, includes and `includeIf` are read by both, and key case is normalised by git. Presence is decided by trimming the value, so an empty or blank value still falls back to `Sakuban <sakuban@localhost>`.
- The repository's paths and its `HEAD`, branch and operation come from one `rev-parse` that lists `--is-inside-work-tree --show-toplevel --git-common-dir --absolute-git-dir --show-prefix` before `HEAD^{commit} --abbrev-ref=loose HEAD`. The path fields still print when `HEAD` does not resolve (an unborn branch), so the same call serves a repository without commits; only the branch needs the fallback above.
- Whether Sakuban's two namespace refs exist comes from `for-each-ref --format=%(refname) refs/heads/sakuban refs/heads/sakuban-runs`, filtered to exact matches. `for-each-ref` matches prefixes, and a branch named `sakuban/x` must not be read as the branch `sakuban`.
- `repositoryPaths` answers with the four paths alone, so an operation that never looks at `HEAD` (measuring a run, deleting a worktree, launching an agent) asks for nothing else. The paths it already knows are reused while the file-system mark of `knownPaths` still stands, so a cached answer costs no process at all.
- A worktree's `index.lock` is the index lock in the git directory that `repoInfo` already reported, so counting leftovers no longer asks `rev-parse --git-path index.lock`. `GIT_INDEX_FILE` is only set for the snapshot's own temporary index, never for the worktree.

What one call cannot collapse stays one process per real question: `status`, `diff`, `log`, `merge-base`, `ls-tree`, `cat-file --batch` (already batched), and the writes. Reading a repository from a cached path now costs one process (two on an unborn branch, where the fallback asks again), down from two or three.

The test fixture copies a workspace from a template made once per run. The copy's index used to be stale, so every workspace ran `update-index --refresh` once. The template now sets `core.checkStat=minimal` and the copy preserves timestamps, so the index matches the copied files and no process is needed; a file a test changes is still seen as changed, because its timestamp (or, inside the same second, the racy-entry check) no longer matches.

Measured on a ten-core Mac with `SAKUBAN_TEST_WORKERS=3`, back to back on one machine, one `--project server` run with the git shim that logs every launch, and one without it for CPU:

| | git processes | CPU (user+sys) | wall |
| --- | --- | --- | --- |
| before | 8,709 | 164 s | 73 s |
| after | 6,165 | 143 s | 67 s |

The after run includes the seven property tests added with this change, which build repositories and start about 670 git processes of their own; without them the run starts about 5,500. Most of what is left is the real work of measuring each run (`diff` twice, `log`, `merge-base`, `status`, `ls-tree` and one batched `cat-file`) and the tests' own fixtures.

**Two kinds of commit.**

- Commits that belong to Sakuban, such as what an agent left uncommitted in its worktree, use the author's git identity when one is configured and `Sakuban <sakuban@localhost>` otherwise, are never signed, run no hooks, and carry trailers. A commit the agent was killed in the middle of leaves a stale `index.lock`, which is removed first.
- A checkpoint is the author's own commit of the specification folder, and only of it. Their identity, hooks and signing settings apply. Untracked chapters are included, and anything else the author has staged stays staged and uncommitted.
