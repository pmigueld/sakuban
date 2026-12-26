# The engine runs inside the app, and the app opens no port

Files, git and agents used to be the work of a server on the loopback address: a page talked to it over HTTP, and the desktop app ran it as a helper program. The engine is now a library, `crates/sakuban-engine`, in the same process as the window. A request is a Rust value (`Request` in `crates/sakuban-core/src/api.rs`), handed to a worker thread, and the answer comes back as one.

**Why.** Something that can start agents must not be reachable by a web page. A server needed a guard for that, with a token, a check of the host and origin, and a rule for every route (ADR 0002), and the app needed a secret to share with its helper (ADR 0015). Without a port there is nothing to guard. There is also no helper to start, watch and restart, and no version of it that differs from the app's.

**What still reaches the app.** One app runs for each settings folder. A second start hands its folder to the first and ends, through a socket file that only the author's account can reach, and on Linux through a name on the session bus as well. It can say "come forward" and "open this folder", and nothing else.

**Requests keep their order and their workspace.** At most eight are worked on at once. Chapter writes are made one at a time in the order they were asked for, and whatever is asked after a write waits for it, so an answer never shows the text from before it. Every opening of a folder has a number, and a request names the opening it belongs to. One that names an opening the app has left is refused, so a save can never land in the next workspace, however late it arrives. While another folder opens, the first one still answers (ADR 0038).

**What it costs.**

- Agents run from the app and nowhere else. A browser cannot start them or watch them (ADR 0034).
- The engine and the window share a process, so a fault in one could take the other along. The engine catches a panic in a request and answers with an error. Agents are kept out of this: each runs in a process of its own, started through the app's program with `--agent-wrapper`, and carries on when the app quits or dies (ADR 0005, ADR 0029).
- An app started from the Dock or a launcher has a bare environment. The app reads what the author's login shell would set, once, before the window opens, and passes it on to agents.
