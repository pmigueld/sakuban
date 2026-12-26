# A run's life is one state machine, and the engine only carries out its effects

A run's record says only `queued`, `running` or how it ended. In between, the engine has to know more: whether the worktree is made, whether the run has a slot, whether setup is running, whether it was asked to stop, whether it is being finalised, whether its check is running. That is one state machine per run, an enum of phases moved by named events (`crates/sakuban-engine/src/runs/lifecycle.rs`), so there is one place to ask where a run is:

```
Preparing → Waiting ─→ SettingUp ─→ Starting → Running ──→ Finishing ─→ Checking ─→ Ended
                 └────────────────────┘           └→ Stopping ─┘    └──────────────┘
```

The machine decides and the engine does: an event gives the next phase and a list of effects, which the engine carries out (`crates/sakuban-engine/src/runs/desk.rs`). The machine itself never touches a process, git or the disk. An event that makes no sense in a phase, such as a cancel once the agent has exited or a second launch, is not handled there and so does nothing. Launching, following and finalising a run happen on threads of their own, and a failure there, even a panic while launching or following, is reported and ends the run, because a run whose failure got lost would never end.

A cancel that arrives while something is still being made or started is a state, not a flag: `Preparing` and `Starting` are each either `Going` or `Cancelling`, which holds the cancel until the run can end, or until there is a process to stop.

What a cancel means depends on the phase:

- `Preparing`: it waits for git to finish making the worktree, and for an isolated run's volume or sandbox (ADR 0019), so a run never ends, and so can never be deleted, while either is half made. The engine removes whatever was half made.
- `SettingUp` and `Checking`: it stops the command and waits for it to be gone, so a run never ends while something still writes into its worktree.
- `Starting`: there is no process to stop yet, so the cancel is kept for the moment there is one.
- `Finishing`: nothing changes. A run that finished by itself does not become a cancelled one.

A run counts against the limit on runs in progress from the moment it gets a slot until it has been finalised and checked. A run that ends without starting its agent holds a slot only while its setup command runs or its agent is being started.

An agent is only ever started through a run's lifecycle, and only for a run the author asked for while this program had the workspace open. A record found on disk cannot start one: a run with a process on record is picked up at `Running` or `Finishing`, from where no phase leads back to `Starting`, and a run that was still waiting when the last program stopped is recorded as interrupted, not started.
