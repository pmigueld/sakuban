# Themes are named colour roles, and every pairing is measured for contrast

**A theme is a list of names.** Modern's list gives every role a value: the colours of surfaces, text and controls are the fields of `Colors` (`crates/sakuban-ui/src/theme/colors.rs`), and the faces, shapes and depths are in `Look` (`theme/look.rs` beside it). Every component reads these names and never states a colour, a face or a shadow of its own; only Sakuban's mark on the opening screen has fixed colours. The compiler holds the list to defining every name; that no component states a colour is a rule nothing checks. A colour pair, Catppuccin or Solarized, is a second set of values for Modern's colour roles and nothing else: Modern's shapes, faces and depths stay. What a list of values cannot say, such as a ruled card or a folder tab, would reshape an existing component; no component is drawn differently for a look today.

On 2026-11-29 the owner removed the Retro theme: Sakuban has one look, Modern, in its three colour sets. A stored preference of `retro` is ignored, so a reader who had chosen it loads Modern. The theme choice left the Appearance menu with it, since a choice of one is no choice at all; the menu and the stored preferences read one list of palettes.

**A palette is one entry in a list and two sets of colours.** `Palette` in `theme/preferences.rs` holds each palette's id and name, and `theme/colors.rs` holds a `Set` for its light side and one for its dark. A `Set` states only the colours a palette chooses; `Colors::of` makes every role from them, so the mixes are the same in all palettes. To add a palette: add it to `Palette`, write its two sets and name them in `set()`, raise `COUNT` in `theme/look.rs`, and add its two looks to `LOOKS` in `tests/kit/colors.rs`. The Appearance menu then offers it, the preferences accept and save it, and the contrast tests measure it. The compiler asks for the sets; it does not ask for `COUNT` or `LOOKS`.

**Two grounds.** The header and the contents column are another material with inks of their own. `Look::on_chrome()` gives the same roles with those values (`Ground::Chrome`), so a control needs no second set of rules, and what opens over them, such as a menu or a dialog, goes back to the page's (`on_page()`).

**Readable everywhere.** Text is at least 4.5:1 against whatever it sits on, and the edge of a control at least 3:1. `crates/sakuban-ui/tests/kit/colors.rs` lists the places where the interface puts one colour on another, at rest and in every state that changes the fill (a row under the pointer, a pressed button, a card out of the light, a line of a diff), and measures them all, in every palette, light and dark. The same file compares every role with the colour it had in the old interface's stylesheets (`colors.json` beside it). What no colour measurement could see is a rule for whoever writes a component: nothing weakens text with opacity, except a control that cannot be used and the context highlighting that dims what a model would not be sent, which is its whole purpose; and every kind of button names its own pressed fill (`Skin` in `kit/controls.rs`), so a filled one never takes the plain button's pressed face.

Consequences of that rule:

- On fills darker than a sheet (a chosen row in the comparison and in the margin, a selected tree item), tertiary text takes the secondary colour.
- Struck-through text in a word diff is tinted, and is not also greyed: greyed as well, it fell under 4.5:1 on the tint.
- A focus ring is Rune's own ring, 2 px wide in the focus colour, and not one of a control's shadows, so a control without a shadow has one too.
- A switch's track is faint by design; its edge is what shows a switch is there while it is off.

**Palettes.** Catppuccin (palette 1.8, catppuccin.com) and Solarized (ethanschoonover.com/solarized) use their published colours wherever a colour is readable in its role. Where it is not, the same hue is made darker in light or lighter in dark by the least amount that reaches 4.5:1 for text and 3:1 for a control's edge on every fill it can sit on. Solarized's own body text is only 4.1:1 in light, so its text is set one step stronger than it prescribes. The tables below record which palette colour fills each role; "from" marks a colour adjusted from that palette colour. The surfaces Solarized does not name (the margin, the desk in dark) are the ones the app's earlier Solarized themes used, except that the dark desk is a step darker (`#001f27`) for the reason given under the steps of light.

