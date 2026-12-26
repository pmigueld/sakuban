# What a run may destroy is noted privately and checked first

A run removes worktrees, branches, containers and volumes, resets a worktree after a check, and commits what an agent left. Its record is in the workspace, where an agent or a repository can write, and a worktree is a folder like any other, in which the author may work too. So neither the record nor the path decides what Sakuban may touch.

**The marker** (`<id>.run` in the author's folder, `crates/sakuban-engine/src/runs/origin.rs`) is written before the thing it names is made. It holds the run that owns the worktree, the run this one continues, the repository, branch, worktree, base commit and place, every commit Sakuban has seen the branch at, the result, and how far the run got: waiting, begun, or being checked and from which commit. A record that disagrees on what never changes is ignored. Place and result are taken from the marker. A continuation copies the owner, so it can still clear up when the run that made the worktree is gone.

**Checked first** (`runs/checkout.rs`). Right before the act, under the lock of the repository, the folder must be a real one, a worktree of that repository at that path, with that branch checked out. Otherwise nothing happens and the author reads what is there instead.

- Leftovers are committed on the run's own branch only, and an `index.lock` is left where it is. The result is always what is on that branch. What could not be committed is noted in the run's record (`leftovers`) with the reason, and shown with the run.
- A check is undone from the commit in the marker. A `HEAD` that the check detached on the way is put back, unless the branch is checked out somewhere else by then or was moved by a commit this worktree never stood at; another branch is left alone.
- Git removes the worktree, and is only forced to when the run itself is deleted or a repository inside it was looked into. Its refusal is final; only what Git began to delete is deleted to the end.
- A branch goes only if its tip is known from the run, or another branch, tag or remote has its commits.

**What is saved nowhere else stays** (`runs/unsaved.rs`). Removing a worktree promises that the branch keeps the work. So what is uncommitted is committed on the run's branch first, under the same lock, and the run names the commit. When that fails, or another branch or none is checked out, nothing is removed, and the author reads which files would be lost and why. A repository made inside the worktree is a link to git and no more, so it counts as saved only when it is clean and a remote of its own has its commits. Work still in a container or sandbox that could not be brought out holds the removal up as well. There is no way to force it: the author cleans the folder up and asks again. Files git ignores are not looked at. Deleting the run is the way to be rid of all of it, and asks in those words.

**One hold at a time.** Continuing, removing, deleting and bringing out each hold every run that shares the worktree, in the thread that owns the runs, from the first check to the record of the end. Closing waits for them.

**Files in `.sakuban`** are opened from their folder without following links and without waiting (`moves::Folder`, `runs/files.rs`). How an agent ended is recorded in the author's folder and believed only once its process is gone.

**Markers of earlier versions** are empty. Their name proves that the run was made here, and so that a worktree, branch and place named after that very run are its own. Such runs open, are continued and are removed. One that worked in another run's worktree proves nothing about it: it can be continued, but Sakuban removes nothing with it and says which run to remove, or which commands to run. It is never hidden, not even when the other run has a full marker: the old program leaves an empty one when it continues a run of this one, and its agent may still be at work. So it is listed, followed, and counted among the runs that hold the worktree.

**What it costs.** An agent that switches to a branch of its own, or a killed one that leaves an `index.lock`, ends with work that is not in its result; the run says so. Tests make the races happen with stand-in agents and places, and with one named step in `RunOptions`.
