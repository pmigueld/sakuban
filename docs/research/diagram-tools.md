# What diagram tools need from a host

Research for issue #49, done on 2026-12-20 against Sakuban commit `f3291d1`. It records facts and limits. How a Diagram is stored, how an agent receives it and how it counts towards a revision are decided elsewhere.

Claims link to official documentation or the tool's own source. **Ran** marks something I ran myself, in a throwaway folder outside the repository: Bun 1.5.0, headless Chromium, and Playwright's WebKit 27.2. None of it ran in a real Tauri window.

| Tool | Version covered | Also read |
| --- | --- | --- |
| tldraw | 5.7.0 (2026-12-02) | main at `4ef85f27`, and a 5.8.0 preview build ("next") |
| Excalidraw | 0.18.1 (2026-04-20) | main at `9743fa54`, the `next` build of 2026-12-17, `@excalidraw/utils` 0.1.10 |
| Mermaid | 13.0.0 (2026-12-16, four days old) | main at `238386f4` |

## 1. Short answer

- **tldraw's licence does not allow an MIT app to ship it for general use without keys.** Its default terms cover development only, and its documentation says an open source project's downstream users each need their own licence. Excalidraw and Mermaid are MIT, with no key and no watermark.
- **Only Mermaid makes a preview in Bun with no browser at all.** Excalidraw can with a small stand-in for the browser's document, through a separate package. tldraw 5.7.0 needs a browser.
- **Mermaid is plain text; the other two are JSON.** Moving one shape changes 4 lines in an Excalidraw file. A `.tldr` file is written on a single line, and opening and saving it without an edit still changes it.
- **Mermaid has no visual editor.** Excalidraw and tldraw are editors first, and cost about 410 to 610 KB of compressed JavaScript.
- **All three work under Sakuban's current content policy**, with gaps: fonts and icons must be served by Sakuban, and tldraw's pattern fill draws as a solid colour.
- **Sakuban sees only `.md` files.** A separate drawing file would reach a run's worktree, but changing it would not move the revision, and an agent's edit to it could not be accepted as a proposal.

## 2. Comparison

Sources are in section 3.

| | tldraw 5.7.0 | Excalidraw 0.18.1 | Mermaid 13.0.0 |
| --- | --- | --- | --- |
| **Document** | `.tldr`, JSON: a schema and a list of records | `.excalidraw`, JSON: elements, app state, files | Plain text |
| **Stability** | Older files are migrated on load; newer ones are refused. Monthly releases may break the API | Format `version: 2`; missing fields are filled in on load | Same flowchart grammar as v12, but v13 draws it differently by default |
| **Git diff** | Poor: one line, plus view state | Fair: indented, 4 lines for a moved shape, 3 of them bookkeeping on every edit | Good: the source is the diff |
| **Size as text** (ran) | 4,140 characters for two labelled shapes and an arrow | 4,594 characters for the same | 165 characters for a larger five-node flowchart |
| **SVG preview in Bun** (ran) | No. The next version can, without fonts and with labels as HTML | Only with `@excalidraw/utils` and a stand-in document | Yes |
| **PNG in Bun**, through resvg (ran) | Shapes only; labels are lost | Yes, if given the font file | Yes, with static colours |
| **React** | Component with editor | Component with editor; React 17 to 19 | No component; returns an SVG string |
| **JavaScript loaded, gzip** (ran) | ~613 KB, plus 15 KB CSS | ~411 KB, plus 730 KB on first SVG export | ~189 KB for a flowchart |
| **Content policy** | Wants `blob:` images; fonts, icons and translations come from its CDN unless self-hosted | Wants WASM for smaller exports; fonts come from a CDN unless self-hosted | Nothing extra |
| **Licence** | Own licence; key needed in production | MIT | MIT |
| **What a model can read** | JSON with labels and positions; an image shows the layout | The same | The source itself, or a text drawing |

Sizes are for my test pages. The tldraw and Excalidraw pages include React, which Sakuban already loads.

## 3. Each tool

### tldraw

**Licence**

The [licence][tl-lic] allows you to "Bundle the Software with your own projects" and to "Use the Software in Development Environments". Its conditions include:

> Not to use the Software in Production Environments.

> Not to disable, change, or interfere with the Software's License Key enforcement.

> Not to make the Software available under a license that supersedes or negates the effect of this License.

> To include a verbatim copy of this License in any distribution of the Software.

Production includes any deployment "where the software is used to provide functionality to end users, customers, or the public". On open source projects, the [documentation][tl-lic-doc] says:

