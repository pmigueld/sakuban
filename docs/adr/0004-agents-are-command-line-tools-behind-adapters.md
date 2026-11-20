# Agents are command-line tools behind adapters that declare what they can do

Sakuban drives agent CLIs the author already has signed in and never calls a model API. Each agent is one adapter (`server/agents/`) that says how it is found and started, how its output is read, and what it can do: resume a session, take a session id from Sakuban, report usage, and keep its own session record to read back. The engine asks the adapter these questions and never which agent it is, and capabilities are never inferred from a name. Adding an agent means adding an adapter.

How agents are launched (`server/agents.ts`, `server/agents/*.ts`):

- Arguments are always separate argv elements. There is never a shell, and placeholders are substituted inside an element only.
- The context goes in on standard input, for Claude Code and opencode alike. As an argument it would be capped by the operating system (about 128 KB for one argument on Linux) and readable in the process list.
- The environment is the author's own, minus the markers a parent Claude Code session sets, which would make the agent think it is nested in another session or inherit its effort. `PWD` is set to the run's folder: some agents, opencode among them, trust `PWD` over their real working directory and would otherwise work, and commit, in the folder Sakuban was started from.
- A session id that came from an agent's output is validated before it goes back onto a command line.

Per agent:

- Claude Code takes a session id from Sakuban and reports usage in its own result, so nothing is read back.
- opencode reports the session it made, runs a private `--standalone` server per run so parallel runs never share one, and drops the final step's usage from standard output. After it exits its own session record (`opencode session export`) is read back for the final counts. `opencode models` is slow, so its list is cached per executable.
- A custom agent declares no capability, whatever parser it names. One that prints opencode's format is still never run a second time with opencode's arguments, never read back, and never continued in a session.
