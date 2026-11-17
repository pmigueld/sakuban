# Chapters

A user creates a chapter from the contents column, which becomes a new markdown file in `spec/` with a level-one heading. They can rename its file and delete it from the chapter's actions menu.

## Sub-features

- `chapter-create` creates `spec/<NN>-<slug>.md` holding `# <Title>` and selects it.
- `chapter-rename` renames the chapter's file inline. The title stays, because it comes from the heading.
- `chapter-delete` removes the file after a confirmation dialog.

## How to get to it (user POV)

- Choose `New chapter` (the `+`) at the top of the contents column.
- Hover a chapter's row and choose its `Actions for <title>` menu, then `Rename file` or `Delete chapter`.

## Driving it with browser.mjs

Preconditions:

- Baseline. There is no chapter titled `Compost`.

- **Create.** Run `b click --role button --name "New chapter"`, `b fill --role textbox --name "New chapter title" --value Compost` and `b press --key Enter`. Then `b wait --role treeitem --name Compost` succeeds. `b url` ends in `#/s/03-compost#compost`. `ls "$WORKSPACE/spec"` lists `03-compost.md`, holding `# Compost`, and `git -C "$WORKSPACE" status --short` shows `?? spec/03-compost.md`.
- **Open the actions menu.** Run `b click --role treeitem --name Compost` first. That leaves the pointer on the row, which shows the actions button. Then run `b click --role button --name "Actions for Compost"`. The menu has `menuitem "Rename file"` and `menuitem "Delete chapter"`.
- **Rename.** With the menu open, run `b press --key ArrowDown` and `b press --key Enter`. A `textbox "Chapter file name"` holding `03-compost.md` replaces the row label. Run `b fill --role textbox --name "Chapter file name" --value 03-mulch.md` and `b press --key Enter`. `ls` shows `03-mulch.md`, still holding `# Compost`. The treeitem is still `Compost`, and `b url` follows to `#/s/03-mulch#compost`.
- **Delete.** Open the menu again as above, then run `b press --key ArrowDown`, `b press --key ArrowDown` and `b press --key Enter`. `b wait --role alertdialog --name "Delete this chapter?"` succeeds. The dialog reads `03-mulch.md is removed from disk.` and has `Cancel` and `Delete chapter`. Run `b click --role button --name "Delete chapter"`. `b wait --role treeitem --name Compost --gone` succeeds, `ls` no longer lists the file, and git status no longer shows it.
- **Proof.** Save `b snapshot --css 'nav[aria-label="Contents"]' --out chapters/tree-created.aria.txt` after creating, `b snapshot --css '[role=alertdialog]' --out chapters/delete-dialog.aria.txt` at the dialog, and `b screenshot --out chapters/after-delete.png` at the end.

## Gotchas

- **Product bug, found 2026-11-17 at `74daaae`: the menu's items cannot be clicked with a mouse.** The menu is a popover that lives inside the row's `.contents-actions` span. `src/styles/features/contents.css` gives that span `pointer-events: none` unless the row is hovered or has focus inside it. When the pointer crosses the gap from the row to the menu, the hover ends and the menu inherits `pointer-events: none`, so clicks land on the tree behind it. `b click --role menuitem --name "Rename file"` times out with "… intercepts pointer events". The keyboard path above works. Until the bug is fixed, report the mouse entry as failing; do not count the keyboard path as proof of it.
- A cold `b click --role button --name "Actions for Compost"` times out, because the button is invisible until its row is hovered. Click the treeitem first.
- Rename appends `.md` if you leave it off, and refuses a name another chapter has. Neither rename nor delete shows a success toast.
- The new file is numbered after the last chapter (`03-`). Assert that it exists, not its number, if the seed changes.
- In the `New chapter title` field, Escape clears and closes it, Enter on an empty field closes it without creating anything, and blur closes it only when it is empty.
