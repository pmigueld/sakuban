---
title: The Document
---

# The Document <!-- section:id="document" status="done" -->

The specification is a folder of markdown files that reads as one document. This chapter defines how files become chapters, how headings become addressable sections, and how the text is edited without ever being reformatted behind the author's back.

## Workspace and chapters <!-- section:id="chapters" status="done" -->

A workspace is a project directory. The specification lives in its `spec/` folder (configurable, see [[05-server#config|Configuration]]). Every `.md` file under that folder, at any depth, is a chapter. Hidden files and folders are ignored.

Chapters are ordered by path using natural sort, so `2-foo.md` comes before `10-bar.md`. A numeric prefix is the intended way to order chapters; folders group chapters into parts and sort the same way.

A chapter's title is, in order of preference: the `title` in its frontmatter, its first heading when that is a level-one heading, or its file name with the numeric prefix and extension removed.

A chapter's key is its path relative to the specification folder, without the `.md` extension: `03-execution`, `backend/01-api`.

### Frontmatter <!-- section:id="frontmatter" status="done" -->

A chapter may open with a block of `key: value` lines between `---` lines. Three keys mean something to Sakuban; the rest are kept and ignored.

| Key | Meaning |
| --- | --- |
| `title` | The chapter's title. |
| `parent` | A link to the section this chapter continues, such as `"[[03-execution#runs]]"`. When a section outgrows its chapter and moves to a file of its own, this keeps its lineage, see [[02-context#lineage|Lineage]]. |
| `context` | `always` sends the whole chapter with every run, see [[02-context#pinned|Pinned]]. |

## Sections <!-- section:id="sections" status="done" -->

A section is an ATX heading (`#` to `######`) and everything after it up to the next heading of any level. That text is the section's own body. Sections nest by heading level: a section's parent is the nearest earlier heading with a smaller level.

Text before a chapter's first heading is the chapter's preamble. It belongs to no section and is context for every section in that chapter.

A heading inside a fenced code block, or inside an HTML comment that spans several lines, is not a heading; commenting a section out removes it from the document. Setext headings (underlined with `===` or `---`) are body text. A byte-order mark at the start of a file is kept and ignored.

### Identity <!-- section:id="identity" status="done" -->

Every section has an id that is unique within its chapter. If the heading carries a marker, the id comes from the marker. Otherwise it is derived from the title: lower-cased, accents and punctuation removed, letters and digits of any script kept, spaces turned into hyphens, with `-2`, `-3` appended to resolve duplicates in document order. An explicit id always wins: a derived id never takes one that a marker claims elsewhere in the chapter.

A section's ref is its chapter key and id joined by `#`: `03-execution#runs`. Refs are how links, runs and history point at a section.

A derived id changes when its title changes, so it is never relied on once something points at it. Sakuban writes a marker the first time an id has to survive an edit: when a section is renamed through the interface, when its status is set, when a link to it is inserted from the link list, and when a run is started against it. Writing a marker is an edit to the file like any other.

A section added from the interface starts with a placeholder title and no marker. Until a marker is written for it, nothing can point at it, so its id is the one its first real title gives it and not the placeholder's.

### Markers <!-- section:id="markers" status="done" -->

A marker is an HTML comment at the end of a heading line. It is invisible in any markdown renderer.

```markdown
## Run lifecycle <!-- section:id="lifecycle" status="ready" -->
```

The attributes are `id` (required), `status` and `context` (both optional). Unknown attributes, and a status with an unknown value, are preserved exactly when a marker is rewritten. The legacy prefix `card:` is read as an alias of `section:` and is kept as written.

### Status <!-- section:id="status" status="done" -->

Status is the author's statement about a section, not something inferred from runs. It is one of `draft`, `ready`, `in-progress`, `done` or `blocked`, or absent. A section with no status shows no badge. Status is not sent to models, so changing it never makes a run out of date.

## Links <!-- section:id="links" status="done" -->

Sections link to each other with wikilinks.

| Form | Points at |
| --- | --- |
| `[[#lifecycle]]` | A section in the same chapter, or failing that the only section with that id anywhere. |
| `[[03-execution#lifecycle]]` | A section in a named chapter. |
| `[[03-execution]]` | A chapter. |
| `[[03-execution#lifecycle\|how runs end]]` | Any of the above with display text. |

A chapter may be named by its full key, by its file name, or by its file name without the numeric prefix, tried in that order, so `[[execution#lifecycle]]` keeps working after chapters are renumbered. Names are matched without regard to case. The part after `#` is matched against section ids first and then against heading text, so `[[03-execution#Run lifecycle]]`, the form Obsidian writes, resolves too.

A link that resolves to nothing is shown as broken rather than dropped. A link that could mean more than one section is shown as ambiguous and is never resolved by guessing. Links inside code are not links.

Links are also context. The sections a section links to are included when it is compiled for a run, see [[02-context#references|References]]. Every section lists the sections that link to it.

## Editing <!-- section:id="editing" status="done" -->

The files on disk are the source of truth, and they may be edited by Sakuban, by a text editor, or by an agent at any time.

### Lossless edits <!-- section:id="lossless" status="done" -->

Sakuban never re-serialises a chapter. Every edit is a splice of the original text: the bytes outside the edited range are left exactly as they were, including line endings, a byte-order mark and whether the file ends with a newline. Opening a file and closing it changes nothing. This is what makes it safe to point other tools at the same folder.

### Operations <!-- section:id="operations" status="done" -->

- Edit a section: its title, and its own body as raw markdown. The heading's level and its marker are not part of what is edited; they are kept and put back on save.
- Set or clear a section's status.
- Add a section before or after the selected one, or as its last child. A heading of the sixth level cannot be given a child; that is refused, with the reason, and nothing is written.
- Delete a section together with its subsections.
- Move a section and its subsections up or down among its siblings.
- Promote or demote a section and its subsections by one heading level.
- Edit a whole chapter as raw text.
- Create, rename and delete chapters. Renaming a chapter rewrites every link that named it, in whichever of the three forms the author wrote, so a rename never leaves a broken link behind.

An edit to one section is refused if it would change any other section, which is what an unclosed code fence or comment does to everything after it. A move or a change of level is refused for the same reason.

### Concurrent changes <!-- section:id="concurrency" status="done" -->

Each write names the content hash it was based on. If the file changed on disk in the meantime, the write is not applied to the old text. Instead the edit is tried again on the newer text: a status change or a moved section simply lands, and an edited section lands as long as that section was not the thing that changed. If it was, nothing is overwritten and the author keeps their draft.

Changes made outside Sakuban appear in the document as they happen.

### Carrying over the card document <!-- section:id="legacy-import" status="done" -->

The first version of Sakuban kept one document of cards in the browser. When the [[05-server#run-mode|web editor]] is opened at the same address and that document is still present and is not the untouched sample, the contents column offers to import it as a chapter, keeping each card's id, status and links.