> you may do so but the SDK itself must remain under its original license. This means that you and your downstream users will require their own trial, commercial, or hobby license in order to use the SDK in production.

| Key | Terms ([licence page][tl-lic-doc], [key page][tl-key]) |
| --- | --- |
| Trial | Free for 100 days, one per commercial unit |
| Hobby | Non-commercial projects, at tldraw's discretion; keeps the "made with tldraw" watermark |
| Commercial | No watermark; price not published |

- **Without a key in production, the editor disappears after 5 seconds** ([source][tl-timeout]). Ran: this happened in Chromium at `http://tauri.localhost`, the address Tauri uses on Windows.
- The check treats plain `http:` pages and loopback addresses as development, and a production Tauri window as production ([source][tl-manager]). So the `sakuban` command on localhost would show only a watermark, while the built desktop app would lose the editor. The licence text applies to both.
- Without a key, or with a trial key, production use sends a request to tldraw's CDN that includes the page address. For hobby keys, the [licence page][tl-lic-doc] says nothing is sent by default, while the [key page][tl-key] and the [source][tl-manager] say it is. Sakuban's policy blocks the request (ran).
- Six packages are MIT, including [`@tldraw/tlschema`][tl-schema], which defines the records, and `@tldraw/store`. Reading or checking a drawing does not need the licensed editor. `tldraw`, `@tldraw/editor`, `@tldraw/mermaid` and `@tldraw/assets` are under the tldraw licence.

**Document**

- A file holds a format version, a schema and all records, written with `JSON.stringify` and no indentation ([source][tl-file]). tldraw's own VS Code extension indents it with tabs ([source][tl-vscode]).
- On opening, older files are migrated and files in a newer format are refused. Images are embedded as base64 when they can be ([source][tl-file]).
- The file also holds view state: camera, selection, window size and user. The editor can [split a snapshot][tl-persist] into `document` and `session`, and suggests saving only the first.
- Minor versions come monthly and "may contain breaking changes" ([releases][tl-releases]).
- **Ran:** moving a shape by 10 px changed only its `x`, but git shows the whole file as changed. Opening and saving with no edit added a user record and changed window fields.

**Preview**

- Export to SVG or PNG runs in a browser. In Bun with a simulated DOM, the editor opened but SVG export failed (ran).
- The next release adds [`getSvgJsx`][tl-next], which exports "without mounting React in the DOM". It worked in Bun with a simulated DOM (ran), but embeds no fonts and puts labels in HTML inside the SVG. resvg drew the shapes and left the labels out.

**In the page**

- Fonts, icons and translations load from tldraw's CDN unless [served by the app][tl-install]. `@tldraw/assets` is 3.8 MB.
- **Ran:** with those served locally, it worked under Sakuban's policy in both engines, and so did PNG and SVG export. `blob:` images were blocked, so pattern fill came out solid.

**For a model:** tldraw's [AI guide][tl-ai] suggests sending both: "the image shows spatial relationships and styling, and the structured data gives exact text and positions."

### Excalidraw

**Licence:** [MIT][ex-lic]. No key or watermark.

**Document**

- JSON indented by two spaces, with `type`, `version`, `source`, `elements`, `appState` and `files` ([schema][ex-schema], [source][ex-json]). Images are embedded as data URLs in `files`.
- On opening, a missing property "will be set to its default value" ([documentation][ex-restore]).
- `source` is the page's address unless `window.EXCALIDRAW_EXPORT_SOURCE` is set ([documentation][ex-utils]). Without it, the same drawing saved from the web and desktop apps would differ.
- **Ran:** moving a shape by 10 px changed 4 lines: `x`, `version`, `versionNonce` and `updated`. Opening and saving with no edit changed only `source`. The `next` build also added fields and rewrote arrow bindings on elements that were not touched.

**Preview**

- The main package cannot be imported in Bun; it expects `window` (ran).
- The separate `@excalidraw/utils` 0.1.10 takes the document to draw in as an option, "e.g. `linkedom`" ([changelog][ex-change]). **Ran:** this produced an SVG in Bun, identical each time, at 4 KB without fonts and 8 KB with them. With fonts embedded, the Bun process did not exit on its own.
- resvg ignored the embedded font, and drew the right one only when given the font file (ran).

**In the page**

- Fonts load from a CDN unless [copied into the app][ex-install], which is 13 MB.
- **Ran:** with fonts served locally, the editor worked under Sakuban's policy in both engines. The policy blocks the WASM that trims fonts, so an exported SVG carries the whole font: 37 KB instead of 8 KB.