**The steps of light.** In the Columns view a card is solid, half lit or out of the light, and the desk lies behind all three (`card`, `card_near`, `card_far`, `desk`). Those four must read as steps, not as one surface. Measured as contrast between neighbours, Neutral light stood at 1.03, 1.03 and 1.04, with 1.10 from desk to card: a far card nearly vanished and the selection's parent barely stood out. Every Modern look now keeps at least 1.2 from desk to card, with the largest step next to the solid card: Neutral light 1.05, 1.06, 1.09 (1.22 in all), Neutral dark 1.04, 1.05, 1.11 (1.21), Latte 1.27, Mocha 1.49, Solarized 1.20 light and 1.32 dark. That is done with the desk and the card, not with new roles: Neutral's desk is darker in light and its card lighter in dark, Latte's card is lifted above its page (`#f9fafc`, lighter than `base`), Solarized's light card and dark desk move a step apart, and the half-lit and far mixes take less of the card (56% and 26%, from 62% and 30%). The desk's own text, the hint colour and the edges of controls were re-measured against the new fills and moved where they fell under their minimum. `tests/kit/colors.rs` holds every look to it: each step at least 1.03 and the whole at least 1.2.

**The accent is the reader's choice** and independent of the palette. Each set of colours says what each accent is, as a fill and as text (`accents` in its `Set`), and `Colors::of` takes the one in use. A swatch in the menu is drawn in the accent it names, in whichever colours are showing (`Colors::accents`). Each accent fill carries `on_accent` text at 4.5:1. A colour pair maps the four accents to its nearest hues: blue, green, mauve and peach for Catppuccin; blue, cyan, violet and yellow for Solarized.

## Appendix: the roles

What each of the main names is for, with its light value. A share such as "56% `raised` in `desk`" is mixed in OKLab (`share` in `theme/colors.rs`); the faces are the text styles of `Look`.

| Name | Light value | What it is |
| --- | --- | --- |
| `desk` | `#e6e9ef` | behind the page and the cards |
| `desk_ink` | `#4b515e` | text set straight on the desk |
| `page` | `#ffffff` | the sheet the document is set on |
| `panel` | `#f8f9fa` | the margin |
| `raised` | `#ffffff` | cards, fields, anything that sits on a surface |
| `ink` | `#0f1115` | text |
| `ink_2` | `#454b58` | secondary text |
| `ink_3` | `#5c6370` | hints and labels; still 4.5:1 on every surface above |
| `rule` | `#e5e7eb` | hairlines |
| `rule_strong` | `#cfd3da` | edges of controls and stronger dividers |
| `chrome` | `#fbfbfc` | the header and the contents column |
| `ok` | `#147237` | the status colours also read inside a chosen row, which is darker than a sheet |
| `viz` | `#2a78d6` | the one hue of meters and bars |
| `on_accent` | `#ffffff` | text on an accent fill |
| `accent` | `#2563eb` with Blue | the accent in use, as a fill … |
| `accent_ink` | `#1d4fc4` with Blue | … and as text on a surface |
| `focus` | `accent` | the focus outline |
| `text.ui` | Plus Jakarta Sans | the interface, card titles and panel headings |
| `text.document` | Source Serif 4 | the document |
| `text.code` | JetBrains Mono | code and figures |
| `card` | `raised` | a solid card |
| `card_near` | 56% `raised` in `desk` | a card half lit: beside or above the selection |
| `card_far` | 26% `raised` in `desk` | a card the selection has nothing to do with |
| `card_ink_far` | `ink_2` | text on a far card |
| `pop` | `raised` | menus, popovers, dialogs, toasts |
| `well` | `raised` | fields and anything text is typed or sunk into |
| `track` | `ink` at 7% | behind segments, meters, switches |
| `control` | `raised` | the face of a button |
| `control_active` | 9% `ink` in `raised` | held down, or kept pressed |
| `control_border` | `#7a808c` | the edge that makes a control out: 3:1 on every surface, unlike a hairline |
| `primary` | `accent` | the one button that carries the action |
| `quiet_hover` | `ink` at 6% | a borderless control under the pointer |
| `quiet_active` | `ink` at 11% | the same, pressed or chosen |
| `well_border` | `#7a808c` | likewise for a field, a checkbox, a switch |
| `thumb` | `raised` | the chosen segment, a switch's knob |
| `scrim` | `#0f1115` at 38% | over the window while a dialog is open |

In dark mode, `ink_3` is `#9095a2`: also 4.5:1 on a menu item under the pointer. Dark also sinks `well` to `panel`, so a field reads as recessed below the card it sits on, and draws `pop_border` with `rule_strong`.

## Appendix: Catppuccin

Only roles whose value is a palette colour, or was adjusted from one, are listed. "On chrome" is the value a role has in the header and the contents column.

