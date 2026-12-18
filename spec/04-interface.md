---
title: Interface
---

# Interface <!-- section:id="interface" status="done" -->

The interface has one job: keep the specification readable while making everything behind it reachable. It is a document with margins, not a dashboard with a text box.

## Layout <!-- section:id="layout" status="done" -->

Three columns under a thin header. The window itself never scrolls; only what is inside the columns does.

- **Contents**, on the left: the chapters and their section outline.
- **The document**, in the centre: every chapter in order, as one continuous page.
- **The margin**, on the right: everything about the selected section that is not its text. Runs, context, history and links.

Either side column can be closed, leaving only the document. The centre column never gives up its reading measure to make room for the others; on a narrow window a side column floats over the document instead, and starts closed.

The centre column shows the specification in one of two ways: as [[#columns-view|columns]], a tree of cards, or as [[#document-view|the document]], the same sections as one flowing page. Columns is what a workspace opens in; the reader's last choice is remembered. The selection carries over when switching, and the margin stays beside either.

The header holds the workspace name, the current git branch with a count of chapters that have uncommitted changes, a count of runs in progress, the switch between the columns and the document, the quick switcher, and a way to open the [[#keyboard|keyboard shortcuts]]. The count of runs in progress is a way in as well: it opens the run when one is going, and lists them by section and agent when several are, each opening its run.

## The document <!-- section:id="document-view" status="done" -->

All chapters are rendered one after another in a single scrolling page, set in a serif face at a comfortable measure. A chapter begins with a quiet rule carrying its file name, so the reader always knows which file they are in without the file system intruding on the text. When a program has queued a change to a chapter that is not one section's own text — its front matter, opening text, the order of its sections, or the chapter itself — the rule carries an indicator that opens the whole change. A chapter a program queued that the folder does not have yet has an empty chapter header after the last chapter, so its review has a home.

Markdown is rendered in full: headings, emphasis, lists, task lists, tables, block quotes, fenced code, links and images. Wikilinks are rendered as links showing the target's title unless the author gave them their own text; following one scrolls to and selects its target. Markers are never shown.

### Untrusted text <!-- section:id="untrusted-text" status="done" -->

The specification is written by agents and by other people, and this page can start processes. So nothing in it is ever executed. HTML in markdown is shown as text, never turned into markup. Links may not use script addresses. Agent summaries, logs, tool output and diffs are drawn as text. The server adds a content security policy that allows the page to run only its own script.

### Selection and lineage <!-- section:id="selection" status="done" -->

Clicking a section selects it. The selected section carries an accent rule in the left margin; its ancestors carry a fainter one, and the sections beneath it a fainter one still, so the path from the top of the chapter to the selection is visible while scrolling. Selecting text with the mouse does not change the selection.

When the keyboard moves the selection, the section takes focus as a named region, so a screen reader announces it and the next Tab reaches its buttons; in reading mode there are none.

The contents column follows the selection and, while the document is what is shown, marks the section at the top of the view. The selected section is part of the page address, so a link to it can be kept or shared.

### Showing context <!-- section:id="context-highlight" status="done" -->

With context highlighting on, the document dims everything that would not be sent to a model for the selected slice. What stays lit is exactly the compiled context: pinned text, the lineage, the references and the target. This is the Gingko idea of a lit lineage applied to prose, and it makes the context rule from [[02-context#included|What is included]] something the author can see rather than trust.

### Marginalia <!-- section:id="marginalia" status="done" -->

Beside each heading the document shows only small things: the section's status, if it has one; a count of its runs with a dot and a word for what they did, running or queued while any are, and otherwise how the newest one ended; and a count of changes queued from outside Sakuban, which selects the section and opens its Runs tab. Nothing else about implementation appears inside the text.

Run, Edit and More are mounted only on the selected section. Beside them it shows the keys that reach them: Enter Edit, R Run, M More, each on a small key cap. The selected card in the columns carries the same three buttons and the same key strip. Reading mode has no edit actions, so neither view shows those buttons or their hints.

### Editing in place <!-- section:id="editing-in-place" status="done" -->

Pressing Enter on the selected section, or double-clicking it, replaces its rendered text with an editor in the same type and with no box of its own: a title and, beneath it, the section's own body as markdown. The heading's level and its marker are not typed; they follow the section's place in the tree, so neither can be lost by a slip of the keys. Enter in the title goes to the body. Typing `[[` offers sections to link to.

Cmd or Ctrl + Enter saves. Escape closes an editor in which nothing was changed; once the text has changed it asks first, and a second Escape discards while typing on keeps the text. While a save is under way the text cannot be changed and saving again does nothing, so a draft is written once.

The editor belongs to the workspace, not to the view that shows it. Changing between the columns and the document keeps it open with its text. Everything that leaves it saves the draft first rather than losing it: selecting another section, editing another one, opening the chapter's raw text or a comparison, following a run to another section, turning on reading mode, and starting a run, which is then given the text just saved. If the draft cannot be saved, the editor stays open with the text and the reason, the author stays where they were, reading mode stays off, and no run is started.

A chapter can also be opened as raw text and edited whole, under the same rules. It has no box of its own, and its Save and Discard stay in view beneath it however long the file is. Escape asks before changed text is discarded. Everything that leaves it saves first: another chapter's raw text, a section's editor, the columns or a comparison, a run followed elsewhere, reading mode, starting a run, renaming the chapter, and its own button pressed again. Selecting a section does not leave it. It is saved against the file as it was when it was opened, so a change made on disk meanwhile is never written over: the editor says so as soon as the file changes, the save is refused, and the text is kept.

A copy open in a browser asks before its page is closed while an editor holds unsaved text.

In reading mode all editing affordances are removed and the document cannot be changed. Where the launcher was, a line says that reading mode is on; a comparison shows each verdict as a word and offers no way to set one.

### Undo <!-- section:id="undo" status="done" -->

Every change the app makes to a chapter can be undone with Cmd or Ctrl + Z and redone with Cmd or Ctrl + Shift + Z (or Ctrl + Y): a saved section, a new or deleted section, a move, a change of level or status, a card dropped somewhere else, a chapter's raw text saved. Undo goes back to the section that was selected when the change was made, and redo to the one selected when it was undone. The last hundred changes are kept, and a new change forgets what was undone before it.

Undo never overwrites. It writes the earlier text back only if the chapter still holds exactly what the change left; if the file has changed since, by another edit, another program or an agent, nothing is written, the author is told, and that change can no longer be undone. Opening another workspace forgets the history. While an editor is open its text field keeps its own undo.

## Columns <!-- section:id="columns-view" status="done" -->

The first way to see the specification is the one Gingko Writer made: a tree of cards in columns. It is for writing and restructuring by shape, where the document view is for reading through.

Each section is a card holding its heading and its own body. Columns go by depth: the top sections of every chapter in the first, their subsections in the second, and so on. Within a column the cards sit in reading order, grouped by the section they belong to, and each chapter's group in the first column carries its file name.

Text a chapter has before its first heading is shown as a card without a heading at the top of that group. It is not a section, so it cannot be selected or run; a double click opens the chapter's raw text to edit it. A chapter with no sections yet still has its group, with a button to add the first one. A workspace with no chapters at all shows one card in the middle of the desk, already being edited, in the columns and in the document alike: a title and a text, with the name of the file it will become above it, taken from the title as it is typed. Nothing is written until that card is saved; the first save makes it the first chapter and selects it. Such a workspace opens with both side columns closed, so nothing stands beside the card.

Gaps are kept small on purpose. Columns touch, with no gutter between them. Sibling cards stack edge to edge with a hairline between them, and a slightly larger gap separates one group from the next. A card's place in the tree is read from position and light, not from space around it.

### Light and alignment <!-- section:id="columns-light" status="done" -->

The selected card is solid and carries the accent on its left edge and as a line all round, drawn inside the card so that its column never cuts it off. Everything beneath it is solid as well. Its ancestors and its siblings are half lit. Every other card recedes into the desk, still legible but quiet. The theme names the desk and each of the three lights; each set of colours gives them its own values, and the selected card is lifted off the desk in all of them.

Selecting a card lines the tree up around it: each column scrolls so that the card's parent, the card itself and its subsections sit together across the middle of the view, and the card's column is brought to the centre. A block of subsections taller than the view starts at the top instead. Columns unrelated to the selection are left where they are. A trail in a strip of its own above the columns names the path from the top of the chapter to the selection, so it never lies over a card.

With [[#context-highlight|context highlighting]] on, light follows what a model would be sent rather than the tree.

Dragging the empty desk pans the view by hand: sideways through the columns, and up and down the column the drag started in. The middle mouse button pans from anywhere, over cards too. A column only ever scrolls up and down: something wider than its card, such as a table, scrolls inside the card instead. From the press until it is let go, neither a pan nor a [[#moving-cards|drag]] selects text anywhere on the page; dragging across the text of a card's body still selects it.

### Writing in columns <!-- section:id="columns-writing" status="done" -->

Up and Down move within the column, across groups and chapters; Left goes to the parent and Right to the first subsection. Enter or a double click edits the card in place, with the same editor and the same lossless writes as the document. The selected card shows where a new one can go: above it and below it on its own edges, and beneath it as an empty place in the next column, beside the card when it has no subsections and under them when it has. A heading of the sixth level, which can have none, is offered none. A card is moved by [[#moving-cards|dragging it]], or from the keyboard: Alt with Up or Down moves it among its siblings, and its menu also moves, promotes and demotes it. Status, run count and a count of changes queued from outside Sakuban sit at the card's top right, and nothing else about implementation appears on a card. The selected card carries Run, Edit and More there and the same key strip under its heading; no other card does. A chapter-wide queued change shows its indicator on the chapter's group label, and a chapter a program queued that the folder does not have yet is shown after the columns, with its review.

### Moving cards <!-- section:id="moving-cards" status="done" -->

A card is dragged by its heading, where a grip shows on hover and on the selected card. A press that does not travel is still a click. While the card is moving it stays in its place, outlined, and a note follows the pointer with its title, the heading level it will have (`### → ##`) and where it will go. Over another card, the part under the pointer says where: the top half puts it in front of that card, the bottom half after it and its subsections, and the right-hand edge inside it as its last subsection. A bar on that edge of the card shows the place, and the section it will sit beneath is outlined, so the change to the tree is seen before the card is let go. Near the edges of the view the columns scroll by themselves.

The card brings its subsections with it, and every heading among them changes level by the same amount, so the subtree keeps its shape. Letting go writes the move as one change, which undo takes back. Escape, or letting go anywhere else, moves nothing. Some places are refused, with the reason in the note: inside the card's own subsections, below heading level 6, where it already is, and another chapter, since a section belongs to its file. In reading mode nothing can be dragged.

## What is on screen <!-- section:id="viewport" status="done" -->

Columns, the document and the contents column draw only what is near the viewport. A large specification has thousands of sections, and a view has no use for the ones nobody is reading. The quick switcher and the contents column find the rest, so the owner chose the screen over the browser's own find-in-page.

- **The document** is one list of rows: a chapter's rule, its opening text, each section, the button that adds a first section, and a raw chapter editor. The rows within the viewport and four on each side are mounted, and each is measured as it appears. The selected section, the section being edited, an open raw chapter editor and the row holding the focus are never unmounted. Each section's own markup is unchanged; the chapter's rule holds only the rule, so its raw-text button appears when the rule is pointed at rather than anywhere in the chapter. Going to a section by keyboard, link, the switcher, the contents column, undo or a new section scrolls by its row and is corrected once that row has been measured, and the section named at the top of the view is read from those measurements. A reveal stops when the page cannot move further or the reader scrolls.
- **The columns** virtualise each column's own rows: the chapter label, the chapter's opening card, the first-section button, the cards and the child slot. A row stays mounted while it is selected, being edited, being dragged or holding the focus. Alignment scrolls by the measured offsets, waits a frame for the rows it scrolled to to be measured, and corrects; a later selection replaces an earlier one.
- **The contents column** draws its outline as one flat list of rows, the chapters and the sections of the open ones, and keeps the tree it showed before: levels, positions among siblings, expansion, selection, and the arrow keys, Home, End, Enter and typing moving through every entry, including one whose row is scrolled to and mounted just before it takes focus. The selected entry, the entry holding the focus, the entry Tab lands on and a chapter being renamed are never unmounted.
- A view with no layout at all, as in a test, draws every row, so it keeps its old meaning. Once a view has a size it stays windowed when its window is briefly empty, and it measures its rows again when its width changes.

What these views leave out: the browser's find-in-page and printing see only the mounted rows, and a scroll bar's length is estimated until its rows have been measured.

## Contents <!-- section:id="contents" status="done" -->

The contents column lists chapters in order, each expandable to its outline, as a tree: the arrow keys walk it and Enter chooses. Each section shows its status and how many runs it has. Chapters can be created, renamed and deleted here.

The quick switcher (Cmd or Ctrl + K) finds any chapter or section by title, by id, or by words in its text, and jumps to it. A title that is exactly what was typed comes first, then titles that begin with it.

## The margin <!-- section:id="margin" status="done" -->

The margin belongs to the selected section and has four tabs.

### Runs <!-- section:id="runs-tab" status="done" -->

Changes queued from outside Sakuban for this section come first, in the order they arrived, each labelled by who queued it and when. Every edit in one is shown against the author's text as it is now and accepted or declined on its own, as a run's proposal is; the part that is not a section's own text is reviewed from the chapter's indicator, or here from the entry that carries it. In reading mode they are shown without accept or decline.

The launcher sits at the top: scope (slice or chain), the models of each installed agent as chips to tick, the size of the context that will be sent, and one button that starts a run per ticked model. The choice of models is remembered. When runs cannot be started, the launcher says why, and what it says follows the repository: one made, or a first commit made, outside Sakuban lifts the block without a reload. Where a first checkpoint is what is missing, it offers the History tab. While it is looking for agents it says so; if that fails it gives the reason and a way to try again.

Each agent says how its runs are [[03-execution#isolation|isolated]], in a word with the rest on hover: on the machine, tools in a container, or in a sandbox. An agent whose isolation cannot be used now is shown unavailable, with what to do about it. Where an agent warns about how its sign-in is billed, the warning is shown beside it.

In a copy of Sakuban that [[05-server#run-mode|only reads runs]], the launcher is replaced by one line saying that agents run from the desktop app, and nothing that starts, stops or changes a run is offered anywhere. Everything that can be read still can.

Below it are the section's runs, newest first. Each shows the model, status and, for a failed run, [[03-execution#endings|why it failed]], duration, the four token counts as figures, lines added and removed, whether it proposes changes to the specification, whether its check passed, the verdict, and a mark when the specification has changed since. Runs of a chain higher up that cover this section are listed beneath. Ticking two or more runs enables [[#compare|Compare]]. This tab is where runs are seen, beside the section they belong to; there is no separate list of every run. If the record of runs cannot be read, the tab says so, with the reason, and does not claim that nothing has been run.

While a run on this section is still working, a note says what that means for the author's text: the run works from the version it started with, edits made now are kept, and when its changes come back they are merged with them, with only lines both sides changed asking a choice.

Token counts are shown as figures rather than a proportional bar: cache reads are routinely a hundred times larger than everything else, and a bar would hide the numbers that matter.

Opening a run shows its detail: how it ended and, after a usage limit, when the limit resets; the token counts, cost and turns; what it started from, its branch and worktree with copy buttons, how it was isolated and the name of its container or sandbox, and the command that started it; its revision and what has changed since; the result of the workspace's [[03-execution#scripts|setup and check commands]], with the last lines of their output; the model's closing summary; the changed files with their diffs, and a button that [[03-execution#adopting|applies them]] to the author's checkout, staged; its [[03-execution#proposals|proposals]], each compared with the author's text and accepted or declined on its own; the live log; and the exact context it was given. From here a run can be stopped, [[03-execution#continuing|continued]] or [[03-execution#resuming|resumed]], given a verdict, have its worktree removed, or be deleted. Only one of continue and resume is offered at a time: continue when the specification has changed, resume when it has not and the run stopped before it finished. A run whose section is no longer in the specification is shown under that section's last title, marked as gone, and never under whichever section happens to be selected.

### Context <!-- section:id="context-tab" status="done" -->

The compiled context for the selected section at the chosen scope, exactly as a model would receive it: which sections are pinned, lineage and references, the size, the revision, and the full text with a copy button. This tab also switches [[#context-highlight|context highlighting]] on and off.

### History <!-- section:id="history-tab" status="done" -->

The versions of the selected section, newest first, with the commit, author and date of each. Opening a version shows what changed from the one before, word by word. Uncommitted changes appear at the top, with a checkpoint that commits the specification. Every commit to the chapter, whichever section it touched, can be listed beneath.

### Links <!-- section:id="links-tab" status="done" -->

The sections this one links to, with broken and ambiguous links called out, and the sections that link to it.

## Compare <!-- section:id="compare" status="done" -->

Compare lays runs side by side as columns, with the section's text pinned as the first column: the instruction on the left, the answers to its right. While it is open no view is chosen in the header, and choosing any of them leaves it.

Each run column shows the model, status and why a failed run failed, duration, cost, the four token counts with a bar scaled to the largest among the compared runs, the revision of the specification it was given, files and lines changed, whether its check passed, the verdict, and the closing summary. The first column lists every file changed by any of the runs; choosing a file shows each run's diff of that file in its column, so the same change can be read across models. Runs made against different revisions can be compared; each says so.

Below the summaries, a switch chooses how the chosen file is shown. *Each run*, the default, shows each run's diff of it in its own column. *Between two runs* shows one diff, from one run's result to another's, picked as From and To; they start as the first two runs compared and are never the same run. It is offered once both runs have ended. When the two started from different commits, it says that the difference includes the changes made between those commits.

## Staying in step <!-- section:id="in-step" status="done" -->

The page follows the server's [[05-server#api-events|event stream]], so a change made on disk by an editor, an agent or git appears without reloading.

- When the stream is interrupted the header says so. When it returns the page reads the workspace again, because changes may have been missed, and an open run's log with it, so no line written meanwhile is missing.
- Events that arrive while the page is reading the workspace or the list of runs are applied again on top of the answer. An answer is a picture of one moment; whichever is newer, the answer or an event, the page ends up showing the newest. A run that finishes at that moment is never left looking as if it were still running.
- If the workspace cannot be read when the page opens, the page says why, and tries again by itself as soon as the server can be reached.
- Edits to one chapter are written one at a time, each starting from the text the one before it left, so edits made in quick succession never collide with each other.
- What is read for one panel (a diff, a log, a section's history) belongs to what it was read for: selecting something else never shows the previous thing's data, or its error.

## Keyboard <!-- section:id="keyboard" status="done" -->

| Key | Action |
| --- | --- |
| Up / Down, or K / J | Previous or next section in the document; in columns, the card above or below |
| Alt + Up / Down | Move the selected section among its siblings |
| Cmd/Ctrl + Z | Undo the last change to the specification |
| Cmd/Ctrl + Shift + Z, Ctrl + Y | Redo it |
| Left / Right, or H / L | Parent section, first subsection |
| Enter | Edit the selected section; in an editor's title, go to its text |
| Cmd/Ctrl + Enter | Save while editing; otherwise add a section below |
| Cmd/Ctrl + Shift + Enter | Add a section above |
| Cmd/Ctrl + Right | Add a subsection |
| Escape | Leave the editor, asking first if its text has changed; close a run; stop highlighting |
| Cmd/Ctrl + K | Quick switcher |
| R | Open the run launcher for the selected section |
| M | Open the selected section's actions, with the first item focused |
| X | Toggle context highlighting |
| `[` and `]` | Toggle the contents and margin columns |
| `?` | This list of shortcuts |

These belong to the document. While a menu, a tab strip, the contents tree, a segmented control, a select or a dialog has the focus, its keys are its own: arrows move inside it, letters search it and Escape closes it, and none of them reaches the document. Cmd or Ctrl + K works everywhere.

The shortcut sheet and the keyboard are one table: the same rows are what the keys run and what the sheet lists, and they also give the hints beside the menu's items and the key strip on the selected section, so neither can drift from the other. M opens the selected section's actions with the first item focused, and Escape closes that menu and puts focus back on the section. A selection made with the keyboard takes focus on the section, so a screen reader announces it and Tab next reaches its buttons. Alt + Up / Down moves a section in either view.

## Appearance <!-- section:id="appearance" status="done" -->

There is one look, **Modern**: quiet, with hairlines instead of weight and one accent. It comes in three sets of colours, each with a light and a dark side: **Neutral**, its own greys; **Catppuccin**, Latte in light and Mocha in dark; and **Solarized**, Solarized Light and Solarized Dark. It follows the system's light or dark unless the reader pins one.

The accent colour is a separate choice and applies to every set of colours. It keeps its name in every set and takes that set's nearest hue: Emerald is Catppuccin's green and Solarized's cyan. The document face is a serif, code and figures a monospace with tabular numerals, and the interface face is the theme's.

### How a palette is made <!-- section:id="theme-contract" status="done" -->

A theme is a set of values for one list of names: colours, the surfaces things are made of (a colour, or layers of gradient and texture), the shape of a control, and how deep things sit. Every component reads those names and states no colour, face or shadow of its own, so no component has markup or rules for a particular look. What a list of values cannot say, such as a folder tab, a look would add as a reshaping of an existing component.

The theme gives a value to every name, and a test fails when one does not, or when a component states a colour itself. A look fetches no image: any texture it needs is drawn in the stylesheet.

The other colours are palettes, not themes. Each is a second set of values for the colour names alone, so the shapes, the faces and the depths stay Modern's. A palette is one entry in the palette registry together with one stylesheet of colour roles; adding one makes the Appearance menu offer it, and a test measures it in light and dark without further change. A palette's own colour fills a role wherever it is readable there; where it is not, the same hue is made darker or lighter by the least that reaches 4.5:1 for text and 3:1 for the edge of a control. A test measures every place the stylesheets put text or an edge on a colour, at rest and in every state that changes what is under it: a row under the pointer, a pressed button, a card out of the light, a line of a diff.

### Controls <!-- section:id="controls" status="done" -->

Buttons, toggles, menus, dialogs, tabs, selects, switches, tooltips, toasts, the quick switcher and the shortcut list are built on UI SDK's components, which bring the keyboard behaviour, focus handling and names that assistive technology needs. They arrive unstyled; their whole look is the theme's. Anything that asks the reader to confirm does so in a dialog of the page, never the browser's own. The contents column draws its own tree list, because it draws only the entries near its viewport, and gives them the levels, positions among siblings, expansion and selection that a tree announces.
