# Runs outlive the server that started them

A Sakuban restart must never stop a run. Each agent is started detached, as the leader of its own process group, through a small wrapper (`server/runs/wrapper-core.mjs`) that records how it ended in `<id>.exit.json`. Its input comes from a file and its output goes to files, which the engine tails (`server/runs/engine.ts`). On startup, a run whose process is still alive is followed again, and one whose process is gone is finalised. The wrapper writes down when the agent ended even when no server was watching. A process killed together with its wrapper leaves no such note, so its last output time stands in.

A process id can be handed to a new process once the old one is gone, so a pid alone never identifies a run's process:

- Each process's start time is kept as `ps -o lstart=` prints it. `ps` words that time in the caller's language and time zone, so both are fixed when asking. A server started from another shell must read the same text.
- After a restart there is no child handle, only a pid, so the start time is checked again every few seconds. Each check costs a `ps`, which is why it is not done on every tick.
- Signals go to the process group, never to the bare pid. A kill that comes after the grace period checks again that the group is still the run's. Whatever the agent left running in its group, such as a dev server or a watcher, is stopped with it, but only for a group known to be ours.

A record that still says `queued` but has a process record was written just before a server stopped, between the two writes. Its agent did start, so it is picked up as running, never recorded as never started under a live agent.

One server manages the runs of a workspace at a time, through a lock file. A server that takes over picks up what the last one left, and every request that arrives meanwhile waits for that, so nothing acts on runs that are only half picked up.

Stopping the server stops following runs but not the agents; the next server picks them up. Setup and check commands are not detached: they stop with the server (see ADR 0007). The server lets the workspace go only once those commands are gone, and once any isolated run's place still being made, launched, collected or removed is settled (ADR 0019), so the next server never tidies a worktree, a volume or a sandbox something is still writing in, and never collects from a place this one is still using. Timers for a pending kill never keep the server alive by themselves.
