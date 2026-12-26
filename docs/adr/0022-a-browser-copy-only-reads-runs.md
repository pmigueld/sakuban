# A browser copy only reads runs; agents run from the desktop app

*Replaced by ADR 0034: a browser copy is an editor alone and shows no runs. That one program manages a workspace's runs stands (ADR 0029).*

A server either runs agents or only reads runs. `sakuban` in a browser serves the document, its history and the record of runs, but starts, stops and changes no run. `--runs`, or development mode (`--dev`), makes a browser copy run agents as well, and the desktop app's helper always does. Falling back to development mode when no build exists is about serving the source, not about running agents, so it does not turn running on.

- **A reading server never takes up the workspace's runs.** It neither starts, follows nor changes one, and refuses every request that would (`READ_ONLY_REASON`). Since only one server manages a workspace's runs at a time (ADR 0005), a reading copy beside the desktop app shows what the app is doing.
- **The interface offers nothing a reading server would refuse.** It is told the run mode by the server, and until it is told, it treats the server as reading only. The mode is a fact from the server, not a phase of an interaction, so it is store state rather than a statechart.
- **Reviewing a run's proposals is document work** and stays available in either mode.