| Name | Latte (light) | Mocha (dark) |
| --- | --- | --- |
| `desk` | `#dce0e8` crust | `#11111b` crust |
| `desk_ink` | `#54576f` from subtext1 | `#9399b2` overlay2 |
| `page` | `#eff1f5` base | `#1e1e2e` base |
| `panel` | `#e6e9ef` mantle | `#181825` mantle |
| `raised` | `#f9fafc` from base | `#313244` surface0 |
| `ink` | `#4c4f69` text | `#cdd6f4` text |
| `ink_2` | `#595c74` from subtext1 | `#bac2de` subtext1 |
| `ink_3` | `#5c5f76` from subtext0 | `#a6adc8` subtext0 |
| `rule` | `#ccd0da` surface0 | `#45475a` surface1 |
| `rule_strong` | `#bcc0cc` surface1 | `#585b70` surface2 |
| `chrome` | `#e6e9ef` mantle | `#181825` mantle |
| `ink` on chrome | `#4c4f69` text | `#cdd6f4` text |
| `ink_2` on chrome | `#585b73` from subtext1 | `#bac2de` subtext1 |
| `ink_3` on chrome | `#5d6076` from subtext0 | `#a6adc8` subtext0 |
| `rule` on chrome | `#ccd0da` surface0 | `#313244` surface0 |
| `code_bg` | `#dfe3eb` from mantle | `#11111b` crust |
| `ok` | `#0c6d00` from green | `#a6e3a1` green |
| `warn` | `#8d4e00` from yellow | `#f9e2af` yellow |
| `bad` | `#be022e` from red | `#fc94b1` from red |
| `info` | `#1159e8` from blue | `#89b4fa` blue |
| `viz` | `#1e66f5` blue | `#89b4fa` blue |
| `accent`, Blue | `#1e66f5` blue | `#89b4fa` blue |
| `accent_ink`, Blue | `#1058e7` from blue | `#89b4fa` blue |
| `accent`, Emerald | `#288813` from green | `#a6e3a1` green |
| `accent_ink`, Emerald | `#157500` from green | `#a6e3a1` green |
| `accent`, Violet | `#8839ef` mauve | `#cba6f7` mauve |
| `accent_ink`, Violet | `#8132e8` from mauve | `#cba6f7` mauve |
| `accent`, Amber | `#cd4a03` from peach | `#fab387` peach |
| `accent_ink`, Amber | `#b53b00` from peach | `#fab387` peach |
| `control_border` | `#7c7f93` overlay2 | `#7f849c` overlay1 |
| `well_border` | `#7c7f93` overlay2 | `#7f849c` overlay1 |
| `on_accent` |  | `#11111b` crust |
| `thumb` |  | `#45475a` surface1 |

## Appendix: Solarized

Only roles whose value is a palette colour, or was adjusted from one, are listed.

| Name | Light | Dark |
| --- | --- | --- |
| `desk` | `#eee8d5` base2 |  |
| `desk_ink` | `#4b6168` from base01 | `#859698` from base0 |
| `page` | `#fdf6e3` base3 | `#002b36` base03 |
| `ink` | `#073642` base02 |  |
| `ink_3` | `#52686f` from base01 | `#99a7a7` from base1 |
| `ink` on chrome | `#073642` base02 |  |
| `ink_3` on chrome | `#52686f` from base01 | `#93a1a1` base1 |
| `ok` | `#526600` from green | `#a5b92f` from green |
| `warn` | `#7e5700` from yellow | `#d5a92f` from yellow |
| `bad` | `#be0f11` from red | `#ff8f87` from red |
| `info` | `#016fb6` from blue | `#47acf3` from blue |
| `viz` | `#1f84cb` from blue | `#278cd3` from blue |
| `on_accent` | `#fdf6e3` base3 | `#002b36` base03 |
| `accent`, Blue | `#0d75bc` from blue | `#2f94db` from blue |
| `accent_ink`, Blue | `#006ab0` from blue | `#3ba0e7` from blue |
| `accent`, Emerald | `#057e75` from cyan | `#2aa198` cyan |
| `accent_ink`, Emerald | `#04746b` from cyan | `#33aaa1` from cyan |
| `accent`, Violet | `#6368bb` from violet | `#8287da` from violet |
| `accent_ink`, Violet | `#5a5fb2` from violet | `#8d92e5` from violet |
| `accent`, Amber | `#926a06` from yellow | `#b58900` yellow |
| `accent_ink`, Amber | `#876000` from yellow | `#bf9318` from yellow |
| `control_border` | `#7d8b8b` from base1 | `#687e85` from base01 |
| `well_border` | `#7d8b8b` from base1 | `#687e85` from base01 |
| `raised` | `#fffdf5` from base3 | `#073642` base02 |
