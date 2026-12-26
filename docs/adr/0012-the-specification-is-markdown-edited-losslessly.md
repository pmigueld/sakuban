# The specification is plain markdown, parsed and edited without losing a byte

`crates/sakuban-core` is the contract shared by the engine, the interface and the web editor. It is platform-neutral: nothing in it reads a file, starts a program or draws, and it is built for the desktop and for WebAssembly alike.

**Lossless.** A chapter is parsed without changing a byte of it, and sections keep line ranges into the original text (`crates/sakuban-core/src/parse.rs`). Every edit is a splice of that text (`crates/sakuban-core/src/edit.rs`), so bytes outside the edited range are never touched and a chapter opened and saved without changes is identical on disk.

**Edits that cannot quietly damage a chapter.**

- When a section without a marker gets a new title, a marker with its old id is stamped, so links and run records that point at it keep working.
- A section added from the interface is the exception. It is written with a placeholder title (`NEW_SECTION_TITLE`) and no marker, and nothing points at it yet, so stamping its old id would keep `new-section` in the file for good. Its first real title gives it its id; a marker is written only when another section already holds that id. Naming one placeholder renumbers the others in the chapter, and that renumbering is not counted as damage to them.
- A child is never added under a sixth-level heading. The edit answers `HeadingDepthError` instead of writing a sibling, and the interface shows its message.
- An edit to one section is checked against the rest of the chapter: an unclosed code fence or comment in the new text would swallow the headings after it, and such an edit is refused.
- Moving a section moves its lines verbatim, markers and ids included, and shifts every heading in the moved subtree by the same amount so the subtree keeps its shape. The result is parsed again before it is returned. If the section did not land where the plan said, or any other section changed parent or level, the move is refused rather than written.

**Format rules.**

- Lines inside a fenced code block or a multi-line HTML comment are not prose. Headings and links there are ignored, which is how an author comments a section out. An unclosed fence or comment runs to the end of the chapter.
- A link that could mean more than one section is reported as ambiguous and never resolved by guessing.
- A fragment is matched by section id first, then by heading text, so `[[file#Heading Text]]`, the form Obsidian writes, also resolves.
- A stored ref that no longer resolves falls back to the only section anywhere with the same id. That is what a ref becomes after its chapter is renamed or its section moved. A derived id is not an identity and is never used this way.
- When a chapter is renamed, a link keeps the author's way of naming it (full key, file name, or name without its number, with or without `.md`), unless that would now point at another chapter; then the full key is used.

**Hashes.** Content hashes and context revisions use a fast, synchronous, non-cryptographic 64-bit hash (cyrb53 family) over UTF-16 code units, so it gives the same result on every platform, and the same as every hash already written into a run's record (`crates/sakuban-core/src/hash.rs`). It is for change detection only.

**Proposals.** A run may edit specification files in its worktree. Comparing each file as the run started and as it left it gives the sections it changed, added and removed (`crates/sakuban-core/src/proposals.rs`). A proposal carries three texts: the section as the run started from (its base), the author's text as it is now, and the run's proposed text. That is what lets a run keep the version it started from while the author keeps editing, and it is what accepting is decided against.

- When the author has not changed the section since the run started, accepting writes the run's text, as before.
- When the author has changed it, accepting merges the two sets of edits line by line over the base (`crates/sakuban-core/src/merge.rs`, a three-way diff3). Changes that do not touch the same base lines are all kept, with the author's edits in their place and the run's merged around them. The card previews the merged text and says the author's edits are kept.
- Lines both sides changed, or insertions both made at the same point with different text, are conflicts. Each is shown with the author's text and the run's, and the author chooses yours, the run's or both for it. Accepting is possible only once every overlapping part has a choice, and the result is parsed and checked for structural damage like any other edit.
- A removal is not a merge. When a run removes a section or a chapter the author has edited since it started, the author is asked before those edits are removed; without that agreement the removal is refused.

Every source of proposals goes through the same acceptance path (`apply_proposal` in `crates/sakuban-ui/src/store/proposals.rs`), so a run and an outside change both keep the author's newer edits the same way. Changes that cannot be offered a section at a time, such as front matter, opening text, reordered sections, or a chapter the author no longer has, are still listed apart and shown as a file diff.
