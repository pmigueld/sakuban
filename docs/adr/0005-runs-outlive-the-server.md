# Runs outlive the program that started them

A Sakuban restart must never stop a run. Each agent is started detached, as the leader of its own process group, through a small wrapper that records how it ended in `<id>.exit.json`. The wrapper is the `sakuban` program itself, started with `--agent-wrapper` as its first argument (`crates/sakuban-engine/src/runs/wrapper.rs`). The agent's input comes from a file and its output goes to files, which the engine tails (`crates/sakuban-engine/src/runs/follow.rs`). When a workspace is opened again, a run whose process is still alive is followed again, and one whose process is gone is finalised. The wrapper writes down when the agent ended even when Sakuban was not running. A process killed together with its wrapper leaves no such note, so its last output time stands in.

A process id can be handed to a new process once the old one is gone, so a pid alone never identifies a run's process:

- Each process's start time is kept as `ps -o lstart=` prints it. `ps` words that time in the caller's language and time zone, so both are fixed when asking. A Sakuban started from another shell must read the same text.
- After a restart there is no child handle, only a pid. The start time is compared once, when the run is picked up, because it costs a `ps`. From then on the system's own mark of when the process started (`proc_pidinfo` on macOS, `/proc/<pid>/stat` on Linux) is compared at every look, which starts no process (`crates/sakuban-engine/src/runs/processes.rs`).
- Signals go to the process group, never to the bare pid. A kill that comes after the grace period checks again that the group is still the run's. Whatever the agent left running in its group, such as a dev server or a watcher, is stopped with it, but only for a group known to be ours.

A record that still says `queued` but has a process record was written just before a program died, between the two writes. Its wrapper did start, and its agent may have (ADR 0029), so it is picked up as running and ended by what the wrapper wrote down, never recorded as never started under a live agent.

One program manages the runs of a workspace at a time, through a lock file (ADR 0029). A program that takes over picks up what the last one left, and every request that arrives meanwhile waits for that, so nothing acts on runs that are only half picked up.

Closing Sakuban stops following runs but not the agents; the next program picks them up. Setup and check commands do not outlive it: they stop when it closes (see ADR 0007). It lets the workspace go only once those commands are gone, and once any isolated run's place still being made, launched, collected or removed is settled (ADR 0019), so the next program never tidies a worktree, a volume or a sandbox something is still writing in, and never collects from a place this one is still using. Timers for a pending kill never keep Sakuban open by themselves.
