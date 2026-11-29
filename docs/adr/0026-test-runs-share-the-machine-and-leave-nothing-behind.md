# Test runs share the machine and leave nothing behind

Sakuban is built by several agents at once, each in its own worktree, each running the tests. Every Vitest run took nine of the machine's ten cores, so three agents asked for twenty-seven: three full runs at once took 975 s of CPU and 182 s, started 92 processes, loaded the machine past 40, and failed 34 to 35 tests each on deadlines the loaded machine could not meet. The runs also left their temporary folders behind, about eighteen thousand of them, 1.9 GB, because every test file made its own folders and relied on an exit handler that a stopped worker never runs. A test run now shares the machine and cleans up after itself (`scripts/test-run.ts`, `vite.config.ts`).

**Runs share the cores.** Each run writes its process id into `sakuban-test-runs` in the system's temporary folder when its configuration loads, counts the runs whose process is alive, forgets the others, and takes an equal share of every core but one, at least one worker. A run alone keeps nine; three get about nine, four and three, depending on when they start, because a share is fixed when a run starts. `SAKUBAN_TEST_WORKERS` or `--maxWorkers` sets the count outright.

**A run's temporary files live in one folder it removes.** The global setup makes `sakuban-run-<pid>-*` and points `TMPDIR`, `TMP` and `TEMP` at it before any worker starts, so every test, helper and child process puts its files there without knowing it, and the teardown removes the folder. A run that was killed cannot tear down, so each run first removes the folders of runs whose process has gone. The path without agent programs (ADR 0023's rule that tests never start the author's signed-in agents) is mirrored once per run in that folder, and a workspace template is built once per run, under a name hashed from its contents, by building it aside and renaming it into place, so workers that need the same one at the same moment share it.

**Pools are chosen by measurement.** Server tests run in worker threads: the same CPU as forked workers, less memory, and nothing to orphan when the run is killed. Client tests keep `vmThreads`, which shares one jsdom per worker: plain threads halved their peak memory but doubled their CPU (55 s to 113 s at four workers), and CPU is what the parallel agents ran short of. Instead a worker is replaced once it holds 300 MB (`vmMemoryLimit`), which cut the client tests' peak from 2.3 GB to 1.4 GB for 13% more CPU. Running Vitest on Bun's runtime was not adopted: `vmThreads` relies on Node's `vm` module, and `bun test` would mean leaving Vitest's projects, benchmarks and mocks.

**Tests wait for conditions, not for time.** A test that waited a fixed time for something to happen failed when the machine was busy. Tests now wait for the condition itself (a column mounted, measured and at rest, which a column shows in `data-align`; a process gone; a run followed again), and the default deadline is 60 s, so real work on a loaded machine is not cut short. The exhaustive merge check keeps its full bound and does half the work: it merges each pair once in each order and reads each side's diff once.

**An agent runs what its change touches first.** `bun run test:changed` runs only the test files that import a file changed since the last commit (a change to the merge reaches 91 of 183 files), and the full suite runs once before the work is handed back.

| Three full runs at once | Before | After |
| --- | --- | --- |
| CPU | 975 s | 705-761 s |
| Wall | 182 s | 155-179 s |
| Processes at most | 92 | 27-30 |
| Failed tests | 34-35 per run | 1 in one run, then 0 after the load fixes |

The higher of each pair of figures was measured while four stray busy loops held four cores. One run alone went from 43-50 s and 250-264 s of CPU to 38 s and 217 s. Even forced to nine workers each, three runs at once now pass. Fewer git processes help too: a server test run starts 6,234 of them instead of 8,710 (ADR 0010).
