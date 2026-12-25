# Phase 1: how Rune works, and what that means for Sakuban

Read on 2026-12-25 from `anomalyco/rune` at `fe9b5cfd5409a32d66958d3ecad4645197ae2c75`, the revision Sakuban pins. Facts marked *checked* were run on this machine; the rest come from Rune's own guides and source.

## What Rune is

A Rust interface toolkit that draws everything itself, with no web view and no JavaScript. MIT, no release yet, no vendored crates, needs Rust 1.99.1. One view function runs on macOS, Linux, Windows and in a browser through WebAssembly.

| Question | Answer | Checked |
| --- | --- | --- |
| Does it build here? | `hello` and `rune-cli` build cold in 76 s and draw a frame | yes |
| Does Sakuban's skeleton build for the desktop? | yes, 44 s cold | yes |
| Does the same skeleton build for the browser and draw in one? | yes, 98 s cold, 38 MB unoptimised | yes |
| Does it package apps? | `rune bundle`: `.app`, `.dmg`, `.zip`, `.deb`, AppImage, `.tar.gz` | listed, not yet run |

## The model

- One owned state `S`. `view(&S, &mut Cx<S>) -> El` is pure and describes the whole window. Handlers are `|state: &mut S, tx: &mut Tx|`. There are no hooks, no effects and no selectors.
- Identity comes from `.key(..)`, unique among siblings. Focus, scroll and transitions follow the key.
- Work off the interface thread ends in a queue and a `Waker`; `AppSpec::poll` drains it and returns whether anything visible changed.
- `rune::machine` (`Effects`, `Attempt`, `Seq`) is the shape for interaction phases: an enum of states, a pure `on(event) -> effects`. It takes the place of XState.
- `App::headless_runtime` runs the real layout, input and accessibility tree without a window. This is what makes the interface testable first: click a key, send a key press, read the accessibility tree.
- The built app takes `--snap out.png --scene NAME --theme dark --size WxH`, which draws a named scene to a picture.

## From the old stack to the new one

| Old | New |
| --- | --- |
| React component, hook, context | function from state to `El` |
| Zustand-like store with `getState` | `AppState`, owned by the runtime |
| XState machine | `enum` with `on(event)`, using `rune::machine` |
| Fetch, server-sent events, tokens, loopback port | `Request` and `Reply` values, a call into the engine on a worker thread |
| Tauri shell, its bridge and the compiled Bun helper | one process |
| CSS variables and themes | a palette of named roles in `theme/` |
| Radix primitives | `rune-kit` components, or our own in `kit/` |
| `react-markdown` | `rune-kit` Markdown with HTML shown as text |
| `@tanstack/react-virtual` | `virtual_rows` |
| Vite build served by Express | a static folder with one WebAssembly file |
| Tauri bundler | `rune bundle` |

## What Rune does not give us

- **Folders in a browser.** No directory picker and no private file system. The web package calls the browser itself: a real folder where the browser offers one (Chromium), the browser's private storage elsewhere, with import and export of `.md` files everywhere.
- **Native menus off macOS.** Linux and the browser answer `Unsupported`. The app draws its own menu there.
- **A process engine.** Runs, git and isolation are ours, in `sakuban-engine`.

## Habits that bite

- Sibling keys must be unique. Row handlers capture a stable reference, never an index.
- Flex shrink starts at 0. A growing scroller needs a bounded height and `.min_h(0.0)`.
- Text stays on one line until `.wrap()`.
- `poll` returns true only when something visible changed, or the app never idles.
- A focused button answers Space; `.press_on_return()` adds Return. A focused text field takes keys first, so window shortcuts that must win go through the preview handler.
- The browser has no system fonts. Fonts are embedded and symbols are drawn as vectors.
- Hover is styling, not state.
- No file, process or git work on the interface thread.
- One text field above about 50 KB costs around 12 ms per key press. Editing one section is far below that; the raw chapter editor is the case to watch.
- `rustc` 1.99.1 on Apple silicon miscompiles Rune at optimisation level 1. Our profiles use 0 and 3 only.
- In the browser the `jspi` feature must stay off, or Safari and Firefox do not start. `rune` is therefore taken with `default-features = false` and the desktop package turns the defaults on. *Checked: the web build has no `jspi`.*

## Hazards in the port itself

- Revisions and file hashes run over UTF-16 code units, and `chars` counts are JavaScript string lengths. A revision must come out identical to the old one, or every recorded run reads as out of date.
- What is on disk stays compatible: `.sakuban/runs`, `~/.sakuban/config.json`, `state`, `worktrees`, the incoming queue. A run started by the old app must open in the new one.
- JavaScript regular expressions, `\s`, `trim`, `localeCompare` and `toLowerCase` differ from Rust's in small ways that decide section ids.
- A run outlives the app. The wrapper that records how an agent ended becomes the `sakuban` program itself, started with a hidden first argument.
