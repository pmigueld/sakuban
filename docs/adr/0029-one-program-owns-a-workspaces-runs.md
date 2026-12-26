# One program owns a workspace's runs, and an agent starts only once it is on record

`<workspace>/.sakuban/server.lock` says who manages the runs. The Rust engine keeps the format and meaning of the TypeScript server, so the two can share a workspace and take over from each other.

**The file** is one JSON object: `pid`, `startTime` (what `ps -o lstart=` says of that process in the C locale and UTC, or null), `instance` (a UUID per opened engine) and `startedAt`. The owner is alive when the pid exists and its start time matches, in either the fixed wording or the system's own; a pid alone is trusted only when no start time was written.

**Taking it.** The file is written whole beside its place and linked into it, so nobody reads half a lock. A lock whose owner is gone is renamed aside and compared with what was judged dead; when it turns out to be someone else's fresh lock it is put back. Programs that take a dead owner's lock hold a system lock on the `.sakuban` folder while they do, which the old program does not know; against it only the link and the rename decide.

**Standing by.** A program that does not own the runs reads the records from disk and refuses every change. It tries to take the lock when a person asks for something, never on a passive refresh. The desktop app also looks every two seconds whether the owner is gone, and asks for the workspace again when it is, which takes the lock.

**Taking over.** Before the first request is answered, the new owner stops what is left of setup and check commands, undoes what a check changed, follows agents that are still running from the byte where the last owner stopped reading, and finalises those that ended. Requests that arrive meanwhile wait.

**Letting go.** Closing never stops an agent, but sees one to its end that was already asked to stop. It takes no new work, and waits for what cannot be left half done: the last owner's runs being picked up, a worktree or an isolated run's place being made, an agent being started, work being brought out, a run being continued, removed or deleted, and a setup or check command being stopped and its changes undone. Only then is the lock removed. This can take the grace period and more, so an interface closes the engine off its own thread.

**Starting.** The wrapper that runs an agent gets a pipe, whose number is in `SAKUBAN_GO`. It starts the agent when a byte arrives, which the engine sends after the pid is on record. When the pipe closes without one, the program died in between: the wrapper records that and starts nothing. Without this, an agent could work on in a worktree whose run says that it never started. The old program has that gap; a wrapper without the variable starts at once. Setup and check commands wait for the same word between fork and exec. An agent or command whose process cannot be put on record is not started.
