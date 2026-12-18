# Agents are command-line tools behind adapters that declare what they can do

Sakuban drives agent CLIs the author already has signed in and never calls a model API. Each agent is one adapter (`server/agents/`) that says how it is found and started, how its output is read, and what it can do: resume a session, take a session id from Sakuban, report usage, keep its own session record to read back, and which isolation modes its runs can use (ADR 0019). The engine asks the adapter these questions and never which agent it is, and capabilities are never inferred from a name. Adding an agent means adding an adapter.

How agents are launched (`server/agents.ts`, `server/agents/*.ts`):

- Arguments are always separate argv elements. There is never a shell, and placeholders are substituted inside an element only.
- The context goes in on standard input, for Claude Code and opencode alike. As an argument it would be capped by the operating system (about 128 KB for one argument on Linux) and readable in the process list.
- The environment is the author's own, minus the markers a parent Claude Code session sets, which would make the agent think it is nested in another session or inherit its effort. `PWD` is set to the run's folder: some agents, opencode among them, trust `PWD` over their real working directory and would otherwise work, and commit, in the folder Sakuban was started from.
- A session id that came from an agent's output is validated before it goes back onto a command line.
- An agent whose runs cannot get the isolation the author set is shown as unavailable, and its runs are refused, never started without their boundary.
- Claude Code in a sandbox is started with `--strict-mcp-config`: there its sign-in brings the account's connectors along and the sandbox adds a gateway of its own, and neither is part of the specification.

Per agent:

- Claude Code takes a session id from Sakuban and reports usage in its own result, so nothing is read back.
- Codex reports its thread id. Its output counts the whole thread even when a run continues one, so Sakuban reads the session file after the run to count only what it used. Models come from the bundled catalogue (`codex debug models --bundled`), never over the network. Sakuban removes `CODEX_THREAD_ID`, `CODEX_SESSION_ID`, `CODEX_SANDBOX` and `CODEX_SANDBOX_NETWORK_DISABLED` from the environment so a run does not inherit a parent Codex session's markers.
- opencode reports the session it made, runs a private `--standalone` server per run so parallel runs never share one, and drops the final step's usage from standard output. After it exits its own session record (`opencode session export`) is read back for the final counts. `opencode models` is slow, so its list is cached per executable.
- Pi (`pi --mode json`) takes a session id from Sakuban and reports usage as it goes, so nothing is read back. The switches that would let the folder it runs in load its own extensions, skills, prompt templates or instruction files are off, and its tools are an allowlist (`read,bash,edit,write`): a workspace must never change what a run executes or what the model is told. The extension that sends its tools into a container is named explicitly, so it still loads under `--no-extensions`. Listing models runs Pi with the same switches and is cached per executable, because it loads model catalogs; a failed or empty listing is not cached, or a sign-in or a moment's trouble would hide every model for ten minutes. Pi's own warning about how a Claude subscription is billed through it is shown beside the agent, found with `pi auth check --no-refresh`, because asking how a sign-in is billed must not refresh the credential or touch the network.
- A custom agent declares no capability, whatever parser it names. One that prints opencode's format is still never run a second time with opencode's arguments, never read back, and never continued in a session.