**Coming change:** the main branch has large unreleased breaking changes. `exportToSvg`, `exportToBlob` and `exportToCanvas` become one `exportScene` ([changelog][ex-change]), which `@excalidraw/utils` already ships. I found no date for the next stable release.

**For a model:** labels are easy to pull out of the JSON, but a list of labels loses what the arrows connect. Mermaid text can be turned into an Excalidraw drawing with [an MIT package][ex-mermaid].

### Mermaid

**Licence:** [MIT][mm-lic]. No key or watermark.

**Document**

- Plain text, 34 [diagram types][mm-packages]. v13 is a rewrite. Its flowchart parser "accepts exactly the v12 language" ([migration notes][mm-migrate-dev]).
- The same text draws differently in v13: there is a new default theme, and the old one is now called `classic` ([migration guide][mm-migrate]). Hand-drawn style, maths, icons and HTML labels moved to separate plugins.

**Preview**

- v13 "renders diagrams from text without a browser DOM" and has "zero third-party runtime dependencies" ([README][mm-readme]).
- `deterministic: true` is documented as giving "byte-identical SVG output across machines" ([usage][mm-usage]). **Ran** in Bun, on one machine: a five-node flowchart took about 42 ms the first time, and repeats were identical. The id passed to `render` is part of the output, so a different id gives different text.
- The documentation also warns that rendering without a DOM "is currently in beta and may have issues with fonts and non-ASCII text" ([web workers][mm-worker]).
- Colours use recent CSS by default. `output: { cssVariables: false }` writes plain colours for tools outside a browser ([usage][mm-usage]). **Ran:** with it, resvg produced a correct PNG.
- [Pele][pele], an MIT renderer from Obsidian, also draws Mermaid text with no dependencies. It worked in Bun in about 7 ms (ran). It uses its own layout, so its drawings look different.

**In the page**

- Ran: no policy violations in either engine, inline or as an image.
- Its [security page][mm-security] says the output is "safe to insert into a page without a sanitizer". Where the page's CSS could affect a drawing, it suggests `<img src="data:image/svg+xml,...">`.

**For a model:** the source is already text, at about 42 tokens for a five-node flowchart by Sakuban's estimate. Two shapes and an arrow took more than 1,000 in either JSON format. `format: 'ascii'` also draws a diagram as text (ran).

I did not test how well any model understands these formats.

## 4. How Obsidian does it

| | Stored as | Referred to by |
| --- | --- | --- |
| **Mermaid** | A ` ```mermaid ` block inside the note ([help][ob-format]) | Nothing; it is in the note |
| **Canvas** | A separate `.canvas` file in the open, MIT [JSON Canvas][jsoncanvas] format: nodes with positions and sizes, and edges | `![[My canvas.canvas]]` ([help][ob-embed]) |
| **Excalidraw plugin** 2.30.1 | A separate markdown file, `name.excalidraw.md` | `![[name.excalidraw]]`, with an optional width |

- An embedded canvas is only an outline: "Embedded canvases display shapes but not the text inside cards" ([help][ob-embed]).
- The plugin's file has readable text first, then the drawing. `## Text Elements` lists every label, so the note can be searched and linked to; `## Drawing` holds the scene ([source][obx-file]).
- The plugin compresses that scene by default ([source][obx-settings]), so its git diff is unreadable unless the setting is off.
- It can also save an SVG or PNG beside the drawing; this is off by default ([source][obx-settings]).
- The plugin is [AGPL-3.0][obx-lic]. Its file layout can be learned from, but its code cannot be copied into an MIT app.

## 5. What collides with Sakuban today

**Files**

- Reading, writing and listing a specification accept only `.md` ([workspace.ts][sk-workspace]), and so do changes queued by outside programs ([queue.ts][sk-queue]).
- Every `.md` file under `spec/` is a chapter, so an Obsidian-style `flow.excalidraw.md` would appear as one.

**Runs**

- A drawing file under `spec/` is copied into a run's worktree, because the snapshot takes the whole folder ([engine.ts][sk-snapshot]).
- The revision covers only section text ([context.ts][sk-context]). Changing a separate drawing file does not mark runs as out of date, though the agent would see the new file.
- If an agent changes a drawing file, it is listed among the run's specification files but left out of its proposals, which take only text `.md` files ([engine.ts][sk-proposals]). The author could see the change but not accept it.
- A Mermaid block already works here: it is section text, so it is in the context and moves the revision (ran).

