# What a run records, what it may change, and how it is continued

**Records.** Each run keeps its files in `.sakuban/runs/` (`crates/sakuban-engine/src/runs/store.rs`): the run itself, exactly what the agent was given, the full compiled context (a continuation diffs against it), the agent's raw standard output (kept so usage can be worked out again after a parser fix), its standard error, the normalised events, and the wrapper's exit file. The record changes in one step when a run ends. A run that never started stays `queued` while its changes are measured, so nothing can treat it as over, and delete it, before its ending is written down. When an ending cannot be written properly, the run is still marked as ended as a last resort: a record left saying `running` would look alive for ever.

**Snapshot.** A run starts from a commit of the author's specification as it is on disk, uncommitted text included, made without touching their index or files. Its diff is measured against that snapshot, so the diff holds only the agent's work.

**Branches.** Run branches live under `sakuban/`. A branch named `sakuban` makes every `sakuban/...` name impossible in git, so the next namespaces are `sakuban-runs/` and then `sakuban-run-`.

**Code and specification are kept apart.** What a run changed outside the specification is code. Applying it to the author's checkout is the only place Sakuban writes to the author's files outside the specification. It happens only when the author asks, and all of it applies or none does; the result is staged for review. What a run changed inside the specification is a set of proposals, one per section (ADR 0012), and is never applied with the code.

**Duration.** A run's duration runs from its agent's start to when its process ended. Sakuban's own work afterwards (committing, measuring, the check) is not part of it.

**Endings outside the model's work.** A usage limit, a refused sign-in, a provider failure, a machine interruption or a failed setup says nothing about the quality of the model's work. A tally of how a model's runs turn out leaves these out, and such a run can be resumed as it stands (the endings are `RunEndReason` in `crates/sakuban-core/src/types.rs`).

**Continuing and resuming.** The input of a continued or resumed run is never free text: it is a fixed note and, for a continuation, what changed in the specification since the parent run, part by part (`crates/sakuban-engine/src/runs/continuation.rs`). Reading the parts back tolerates the numeric tag suffix the compiler adds when the specification quotes one of its tags (ADR 0013), because that suffix can differ between two compiles. For a run that did not finish, the note says how it ended in one clause. Only the agent's own error text is quoted, and only for an agent error, where it is the one thing that says what went wrong.
