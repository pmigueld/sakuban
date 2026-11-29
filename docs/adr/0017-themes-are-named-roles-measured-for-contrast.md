# Themes are named colour roles, and every pairing is measured for contrast

**A theme is a list of names.** Modern's list (`src/styles/themes/modern.css`) gives every role a value: colours, faces, surfaces, shape, controls and depth. Every rule in `src/styles/kit` and `src/styles/features` reads these names and never states a colour, a face or a shadow of its own, and the list defines every name; `src/test/styles/themes.test.ts` holds both to that. A colour pair, Catppuccin or Solarized, is a second set of values for Modern's colour roles and nothing else: Modern's shapes, faces and depths stay. What a list of values cannot say, such as a ruled card or a folder tab, would be in the `looks` layer and reshape an existing component; no component has markup of its own for the look. No stylesheet uses that layer today.

On 2026-11-29 the owner removed the Retro theme: Sakuban has one look, Modern, in its three colour sets. A stored preference of `retro` is ignored, so a reader who had chosen it loads Modern. The theme choice left the Appearance menu with it, since a choice of one is no choice at all; the menu, the machine and the contrast tests now read one registry of palettes.

**A palette is one registry entry and one stylesheet.** `src/features/theme/appearance.ts` exports `PALETTES`, and each entry is the palette's id, its name and the two meta colours the browser paints its own chrome with, one for light and one for dark. The default, Neutral, takes its roles from `modern.css`; every other palette is `src/styles/themes/modern-<id>.css` with `:root.palette-<id>` and `:root.palette-<id>.dark` blocks. To add a palette: write that stylesheet with the colour roles it changes, add one entry to `PALETTES`, and the Appearance menu offers it, the preferences machine accepts and saves it, and the contrast tests measure it — `src/test/styles/looks.ts` builds its looks and pairs from the registry, so `themes.test.ts` and the property tests need no change.

**Layers.** In order, lowest first: `ui-sdk, theme, base, components, looks, utilities` (`src/styles/index.css`). UI SDK's own behavioural CSS is first, so everything of ours wins over it. `looks` sits above `components` so a look can reshape a component, and below `utilities` so a class on an element still has the last word. The header and the contents column are another material with inks of their own (`.on-chrome`): inside that scope the ordinary roles take those values, so a control needs no second set of rules. Both scopes are in the base layer so a component's own colour still wins over theirs. A class is not named `contents`, because that is a Tailwind utility (`display: contents`) and a utility beats a component.

**Readable everywhere.** Text is at least 4.5:1 against whatever it sits on, and the edge of a control at least 3:1. `src/test/styles/looks.ts` lists every place the stylesheets put one colour on another, at rest and in every state that changes the fill (a row under the pointer, a pressed button, a card out of the light, a line of a diff), and `themes.test.ts` measures them all, in every palette the registry holds, light and dark. What no colour measurement could see is guarded separately (`src/test/styles/guards.ts`): no stylesheet or component weakens text with opacity, except a control that cannot be used and the context highlighting that dims what a model would not be sent, which is its whole purpose; and a filled button must say what it looks like when pressed from the keyboard, or it would take the plain button's pressed face.

Consequences of that rule in the stylesheets:

