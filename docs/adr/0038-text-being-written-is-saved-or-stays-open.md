# Text being written is saved or stays open, whatever ends the editing

A draft is the one thing in Sakuban that is nowhere on disk. So nothing but the author discards it. Whatever else ends an edit either saves the text first or leaves it on the screen.

**Leaving.**

- Quitting saves the open editor and waits until every change is on disk. When the text cannot be saved, the app asks: keep writing, or quit without it (`crates/sakuban-app/src/leaving.rs`).
- Opening another folder waits in the same way. When the text cannot be saved, the folder stays open and the editor says why. The author can go on writing while the other folder opens, so the first folder answers until the interface asks the second one for something (`crates/sakuban-app/src/folders.rs`).
- When the system ends the session, or a program sends `SIGTERM`, `SIGINT` or `SIGHUP`, nobody can be asked. The app saves at once and waits at most three seconds. Text that cannot be saved is kept in `~/.sakuban/state/<workspace>/drafts/`, readable only by the author, and offered the next time the workspace opens (`crates/sakuban-app/src/drafts.rs`, `crates/sakuban-ui/src/store/kept_draft.rs`). It goes back to its place only if that is exactly as it was. Otherwise it is shown above the document, because saving it there would undo what changed since. The same signal a second time ends it without waiting.
- A browser gives a page no time to save. The web editor has it ask before the page is closed, and keeps a save that was cut off (ADR 0034).

**The place is gone.** Another program can delete the section or the chapter that is being edited. An editor in which nothing was changed closes. One with changed text stays open above whatever is shown, says why its place is gone, and offers to save the text as a chapter of its own (`crates/sakuban-ui/src/document/orphan.rs`). When the place comes back, the editor goes back to it. Writing the text into the nearest other section would be a guess, and the author might not notice it.

**What it costs.** Quitting and opening another folder write a chapter the author had not said to save. No copy is kept on disk while the author types, so unsaved text is lost when the app is killed and when the machine stops.