**References**

Ran through Sakuban's own parser:

| Written in a section | Today |
| --- | --- |
| `![[flow.excalidraw]]` | Taken as a link to a chapter of that name, so it counts as broken |
| `![flow](diagrams/flow.svg)` | Not a link; the text stays in the context. The image does not show, because the server has no route for files in `spec/` ([index.ts][sk-index]) |
| A ` ```mermaid ` block | Shown as plain code; any `[[link]]` inside it is ignored |

**Preview and page**

- **`data:` images work and `blob:` images are blocked**, in both engines (ran). The policy is in [index.ts][sk-csp] and [tauri.conf.json][sk-tauri].
- The same Excalidraw SVG loses its embedded font when placed inline, and keeps it inside an `<img>` (ran). `font-src 'self'` blocks fonts written as `data:` addresses.
- [ADR 0002][sk-adr2] says the page turns no untrusted text into markup. Placing a tool's SVG inline would be an exception; an `<img>` would not.
- The desktop bridge returns only text ([bridge.ts][sk-bridge]), so a PNG would have to be encoded as text. An SVG already is.
- The desktop app supports macOS 11 and up. Mermaid's default colours need Safari 18 for full support ([browser data][mdn-color]). Plain colours avoid this.

**Agents**

- Every built-in agent receives the context as text. No adapter attaches an image.
- The tools themselves can take one: the installed help lists `--image` for Codex 0.179.0, `--file` for opencode 2.4.5, and `@image.png` for Pi. I did not try any of them.
- Claude accepts [JPEG, PNG, GIF and WebP][claude-vision]. SVG is not on that list, so an SVG preview would reach it as source text, not as a picture.

## 6. Open questions

**Not confirmed**

- What tldraw charges, whether a free desktop app could get a hobby or native key, and how a key would cover `tauri://` addresses and changing localhost ports. Only tldraw can answer these.
- How any of the editors behave in a real Tauri window, especially on older macOS versions.
- Whether old tldraw or Excalidraw files really load unchanged in new versions. I read the migration code but did not try old files.
- Whether Bun rendering, or resvg (MPL-2.0, a native module), works inside the compiled desktop helper.
- How Mermaid draws non-ASCII labels without a browser, given its own warning.

**For the later tickets**

- If a revision covers a drawing, does it cover the raw file or only its meaning? Raw bytes would mark runs out of date when a `.tldr` file is merely opened and saved.
- If previews are saved, who updates them when an agent edits the drawing outside the app? Only Mermaid can be redrawn anywhere without extra parts.
- Must a Diagram be editable by hand? Mermaid meets every current limit but offers only text editing.
- How are two versions compared in review? A text diff works for Mermaid, partly for Excalidraw, and not for `.tldr` as tldraw writes it.

