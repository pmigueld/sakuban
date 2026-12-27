# The web editor edits a document on its own, without agents

`crates/sakuban-web` is the interface of ADR 0032 built for WebAssembly. It is a folder of static files that any web server can offer. It edits a specification and does nothing else.

**No agents, and nothing in their place.** Starting an agent from a page needs a program on the author's machine that listens for it, which is what ADR 0033 gave up. So the web editor has no runs, no history and no queue of outside changes. Its `Capabilities` say so, and views leave out what is not there rather than show it greyed out. A request for one answers `Unsupported`.

**Two places for a document.** In browsers that let a page open a folder, such as Chrome and Edge, it is a folder on the author's computer. In every browser it can be one document kept by the browser itself, in the site's private folder, or in its database where that cannot be written. The browser remembers which of the two it took. When that place cannot be opened later, the page says so and opens nothing, rather than showing an empty document from the other one. A new visitor whose browser refuses the private folder, as a private window does in Firefox and Safari, gets the database. Markdown files are brought in and saved out, so nothing is locked in there.

**The same promises as the app, as far as a page can keep them.**

- A write carries the hash of the text it was based on and is refused when the chapter has moved on (ADR 0011). The last look comes right before the write is finished, but a page cannot hold the file in between as ADR 0025 does, so what a program writes at that instant is overwritten.
- Tabs of the same site take turns to write, and tell each other what they changed.
- An open folder is looked at every four seconds while the page is visible, and when the author comes back to it, because not every browser tells a page about changes.
- A save cut off because the page was closed is kept in the browser and made when the document is opened again. If the chapter has changed since, the text becomes a chapter of its own beside it.

**What it costs.** What the browser keeps is only in that browser, and clearing the site's data deletes it; the editor says so when it opens such a document. The first visit loads the whole interface, typefaces included, as one program.
