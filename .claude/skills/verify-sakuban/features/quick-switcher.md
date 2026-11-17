# Find with the quick switcher

A user finds any chapter or section by its title, its id or file key, or words in its text, and jumps to it.

## Sub-features

- `find-open` opens the switcher from the header button or Cmd+K, including from inside a section editor.
- `find-title` matches chapter and section titles.
- `find-key` matches a chapter's file key, e.g. `02-`.
- `find-text` matches words in a section's body.
- `find-rank` orders results by chapter title, chapter key, section title, section id, then body text.
- `find-jump` selects the chosen result and puts it in the URL. Escape closes without moving.

## How to get to it (user POV)

- Choose `Find ⌘K` in the header.
- Press Cmd+K (or Ctrl+K) anywhere except the contents column's rename field. Pressing it again closes the switcher.

## Driving it with browser.mjs

Preconditions:

- Baseline.

- **Open from the header.** Run `b click --role button --name "Find ⌘K"`. `b snapshot --css '[role=dialog]'` shows `dialog "Find a chapter or section"` with `combobox "Find a chapter, a section, or some text"`, and exactly two options: `Garden 01-garden.md Chapter` `[selected]` and `Tools 02-tools.md Chapter`.
- **Match body text.** Run `b type --value wheelbarrow` and `b wait --text "1 result"`. The only option is `Tools The tool shed holds a trowel, a hose and a wheelbarrow. Tools`.
- **Jump.** Run `b press --key Enter` and `b wait --role dialog --name "Find a chapter or section" --gone`. `b url` ends in `#/s/02-tools#tools`.
- **Ranking.** Run `b press --key Meta+k`, `b type --value ar` and `b wait --text "4 results"`. The options come in this order:
  1. `Garden 01-garden.md Chapter`
  2. `Harvest 01-garden#harvest Garden`
  3. `Watering Beds are watered at dawn. A bed with seedlings is watered twice. Garden`
  4. `Tools The tool shed holds a trowel, a hose and a wheelbarrow. Tools`
- **Escape.** Run `b press --key Escape`. The dialog closes, and `b url` still ends in `#/s/02-tools#tools`.
- **File key.** Run `b press --key Meta+k` and `b type --value 02-`. The only option is `Tools 02-tools.md Chapter`. Press Escape.
- **From inside an editor.** Run `b click --role heading --name Beds --dbl` and `b wait --role textbox --name "Section source"`. Then `b press --key Meta+k` opens the dialog. Then `b press --key Escape` closes it, and the editor is still open.
- **Title match and jump.** Run `b press --key Meta+k` and `b type --value lending`. The only option is `Lending 02-tools#lending Tools`. Run `b press --key Enter`. The editor closes, `b url` ends in `#/s/02-tools#lending`, and `git -C "$WORKSPACE" status --short` is empty, because the unchanged draft writes nothing.
- **Proof.** Save `b snapshot --css '[role=dialog]' --out quick-switcher/results.aria.txt` while the results are showing, `--out quick-switcher/ranking.aria.txt` for the ranking, and `b screenshot --out quick-switcher/jumped.png` after the jump.

## Gotchas

- The result count (`1 result`, `4 results`) is announced in a hidden page-level status region, outside the dialog, about half a second after typing. A dialog snapshot never contains it, so use `b wait --text`. The region keeps its last text across searches, so a second search with the same count passes stale. Read the options instead.
- The first option is selected, so Enter takes the top hit. Check the listbox before pressing it.
- Typing a chapter title (e.g. `tools`) lists only the chapter, not its same-titled first section.
- Jumping while editing another section saves and closes that editor. Jumping from the Ledger switches to the document.
- Below 768 px wide the header button is named `⌘K` only. The harness window is 1440×900.