[tl-lic]: https://github.com/tldraw/tldraw/blob/v5.7.0/LICENSE.md
[tl-lic-doc]: https://github.com/tldraw/tldraw/blob/v5.7.0/apps/docs/content/community/license.mdx
[tl-key]: https://github.com/tldraw/tldraw/blob/v5.7.0/apps/docs/content/sdk-features/license-key.mdx
[tl-timeout]: https://github.com/tldraw/tldraw/blob/v5.7.0/packages/editor/src/lib/license/LicenseProvider.tsx#L39
[tl-manager]: https://github.com/tldraw/tldraw/blob/v5.7.0/packages/editor/src/lib/license/LicenseManager.ts#L221-L245
[tl-schema]: https://github.com/tldraw/tldraw/blob/v5.7.0/packages/tlschema/LICENSE.md
[tl-file]: https://github.com/tldraw/tldraw/blob/v5.7.0/packages/tldraw/src/lib/utils/tldr/file.ts#L150-L255
[tl-vscode]: https://github.com/tldraw/tldraw/blob/v5.7.0/apps/vscode/extension/src/TldrawDocument.ts#L118
[tl-persist]: https://github.com/tldraw/tldraw/blob/v5.7.0/apps/docs/content/docs/persistence.mdx?plain=1#L45-L53
[tl-releases]: https://github.com/tldraw/tldraw/blob/v5.7.0/RELEASES.md
[tl-next]: https://github.com/tldraw/tldraw/blob/4ef85f2787670b6eaaf5e4f94786dac1bac9bd93/apps/docs/content/releases/next.mdx?plain=1#L63
[tl-install]: https://github.com/tldraw/tldraw/blob/4ef85f2787670b6eaaf5e4f94786dac1bac9bd93/apps/docs/content/getting-started/installation.mdx?plain=1#L98
[tl-ai]: https://github.com/tldraw/tldraw/blob/v5.7.0/apps/docs/content/docs/ai.mdx?plain=1#L229
[ex-lic]: https://github.com/excalidraw/excalidraw/blob/v0.18.1/LICENSE
[ex-schema]: https://github.com/excalidraw/excalidraw/blob/v0.18.1/dev-docs/docs/codebase/json-schema.mdx
[ex-json]: https://github.com/excalidraw/excalidraw/blob/v0.18.1/packages/excalidraw/data/json.ts#L68
[ex-restore]: https://github.com/excalidraw/excalidraw/blob/v0.18.1/dev-docs/docs/@excalidraw/excalidraw/api/utils/restore.mdx?plain=1#L64
[ex-utils]: https://github.com/excalidraw/excalidraw/blob/9743fa54f920249a594305c9306e8204b6dbeaf7/dev-docs/docs/@excalidraw/excalidraw/api/utils/utils-intro.md?plain=1#L13
[ex-change]: https://github.com/excalidraw/excalidraw/blob/9743fa54f920249a594305c9306e8204b6dbeaf7/packages/excalidraw/CHANGELOG.md?plain=1#L95-L118
[ex-install]: https://github.com/excalidraw/excalidraw/blob/9743fa54f920249a594305c9306e8204b6dbeaf7/dev-docs/docs/@excalidraw/excalidraw/installation.mdx?plain=1#L25
[ex-mermaid]: https://github.com/excalidraw/mermaid-to-excalidraw
[mm-lic]: https://github.com/mermaid-js/mermaid/blob/mermaid@13.0.0/LICENSE
[mm-packages]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/packages/docs/config/packages.md
[mm-migrate-dev]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/v13/docs/MIGRATION.md?plain=1#L1215
[mm-migrate]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/packages/docs/config/migration.md?plain=1#L73
[mm-readme]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/packages/mermaid/README.md?plain=1#L3
[mm-usage]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/packages/docs/config/usage.md?plain=1#L111-L123
[mm-worker]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/packages/docs/config/web-worker.md?plain=1#L8
[mm-security]: https://github.com/mermaid-js/mermaid/blob/238386f47faf188f62b56c9808d8cd8a3aa6f7de/packages/docs/community/security.md?plain=1#L27-L65
[pele]: https://github.com/obsidianmd/pele/blob/3a2f075ee0c3d914f0fad3545fc0f193693975ac/README.md
[ob-format]: https://github.com/obsidianmd/obsidian-help/blob/50c20c5bae8441eb229711dd85c52f9c15f4e4b1/en/Editing%20and%20formatting/Advanced%20formatting%20syntax.md?plain=1#L82-L90
[ob-embed]: https://github.com/obsidianmd/obsidian-help/blob/50c20c5bae8441eb229711dd85c52f9c15f4e4b1/en/Linking%20notes%20and%20files/Embed%20files.md?plain=1#L102-L111
[jsoncanvas]: https://github.com/obsidianmd/jsoncanvas/blob/d23f60b99a33ae194711658d0750dd1bf066eaaa/spec/1.0.md
[obx-file]: https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/7c01bb52191e39651db34dbb170dd01a3f8c8b33/src/core/managers/FileManager.ts#L272
[obx-settings]: https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/7c01bb52191e39651db34dbb170dd01a3f8c8b33/src/core/settingsDefaults.ts#L431-L508
[obx-lic]: https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/7c01bb52191e39651db34dbb170dd01a3f8c8b33/LICENSE
[mdn-color]: https://github.com/mdn/browser-compat-data/blob/main/css/types/color.json
[claude-vision]: https://platform.claude.com/docs/en/build-with-claude/vision#supported-formats
[sk-workspace]: ../../server/workspace.ts#L26
[sk-queue]: ../../server/incoming/queue.ts#L48
[sk-snapshot]: ../../server/runs/engine.ts#L649
[sk-proposals]: ../../server/runs/engine.ts#L1955-L1975
[sk-context]: ../../src/core/context.ts#L199
[sk-index]: ../../server/index.ts#L74-L75
[sk-csp]: ../../server/index.ts#L59-L69
[sk-tauri]: ../../src-tauri/tauri.conf.json#L19
[sk-bridge]: ../../src/desktop/bridge.ts#L47-L48
[sk-adr2]: ../adr/0002-the-server-answers-only-its-own-page.md
