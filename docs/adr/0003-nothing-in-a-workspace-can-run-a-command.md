# Nothing in a workspace can run a command or vouch for a run

A workspace can be somebody else's repository. Opening it must not change what a click on "Run" executes, and files it ships must not pass for Sakuban's own records. So everything executable, and everything that says which runs this machine made, comes from the author's own Sakuban folder (`~/.sakuban` unless `SAKUBAN_HOME` is set) and never from the workspace (`server/context.ts`):

- How each agent is started, and the workspace's setup and check commands, are read only from the author's `config.json`. A command is a program and its arguments, never a shell line.
- `sakuban.config.json` in the workspace names the specification folder and nothing that can run.
- Run worktrees live outside the workspace, in the folder the author's settings name (by default `worktrees/` in the author's Sakuban folder).
- Run records sit in `.sakuban/` inside the workspace, but two things are kept in the author's state folder instead, where a repository cannot put them: `<id>.run`, which marks a run this machine created, and `<id>.proc.json`, its process id, start time and read offsets (`server/runs/store.ts`). A record without its `.run` marker is never read.
- Every field of a loaded record that later reaches the file system, git or a process is checked before use: its worktree is the one made for it under the worktree folder, its branch is a run branch, its commits are commit ids and not options (`recordProblem`). A loaded record can then be used like one just written.
