---
title: Interface
---

# Interface <!-- section:id="interface" status="done" -->

The interface has one job: keep the specification readable while making everything behind it reachable. It is a document with margins, not a dashboard with a text box.

## Layout <!-- section:id="layout" status="done" -->

Three columns under a thin header.

- **Contents**, on the left: the chapters and their section outline.
- **The document**, in the centre: every chapter in order, as one continuous page.
- **The margin**, on the right: everything about the selected section that is not its text. Runs, context, history and links.

Either side column can be closed, leaving only the document. The centre column never gives up its reading measure to make room for the others; on a narrow window a side column floats over the document instead, and starts closed.

The centre column shows the specification in one of two ways: as [[#document-view|the document]], one flowing page, or as [[#columns-view|columns]], the same sections as a tree of cards. The selection carries over when switching, and the margin stays beside either.

The header holds the workspace name, the current git branch with a count of chapters that have uncommitted changes, a count of runs in progress, the switch between the document, the columns and the [[#ledger-view|ledger]], and the quick switcher.

## The document <!-- section:id="document-view" status="done" -->

All chapters are rendered one after another in a single scrolling page, set in a serif face at a comfortable measure. A chapter begins with a quiet rule carrying its file name, so the reader always knows which file they are in without the file system intruding on the text.

Markdown is rendered in full: headings, emphasis, lists, task lists, tables, block quotes, fenced code, links and images. Wikilinks are rendered as links showing the target's title unless the author gave them their own text; following one scrolls to and selects its target. Markers are never shown.

### Untrusted text <!-- section:id="untrusted-text" status="done" -->

The specification is written by agents and by other people, and this page can start processes. So nothing in it is ever executed. HTML in markdown is shown as text, never turned into markup. Links may not use script addresses. Agent summaries, logs, tool output and diffs are drawn as text. The server adds a content security policy that allows the page to run only its own script.

### Selection and lineage <!-- section:id="selection" status="done" -->

Clicking a section selects it. The selected section carries an accent rule in the left margin; its ancestors carry a fainter one, and the sections beneath it a fainter one still, so the path from the top of the chapter to the selection is visible while scrolling. Selecting text with the mouse does not change the selection.

The contents column follows the selection and marks the section at the top of the view. The selected section is part of the page address, so a link to it can be kept or shared.

### Showing context <!-- section:id="context-highlight" status="done" -->

With context highlighting on, the document dims everything that would not be sent to a model for the selected slice. What stays lit is exactly the compiled context: pinned text, the lineage, the references and the target. This is the Gingko idea of a lit lineage applied to prose, and it makes the context rule from [[02-context#included|What is included]] something the author can see rather than trust.

### Marginalia <!-- section:id="marginalia" status="done" -->

Beside each heading the document shows only two small things: the section's status, if it has one, and a count of its runs, with a pulse while any are in progress. Nothing else about implementation appears inside the text. The controls for running and editing a section appear beside its heading only when it is selected or under the pointer.

### Editing in place <!-- section:id="editing-in-place" status="done" -->

Pressing Enter on the selected section, or double-clicking it, replaces its rendered text with an editor holding its markdown source: the heading line and its own body. Cmd or Ctrl + Enter saves; Escape discards. Leaving the editor by selecting another section saves the draft rather than losing it. Typing `[[` offers sections to link to. While a save is under way the text cannot be changed and saving again does nothing, so a draft is written once.

A chapter can also be opened as raw text and edited whole.

In reading mode all editing affordances are removed and the document cannot be changed.

## Columns <!-- section:id="columns-view" status="done" -->

The second way to see the specification is the one Gingko Writer made: a tree of cards in columns. It is for writing and restructuring by shape, where the document view is for reading through.

Each section is a card holding its heading and its own body. Columns go by depth: the top sections of every chapter in the first, their subsections in the second, and so on. Within a column the cards sit in reading order, grouped by the section they belong to, and each chapter's group in the first column carries its file name.

Text a chapter has before its first heading is shown as a card without a heading at the top of that group. It is not a section, so it cannot be selected or run; a double click opens the chapter's raw text to edit it. A chapter with no sections yet still has its group, with a button to add the first one.

Gaps are kept small on purpose. Columns touch, with no gutter between them. Sibling cards stack edge to edge with a hairline between them, and a slightly larger gap separates one group from the next. A card's place in the tree is read from position and light, not from space around it.

### Light and alignment <!-- section:id="columns-light" status="done" -->

The selected card is solid and carries the accent on its left edge. Everything beneath it is solid as well. Its ancestors and its siblings are half lit. Every other card recedes into the desk, still legible but quiet. On the ocean theme this is Gingko's own blue desk with white cards.

Selecting a card lines the tree up around it: each column scrolls so that the card's parent, the card itself and its subsections sit together across the middle of the view, and the card's column is brought to the centre. A block of subsections taller than the view starts at the top instead. Columns unrelated to the selection are left where they are. A trail at the top left names the path from the top of the chapter to the selection.

With [[#context-highlight|context highlighting]] on, light follows what a model would be sent rather than the tree.

### Writing in columns <!-- section:id="columns-writing" status="done" -->

Up and Down move within the column, across groups and chapters; Left goes to the parent and Right to the first subsection. Enter or a double click edits the card in place, with the same editor and the same lossless writes as the document. The selected card shows where a new one can go: above it, below it, or beneath it in the next column. Alt with Up or Down moves the card among its siblings. Status and run count sit at the card's top right, and nothing else about implementation appears on a card.

## Contents <!-- section:id="contents" status="done" -->

The contents column lists chapters in order, each expandable to its outline. Each section shows its status and how many runs it has. Chapters can be created, renamed and deleted here.

The quick switcher (Cmd or Ctrl + K) finds any chapter or section by title, by id, or by words in its text, and jumps to it.

## The margin <!-- section:id="margin" status="done" -->

The margin belongs to the selected section and has four tabs.

### Runs <!-- section:id="runs-tab" status="done" -->

The launcher sits at the top: scope (slice or chain), the models of each installed agent as chips to tick, the size of the context that will be sent, and one button that starts a run per ticked model. The choice of models is remembered. When runs cannot be started, the launcher says why.

Below it are the section's runs, newest first. Each shows the model, status, duration, the four token counts as figures, lines added and removed, whether it proposes changes to the specification, the verdict, and a mark when the specification has changed since. Runs of a chain higher up that cover this section are listed beneath. Ticking two or more runs enables [[#compare|Compare]].

Token counts are shown as figures rather than a proportional bar: cache reads are routinely a hundred times larger than everything else, and a bar would hide the numbers that matter.

Opening a run shows its detail: the token counts, cost and turns; what it started from, its branch and worktree with copy buttons, and the command that started it; its revision and what has changed since; the model's closing summary; the changed files with their diffs, and a button that [[03-execution#adopting|applies them]] to the author's checkout, staged; its [[03-execution#proposals|proposals]], each compared with the author's text and accepted or declined on its own; the live log; and the exact context it was given. From here a run can be stopped, [[03-execution#continuing|continued]], given a verdict, have its worktree removed, or be deleted.

### Context <!-- section:id="context-tab" status="done" -->

The compiled context for the selected section at the chosen scope, exactly as a model would receive it: which sections are pinned, lineage and references, the size, the revision, and the full text with a copy button. This tab also switches [[#context-highlight|context highlighting]] on and off.

### History <!-- section:id="history-tab" status="done" -->

The versions of the selected section, newest first, with the commit, author and date of each. Opening a version shows what changed from the one before, word by word. Uncommitted changes appear at the top, with a checkpoint that commits the specification. Every commit to the chapter, whichever section it touched, can be listed beneath.

### Links <!-- section:id="links-tab" status="done" -->

The sections this one links to, with broken and ambiguous links called out, and the sections that link to it.

## Compare <!-- section:id="compare" status="done" -->

Compare lays runs side by side as columns, with the section's text pinned as the first column: the instruction on the left, the answers to its right.

Each run column shows the model, status, duration, cost, the four token counts with a bar scaled to the largest among the compared runs, files and lines changed, the verdict, and the closing summary. The first column lists every file changed by any of the runs; choosing a file shows each run's diff of that file in its column, so the same change can be read across models. Runs made against different revisions can be compared; each says so.

## Ledger view <!-- section:id="ledger-view" status="done" -->

The ledger view replaces the document with a table of every run in the workspace: section, model, status and verdict, when, duration, the four token counts, cost, lines changed, revision and branch. It totals the token counts and cost, can be filtered by status and by chapter, and each row opens its run.

Beneath the table, the worktrees currently on disk are listed with their branches and the runs they belong to.

## Staying in step <!-- section:id="in-step" status="done" -->

The page follows the server's [[05-server#api-events|event stream]], so a change made on disk by an editor, an agent or git appears without reloading.

- When the stream is interrupted the header says so. When it returns the page reads the workspace again, because changes may have been missed.
- Events that arrive while the page is reading the workspace or the list of runs are applied again on top of the answer. An answer is a picture of one moment; whichever is newer, the answer or an event, the page ends up showing the newest. A run that finishes at that moment is never left looking as if it were still running.
- If the workspace cannot be read when the page opens, the page says why, and tries again by itself as soon as the server can be reached.
- Edits to one chapter are written one at a time, each starting from the text the one before it left, so edits made in quick succession never collide with each other.
- What is read for one panel (a diff, a log, a section's history) belongs to what it was read for: selecting something else never shows the previous thing's data, or its error.

## Keyboard <!-- section:id="keyboard" status="done" -->

| Key | Action |
| --- | --- |
| Up / Down, or K / J | Previous or next section in the document; in columns, the card above or below |
| Alt + Up / Down | Move the selected section among its siblings |
| Left / Right, or H / L | Parent section, first subsection |
| Enter | Edit the selected section |
| Cmd/Ctrl + Enter | Save while editing; otherwise add a section below |
| Cmd/Ctrl + Shift + Enter | Add a section above |
| Cmd/Ctrl + Right | Add a subsection |
| Escape | Leave the editor, close a run, stop highlighting |
| Cmd/Ctrl + K | Quick switcher |
| R | Open the run launcher for the selected section |
| X | Toggle context highlighting |
| `[` and `]` | Toggle the contents and margin columns |

## Appearance <!-- section:id="appearance" status="done" -->

Themes are paper, dark, solarized light, solarized dark and ocean, plus one that follows the system. Each theme is a set of colour values for the same components; no component has theme-specific markup. The accent colour is a separate choice. The document face is a serif, the interface a sans, and code and figures a monospace with tabular numerals.

### Published themes <!-- section:id="published-themes" status="done" -->

The Appearance menu also lists the themes [[05-server#themes|published in the author's Sakuban folder]], under their own heading, each with its page, header and accent colours. A published theme is worn the way a built-in one is: it gives values to the same colour roles and nothing else. It is painted as the built-in paper or dark theme, whichever its appearance is, with its own colours over it, so the colours it does not set are those of a complete theme.

The first accent on offer is the one the theme comes with: blue for the built-in themes, a published theme's own while it is worn. Choosing another accent replaces it, as it does for a built-in theme. The text on a button filled with the accent is white or near-black, whichever reads better on it.

A theme can be chosen from outside the interface, by the author or by an agent working for them in another program. The page asks the server for the published themes and for that choice when it connects, after every reconnect, and whenever its window comes back to the front; nothing is pushed to it and nothing watches the folder. It takes an outside choice up once. From then on the reader's own choice in the menu stands, until something outside chooses again. A theme the reader is wearing that is no longer published gives way to the one that follows the system.

Whenever the look changes without the reader's doing, a notice says so, names the theme and says where to change it: when a theme is chosen outside, when the colours of the theme in use are replaced under its name, and when the theme in use is no longer published.

The page remembers the colours of the published theme it wears, so the next start paints them before the server has answered, and so does the desktop app's welcome page, which has no server behind it. What it remembers is checked again before it is used.
