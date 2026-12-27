# The interface is drawn by Rune, and one view tree serves the desktop and the web

The interface was a React page in a web view, with a server behind it. It is now one Rust crate, `crates/sakuban-ui`, drawn by [Rune](https://github.com/anomalyco/rune), a toolkit that draws every part of a window itself. The desktop app and the web editor (ADR 0034) show the same views.

**How it is one tree.** The state is one value, `AppState`, and a function from it describes the whole window. The crate reads no file, starts no process and opens no connection. It asks for everything through the `Backend` trait (`src/backend.rs`), and answers and events come back through one queue. The app implements the trait with the engine, the browser with its own storage, the tests with a stand-in. What a backend cannot do is said once, in `Capabilities`; views ask that, never which system they are on.

**Why.** The document model, the requests and the views are one language with one set of types, and the compiler finds where they disagree. No web engine is under the interface, so a document has nothing to run a script in, whatever is in it. An interaction with phases, such as a drag, an open edit or the first load, is an enum with one function that takes an event, so a test can walk all of its states (ADR 0023). The whole window runs without a screen: a test clicks, types, and reads the state, the requests and the accessibility tree.

**What it costs.**

- Nothing is given by a browser any more. Menus, scroll bars, popovers, tooltips, the caret in a text field and the typefaces are Rune's or ours, and their faults are ours to find.
- The browser's own search does not find text in the web editor, because the page is a drawing. The interface has a search of its own.
- On Linux the menu is offered to the desktop's global menu. Where the desktop has none, the app has no menu bar, and the header has a Files button to open another folder with (`shell/top_bar.rs`).
- Rune is young and has no release (ADR 0035). A fault in it has to be worked around here until a commit without it is taken, as in ADR 0030.
- Rust takes longer to build than a page takes to reload.

`sakuban --snap <file> --scene <name>` draws one of the scenes that `--list-scenes` names to a picture, for a person to look at. No test compares pictures (ADR 0037).