- On fills darker than a sheet (the compare header, the margin's chosen row, a selected tree item), tertiary text takes the secondary colour.
- Struck-through text in a word diff is tinted, and is not also greyed: greyed as well, it fell under 4.5:1 on the tint.
- A focus ring is an outline, not a box-shadow: `--well-shadow` is a list the stylesheet may set to `none`, and a list that begins with `none` is invalid, so the ring would be dropped with it.
- A switch's track is faint by design; its edge is what shows a switch is there while it is off.

**Palettes.** Catppuccin (palette 1.8, catppuccin.com) and Solarized (ethanschoonover.com/solarized) use their published colours wherever a colour is readable in its role. Where it is not, the same hue is made darker in light or lighter in dark by the least amount that reaches 4.5:1 for text and 3:1 for a control's edge on every fill it can sit on. Solarized's own body text is only 4.1:1 in light, so its text is set one step stronger than it prescribes. The tables below record which palette colour fills each role; "from" marks a colour adjusted from that palette colour. The surfaces Solarized does not name (the margin, the desk in dark) are the ones the app's earlier Solarized themes used, except that the dark desk is a step darker (`#001f27`) for the reason given under the steps of light.

**The steps of light.** In the Columns view a card is solid, half lit or out of the light, and the desk lies behind all three (`--surface-card`, `--surface-card-near`, `--surface-card-far`, `--desk`). Those four must read as steps, not as one surface. Measured as contrast between neighbours, Neutral light stood at 1.03, 1.03 and 1.04, with 1.10 from desk to card: a far card nearly vanished and the selection's parent barely stood out. Every Modern look now keeps at least 1.2 from desk to card, with the largest step next to the solid card: Neutral light 1.05, 1.06, 1.09 (1.22 in all), Neutral dark 1.04, 1.05, 1.11 (1.21), Latte 1.27, Mocha 1.49, Solarized 1.20 light and 1.32 dark. That is done with the desk and the card, not with new roles: Neutral's desk is darker in light and its card lighter in dark, Latte's card is lifted above its page (`#f9fafc`, lighter than `base`), Solarized's light card and dark desk move a step apart, and the half-lit and far mixes take less of the card (56% and 26%, from 62% and 30%). The desk's own text, the hint colour and the edges of controls were re-measured against the new fills and moved where they fell under their minimum. `themes.test.ts` holds every look to it: each step at least 1.03 and the whole at least 1.2.

**The accent is the reader's choice** and independent of the palette. Each set of colours says what each accent is; the `[data-accent]` rules at the end of `modern.css` say which one is in use. They match any element, so a swatch in the menu is drawn in the accent it names, in whichever colours are showing. Each accent fill carries `--on-accent` text at 4.5:1. A colour pair maps the four accents to its nearest hues: blue, green, mauve and peach for Catppuccin; blue, cyan, violet and yellow for Solarized.

## Appendix: the roles

What each of Modern's names is for, with its light value.

| Name | Light value | What it is |
| --- | --- | --- |
| `--desk` | `#e6e9ef` | behind the page and the cards |
| `--desk-ink` | `#4b515e` | text set straight on the desk |
| `--page` | `#ffffff` | the sheet the document is set on |
| `--panel` | `#f8f9fa` | the margin |
| `--raised` | `#ffffff` | cards, fields, anything that sits on a surface |
| `--ink` | `#0f1115` | text |
| `--ink-2` | `#454b58` | secondary text |
| `--ink-3` | `#5c6370` | hints and labels; still 4.5:1 on every surface above |
| `--rule` | `#e5e7eb` | hairlines |
| `--rule-strong` | `#cfd3da` | edges of controls and stronger dividers |
| `--chrome` | `#fbfbfc` | the header and the contents column |
| `--ok` | `#147237` | the status colours also read inside a chosen row, which is darker than a sheet |
| `--viz` | `#2a78d6` | the one hue of meters and bars |
| `--on-accent` | `#ffffff` | text on an accent fill |
| `--accent-blue` | `#2563eb` | each accent the reader can choose, as a fill … |
| `--accent-blue-ink` | `#1d4fc4` | … and as text on a surface |
| `--accent` | `var(--accent-blue)` | the one in use: see the end of this file |
| `--focus` | `var(--accent)` | the focus outline |
| `--font-ui` | `var(--face-sans)` | the interface |
| `--font-doc` | `var(--face-serif)` | the document |
| `--font-code` | `var(--face-mono)` | code and figures |
| `--font-display` | `var(--face-sans)` | card titles and panel headings |
| `--surface-chrome` | `var(--chrome)` | the header |
| `--surface-sidebar` | `var(--chrome)` | the contents column |
| `--surface-panel` | `var(--panel)` | the margin |
| `--surface-card-near` | `color-mix(in oklab, var(--raised) 56%, var(--desk))` | a card half lit: beside or above the selection |
| `--surface-card-far` | `color-mix(in oklab, var(--raised) 26%, var(--desk))` | a card the selection has nothing to do with |
| `--card-ink-far` | `var(--ink-2)` | text on a far card |
| `--surface-pop` | `var(--raised)` | menus, popovers, dialogs, toasts |
| `--surface-well` | `var(--raised)` | fields and anything text is typed or sunk into |
| `--surface-track` | `color-mix(in oklab, var(--ink) 7%, transparent)` | behind segments, meters, switches |
| `--control-bg` | `var(--raised)` | the face of a button |
| `--control-bg-active` | `color-mix(in oklab, var(--ink) 9%, var(--raised))` | held down, or kept pressed |
| `--control-border` | `#7a808c` | the edge that makes a control out: 3:1 on every surface, unlike a hairline |
| `--primary-bg` | `var(--accent)` | the one button that carries the action |
| `--quiet-hover` | `color-mix(in oklab, var(--ink) 6%, transparent)` | a borderless control under the pointer |
| `--quiet-active` | `color-mix(in oklab, var(--ink) 11%, transparent)` | the same, pressed or chosen |
| `--well-border` | `#7a808c` | likewise for a field, a checkbox, a switch |
| `--thumb-bg` | `var(--raised)` | the chosen segment, a switch's knob |
| `--chrome-shadow` | `none` | under the header |
| `--scrim` | `rgb(15 17 21 / 0.38)` | over the page while a dialog is open |

In dark mode, `--ink-3` is `#9095a2`: also 4.5:1 on a menu item under the pointer. Dark also sinks `--surface-well` to `var(--panel)`, so a field reads as recessed below the card it sits on, and draws `--pop-border` with `var(--rule-strong)`.

## Appendix: Catppuccin

Only roles whose value is a palette colour, or was adjusted from one, are listed.

| Name | Latte (light) | Mocha (dark) |
| --- | --- | --- |
| `--desk` | `#dce0e8` crust | `#11111b` crust |
| `--desk-ink` | `#54576f` from subtext1 | `#9399b2` overlay2 |
| `--page` | `#eff1f5` base | `#1e1e2e` base |
| `--panel` | `#e6e9ef` mantle | `#181825` mantle |
| `--raised` | `#f9fafc` from base | `#313244` surface0 |
| `--ink` | `#4c4f69` text | `#cdd6f4` text |
| `--ink-2` | `#595c74` from subtext1 | `#bac2de` subtext1 |
| `--ink-3` | `#5c5f76` from subtext0 | `#a6adc8` subtext0 |
| `--rule` | `#ccd0da` surface0 | `#45475a` surface1 |
| `--rule-strong` | `#bcc0cc` surface1 | `#585b70` surface2 |
| `--chrome` | `#e6e9ef` mantle | `#181825` mantle |
| `--chrome-ink` | `#4c4f69` text | `#cdd6f4` text |
| `--chrome-ink-2` | `#585b73` from subtext1 | `#bac2de` subtext1 |
| `--chrome-ink-3` | `#5d6076` from subtext0 | `#a6adc8` subtext0 |
| `--chrome-rule` | `#ccd0da` surface0 | `#313244` surface0 |
| `--code-bg` | `#e6e9ef` mantle | `#181825` mantle |
| `--ok` | `#0c6d00` from green | `#a6e3a1` green |
| `--warn` | `#8d4e00` from yellow | `#f9e2af` yellow |
| `--bad` | `#be022e` from red | `#fc94b1` from red |
| `--info` | `#1159e8` from blue | `#89b4fa` blue |
| `--viz` | `#1e66f5` blue | `#89b4fa` blue |
| `--accent-blue` | `#1e66f5` blue | `#89b4fa` blue |
| `--accent-blue-ink` | `#1058e7` from blue | `#89b4fa` blue |
| `--accent-emerald` | `#288813` from green | `#a6e3a1` green |
| `--accent-emerald-ink` | `#157500` from green | `#a6e3a1` green |
| `--accent-violet` | `#8839ef` mauve | `#cba6f7` mauve |
| `--accent-violet-ink` | `#8132e8` from mauve | `#cba6f7` mauve |
| `--accent-amber` | `#cd4a03` from peach | `#fab387` peach |
| `--accent-amber-ink` | `#b53b00` from peach | `#fab387` peach |
| `--control-border` | `#7c7f93` overlay2 | `#7f849c` overlay1 |
| `--well-border` | `#7c7f93` overlay2 | `#7f849c` overlay1 |
| `--on-accent` |  | `#11111b` crust |
| `--thumb-bg` |  | `#45475a` surface1 |

## Appendix: Solarized

Only roles whose value is a palette colour, or was adjusted from one, are listed.

| Name | Light | Dark |
| --- | --- | --- |
| `--desk` | `#eee8d5` base2 |  |
| `--desk-ink` | `#4b6168` from base01 | `#859698` from base0 |
| `--page` | `#fdf6e3` base3 | `#002b36` base03 |
| `--ink` | `#073642` base02 |  |
| `--ink-3` | `#52686f` from base01 | `#99a7a7` from base1 |
| `--chrome-ink` | `#073642` base02 |  |
| `--chrome-ink-3` | `#52686f` from base01 | `#93a1a1` base1 |
| `--ok` | `#526600` from green | `#a5b92f` from green |
| `--warn` | `#7e5700` from yellow | `#d5a92f` from yellow |
| `--bad` | `#be0f11` from red | `#ff8f87` from red |
| `--info` | `#016fb6` from blue | `#47acf3` from blue |
| `--viz` | `#1f84cb` from blue | `#278cd3` from blue |
| `--on-accent` | `#fdf6e3` base3 | `#002b36` base03 |
| `--accent-blue` | `#0d75bc` from blue | `#2f94db` from blue |
| `--accent-blue-ink` | `#006ab0` from blue | `#3ba0e7` from blue |
| `--accent-emerald` | `#057e75` from cyan | `#2aa198` cyan |
| `--accent-emerald-ink` | `#04746b` from cyan | `#33aaa1` from cyan |
| `--accent-violet` | `#6368bb` from violet | `#8287da` from violet |
| `--accent-violet-ink` | `#5a5fb2` from violet | `#8d92e5` from violet |
| `--accent-amber` | `#926a06` from yellow | `#b58900` yellow |
| `--accent-amber-ink` | `#876000` from yellow | `#bf9318` from yellow |
| `--control-border` | `#7d8b8b` from base1 | `#687e85` from base01 |
| `--well-border` | `#7d8b8b` from base1 | `#687e85` from base01 |
| `--raised` | `#fffdf5` from base3 | `#073642` base02 |
