# Views

The centre column shows the specification as Columns (a tree of cards), Document (one flowing page) or Ledger (a table of every run). The selection carries over every switch, and Columns or Document is remembered for the next visit.

## Sub-features

- `view-columns` shows cards by depth, with a trail at the top left naming the path to the selection.
- `view-document` shows every chapter as one page, with a rule carrying each chapter's file name.
- `view-ledger` shows the runs table and its totals. With no runs yet, it shows an empty state instead.
- `view-keep-selection` keeps the selected section across a switch. The URL shows `#/ledger` while the Ledger is shown, and the section again after it.
- `view-remembered` reopens the last of Columns and Document. The Ledger is not remembered, but a page loaded at `#/ledger` opens it.

## How to get to it (user POV)

- Use the `View` segmented control in the header.
- Load the page with `#/ledger` in the address.

## Driving it with browser.mjs

Preconditions:

- Baseline, with no runs started yet.

- **Columns.** Run `b click --role heading --name Watering`. The snapshot has `navigation "Path to the selected section"` with buttons `Garden`, `Beds` and `Watering`. `b url` ends in `#/s/01-garden#watering`. Save `b screenshot --out views/columns.png`.
- **Document.** Run `b click --role radio --name Document`. `radio "Document" [checked]` shows, and the trail is gone. `b text --css .chapter-rule` gives `01-garden.md`. `b url` still ends in `#/s/01-garden#watering`. Save `views/document.png`.
- **Ledger, empty.** Run `b click --role radio --name Ledger`. The page shows `radio "Ledger" [checked]`, `heading "Ledger"`, `Every run in this workspace. Nothing has been run yet.`, the paragraph `Select a section in the document and start a run from its margin. …`, and `heading "Worktrees on disk"`. There is no table yet. `b url` ends in `#/ledger`. Save `views/ledger.png`. The table, with headers `Section Model Status Started Time Input Output Cache read Cache write Cost Changed Branch` and a `Total of N run(s)` row, is proven in [Run a section](./run-section.md).
- **Back to Columns.** Run `b click --role radio --name Columns`. The trail `Garden`/`Beds`/`Watering` is back, and `b url` ends in `#/s/01-garden#watering`.
- **Remembered.** Run `b click --role radio --name Document`, then `b open /`: Document is checked. Run `b click --role radio --name Ledger`, then `b open /`: Document is still checked, not the Ledger. Run `b open '/#/ledger'` then `b reload`: the Ledger is checked. Run `b click --role radio --name Columns` to restore.

## Gotchas

- The trail's separators are chevron icons, not a `›` character, so match the `navigation "Path to the selected section"` buttons rather than text.
- `b open` to an address that differs only in its hash does not reload the page, and the page reads the hash only when it loads. Follow it with `b reload`.
- Switching between Columns and Document closes an open section or chapter editor. The contents column's `New chapter title` field closes only if it is empty (it closes on blur); with text typed in, it stays open across a view switch.
- `Total of 0 runs` appears only when runs exist and a ledger filter hides them all.
