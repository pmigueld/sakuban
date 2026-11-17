# Edit a section

A user edits one section's markdown in place, from the columns or the document. Saving writes it to the chapter file without disturbing the rest of the file, and undo can take the change back.

## Sub-features

- `edit-open` opens the editor on the selected section.
- `edit-save` writes the heading and body back to the chapter file and keeps the section marker.
- `edit-discard` drops the draft with Escape and leaves the file alone.
- `edit-undo` restores the file with Cmd+Z, and redo reapplies it with Cmd+Shift+Z.

## How to get to it (user POV)

- Select a card or section, then press Enter.
- Double-click a card or section.
- Choose the section's `Edit this section` (pencil) button.
- In the open editor, `Save` and `Discard` do the same as Cmd+Enter and Escape.

## Driving it with browser.mjs

Preconditions:

- Baseline, in Columns. `Beds` has the body `Each bed has a name, a size and a list of plants.`

- **Select.** Run `b click --role heading --name Beds`. `b url` ends in `#/s/01-garden#beds`. `b snapshot --css 'article[data-ref="01-garden#beds"]'` shows the card's buttons: `Run this section`, `Edit this section`, `More actions`, `Add a section above`, `Add a section below` and `Add a subsection`.
- **Open by key.** Run `b press --key Enter`, then `b wait --role textbox --name "Section source"`. `b snapshot --css '[aria-label="Section source"]'` shows `## Beds` and the body, with no `<!-- section: -->` marker. While the editor is open the card shows only `Save` and `Discard`; the six buttons above come back once it closes.
- **Edit and save.** Run `b fill --role textbox --name "Section source" --value $'## Beds\n\nEach bed has a name and a gnome.'` and `b press --key Meta+Enter`. Then run `b wait --role textbox --name "Section source" --gone` and `b wait --text "Each bed has a name and a gnome."`.
- **Check the file.** Run `sed -n 9,11p "$WORKSPACE/spec/01-garden.md"`. It shows `## Beds <!-- section:id="beds" status="ready" -->`, then a blank line, then the new body. `git -C "$WORKSPACE" diff --stat` shows one line changed in `spec/01-garden.md`.
- **Undo.** Run `b press --key Meta+z` and `b wait --text "Each bed has a name, a size and a list of plants."`. The file is back to the seed, and `git -C "$WORKSPACE" status --short` is empty.
- **Redo.** Run `b press --key Meta+Shift+z`. The gnome body is back on screen and on disk.
- **Discard.** Run `b press --key Enter`, `b fill --role textbox --name "Section source" --value $'## Beds\n\nthrowaway'`, then `b press --key Escape`. The rendered text is unchanged, and `grep -c throwaway "$WORKSPACE/spec/01-garden.md"` prints 0.
- **Double click.** Run `b click --role heading --name Harvest --dbl` and `b wait --role textbox --name "Section source"`. The source starts `## Harvest`. Press Escape.
- **Pencil.** Run `b click --role heading --name Watering`, `b click --role button --name "Edit this section"` and `b wait --role textbox --name "Section source"`. The source starts `### Watering`. Press Escape.
- **Document layout.** Run `b click --role radio --name Document`, `b click --role heading --name Lending`, `b press --key Enter`, and `b wait --role textbox --name "Section source"`. The source starts `## Lending`. Press Escape. A double-click on `Lending` opens it too. Run `b click --role radio --name Columns` to finish.
- **Proof.** Save `b snapshot --out edit-section/after-save.aria.txt` and `b screenshot --out edit-section/after-save.png` after the save. Save `b screenshot --out edit-section/after-undo.png` after the undo. Copy the file with `cp "$WORKSPACE/spec/01-garden.md" "$EVIDENCE/edit-section/01-garden.after.md"`.

## Gotchas

- The editor hides the marker. Filling `## Beds <!-- section:… -->` yourself still works, but it is not what a user types.
- `Meta+Enter` saves only while the editor has focus. Outside the editor it adds a new section below, which is a different feature.
- Inside the open editor, Cmd+Z is the text field's own undo, not the document's. Close the editor before undoing a saved change.
- Selecting another section while editing saves the draft rather than dropping it.
- A draft whose first non-blank line is not a heading is refused with a notice, and the editor stays open.
- Undo writes back only if the file still holds what the change left. If something else touched the file, the page says `That chapter has changed since, so the edit was not undone. Nothing was overwritten.` and undo does nothing. That is correct behavior, not a failure.
- In the Document layout every section has its own `Edit this section`, `Run this section` and `More actions`, faded until hovered. An exact-name click on them matches several and fails, so select the section and press Enter instead. There the add actions are `More actions` menu items whose names include their shortcut, e.g. `Add section above ⌘ ⇧ Enter`. Match them with `--loose`.
- The header's branch button shows `+N` while chapters have uncommitted changes. Don't mistake that for a run count.
