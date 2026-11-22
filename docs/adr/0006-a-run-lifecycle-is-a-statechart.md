# A run's life in the server is a statechart, and the engine only carries out its effects

A run's record says only `queued`, `running` or how it ended. In between, the engine has to know more: whether the worktree is made, whether the run has a slot, whether setup is running, whether it was asked to stop, whether it is being finalised, whether its check is running. That is one XState machine per run (`server/runs/lifecycle.ts`), so there is one place to ask where a run is:

```
preparing → waiting ─→ settingUp ─→ starting → running ──→ finishing ─→ checking ─→ ended
                 └────────────────────┘           └→ stopping ─┘    └──────────────┘
```

The machine decides and the engine does: everything that touches a process, git or the disk is an action or an actor the engine provides. An event that makes no sense in a phase, such as a cancel once the agent has exited or a second launch, is not handled there and so does nothing. Effects run through `attempt`, which reports a failure instead of throwing it, because an error thrown out of a lifecycle would stop it and its run would never end.

A cancel that arrives while something is still being made or started is a state, not a flag: `preparing.making` and `starting.launching` each have a `cancelling` sibling that holds it until the run can end, or until there is a process to stop.

What a cancel means depends on the phase:

- `preparing`: it waits for git to finish making the worktree, and for an isolated run's volume or sandbox (ADR 0019), so a run never ends, and so can never be deleted, while either is half made. The engine removes whatever was half made.
- `settingUp` and `checking`: it stops the command and waits for it to be gone, so a run never ends while something still writes into its worktree.
- `starting`: there is no process to stop yet, so the cancel is kept for the moment there is one.
- `finishing`: nothing changes. A run that finished by itself does not become a cancelled one.

A run counts against the limit on runs in progress from the moment it gets a slot until it has been finalised and checked. A run that ends without starting its agent holds a slot only while its setup command runs.

A run is only ever started through its lifecycle, and a lifecycle only begins for a run the author asked for while this server was up. A record found on disk cannot start an agent: a run that was still waiting when the last server stopped is recorded as interrupted, not started.
