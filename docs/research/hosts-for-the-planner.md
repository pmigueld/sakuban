# What each host allows for embedded UI and threads

Research for issue #46, done on 2026-12-20 against Sakuban commit `f3291d1`. It records facts and limits; it does not design the planner package.

Everything here comes from official documentation or the products' own source. **Nothing was installed or run**, so anything marked "from the code" is what the source says should happen, not something seen happening.

Versions read: VS Code 1.151.1 and its documentation of 2026-12-20; T3 Code `b700c494` (nightly 0.1.18, 2026-12-20); Cindy `6566590a` (0.1.197-beta, 2026-12-20); Tauri 2.12.4; Codex `ad29dc19`; Claude Agent SDK 0.3.353.

## 1. Short answer

- **VS Code and Cindy can host the planner as a full page that edits a folder.** In both, the page itself has no file access. It exchanges messages with a separate piece of code, which reads, writes and watches files for it.
- **T3 Code has no plugin system**, and lists plugins among the contributions it closes. The nearest things are an interactive view inside a chat message, and its built-in browser showing a local web page.
- **One embedding format works in all three: MCP Apps.** It shows an agent tool's result as an interactive view in a chat. It is sandboxed, starts from a tool call, and defines no file access, so it suits showing one thing rather than a workspace.
- **No host lets an outside program hand it a finished transcript through a documented, stable interface.** What works instead is that hosts read the session files the agent tools already write. Which of Sakuban's runs a host can see depends on the agent and the host:

| Agent, as Sakuban starts it | VS Code | T3 Code | Cindy |
| --- | --- | --- | --- |
| Claude Code (`claude -p`) | Listed | Can be imported | Left out as "internal" |
| Codex (`codex exec`) | Not listed | Can be imported | Left out as "internal" |
| Pi (Sakuban's own session folder) | No Pi support found | Folder not read | Folder not read |
| OpenCode | No OpenCode support found | Not a source | Can be imported |

This table is from the code, for runs without isolation. Sources are in section 3.

## 2. Comparison

Sources for each cell are in the host's part of section 3.

| | VS Code | T3 Code | Cindy | Tauri 2 (this app) | Mobile web view |
| --- | --- | --- | --- | --- | --- |
| **Own web UI** | Editor tab, side bar or panel view, or a custom editor for one file | No extension point. MCP App in a message; local page in the built-in browser | Full page, side tab, tab per task, MCP App in a message | The whole window | The whole screen, inside a native app or as an installed web app |
| **Installed by** | Marketplace or a `.vsix` file | User adds an MCP server | Marketplace or a `.cindy` file, with a permission review | Is the app | App store, or Add to Home Screen |
| **Files** | Through the extension: read, write, watch | None for embedded UI | Through the host, in a folder the user picks: read, write, list, delete, watch | Whatever commands the app grants. Sakuban grants none for files | iOS: only through a native app. Android: a web folder picker since version 132, but no watching |
| **Content security** | The extension writes its own policy | Set by the host: inline script, declared domains only | Set by the host: packaged scripts only, no inline script | The app writes its own policy | The author's own policy |
| **Theming** | CSS variables and a class on `body` | Variables passed to the MCP App | CSS variables; a wallpaper can show through | None imposed | None imposed |
| **Keyboard** | Page **and** VS Code both receive each key | Keys inside the frame stay there | Not forwarded from plugin pages | The app's menu shortcuts | On-screen keyboard |
| **Drag and drop** | Pointer drags inside the page are unaffected; files dropped from outside go to VS Code unless Shift is held | Inside the frame only | Inside the page; media can be dragged into the chat box | On Windows, HTML drag and drop needs a setting; pointer drags are unaffected | The browser cancels a drag when it decides to scroll |
| **Remembering state** | `getState`/`setState`, plus extension storage | No web storage | One JSON store per plugin | Web storage | Can be deleted by the system |
| **Opening a thread** | Link by agent and session id (in the source, not documented) | Link by its own thread id | Link by its own task id | Can open only web links | Same links, if that app is installed |

## 3. Each host

### VS Code

**Where UI goes**

- An extension can show web content as an editor tab, as a view in the side bar or panel, or as a custom editor ([webview guide][vs-webview]).
- A custom editor is matched to **files** by name pattern, with one document per file ([custom editor guide][vs-custom]). I found no equivalent for a folder. A view of a whole folder would be an editor tab or a side view.
- Extensions are published to the Marketplace or shared as a `.vsix` file ([publishing][vs-publish]).

**Files and servers**

- The page cannot reach the VS Code API. It exchanges JSON messages with the extension ([webview guide, "Scripts and message passing"][vs-webview]).
- The extension has a file API and a watcher that can cover a whole workspace folder. The user's `files.watcherExclude` setting can hide events ([`vscode.d.ts` 14225–14318][vs-dts]).
- Fonts, scripts and images must be loaded through addresses made by `asWebviewUri`, and only from allowed folders ([webview guide, "Loading local content"][vs-webview]). An absolute path such as `/logo.svg` will not work.
- In VS Code for the web, an extension cannot start other programs ([web extensions][vs-web]). A host that also runs agents needs the desktop or a remote machine.

**Security policy.** The extension writes it. The guide recommends starting from `default-src 'none'`, and its example forbids inline scripts and styles ([webview guide, "Content security policy"][vs-webview]).

**Undo and saving.** A custom text editor edits VS Code's own document, so VS Code handles undo, saving and recovery after a crash. With another kind of custom editor, the extension must report each edit and supply its undo and redo ([custom editor guide][vs-custom]). An ordinary webview tab gets none of this.

**Theme.** The `body` element gets a class for light, dark or high contrast, and every theme colour is available as a `--vscode-*` variable ([webview guide, "Theming"][vs-webview]).

**Keyboard**

- Every key pressed in the page is also sent to VS Code, whether or not the page used it ([`index.html` 611–657][vs-index], [`webviewElement.ts` 797–813][vs-element]).
- VS Code listens on the frame's window, and is there before the page's script files run ([`index.html` 1129–1132][vs-index]). So a page that also listens on the window, as Sakuban does, cannot keep a key from VS Code. It would have to stop the key earlier, on an element inside the page. This is from the code.
- For undo, redo, print, find and save, VS Code also suppresses the browser's own behaviour.
- An extension can limit a shortcut to its own tab with `activeWebviewPanelId` or `activeCustomEditorId` ([when clauses][vs-when]).

**Menus.** Right-click menus are declared by the extension, and elements in the page are marked with `data-vscode-context` ([webview guide, "Context menus"][vs-webview]).

**Dialogs.** The page's sandbox does not include `allow-modals` ([`index.html` 1081–1089][vs-index]), so the browser's `confirm()` shows nothing.

**State.** A hidden tab's page is destroyed. `setState` survives that, and with a serializer it also survives a restart. Keeping a hidden page alive is possible but costs memory ([webview guide, "Persistence"][vs-webview]).

**Threads**

- VS Code lists local Claude Code and Codex sessions started in other programs, for the last 7 days by default ([manage sessions][vs-sessions]).
- For Claude it asks the Agent SDK for all sessions without a filter ([`claudeAgentSdkService.ts` 174][vs-claude]). The SDK includes `claude -p` sessions unless told not to ([`sdk.d.ts` 1280–1291][claude-sdk]).
- For Codex it asks for threads without naming a source ([`codexThreadList.ts`][vs-codex-list]). Codex then returns only "interactive sources" ([`thread.rs` 1564–1567][codex-thread]), and `exec` is not one of them ([`rollout/src/lib.rs` 101–108][codex-sources]).
- `vscode://agents/agent-host-session/<agent>/<session id>` opens a session in the Agents window ([`openSessionLink.ts`][vs-link], [`app.ts` 1097][vs-app]). I found this only in the source, not in the documentation, so it may change.
- The API that lets an extension supply its own chat sessions is still proposed ([`chatSessionsProvider`][vs-chatsessions]). Extensions using proposed APIs should not be published on the Marketplace ([proposed APIs][vs-proposed]).
- A conversation can be exported as JSON ([session history][vs-history]). I found no documented import.

**MCP Apps.** Supported as experimental. The guide says they appear only inside a message ([MCP guide][vs-mcp]), but the 1.148 release notes announce a full-screen button ([1.148][vs-148]).

### T3 Code

**Extension point.** None. "Extensions, plugins" are on the list of changes it closes automatically ([`CONTRIBUTING.md` 28][t3-contrib]). A user can replace the whole interface with their own build of T3 Code ([custom frontends][t3-frontends]), which is a fork rather than a plugin.

**MCP Apps**

- A user adds an MCP server, and its views appear under the tool call, on web, desktop and mobile, for Codex and Claude Code 2.1.301 or later ([HTML renders][t3-renders], [tools][t3-tools]).
- The frame has no origin of its own, so it has no local storage or IndexedDB ([`McpAppFrame.tsx` 553–558][t3-frame]).
- The host sets the policy: nothing by default, inline script and style allowed, network only to declared domains, fonts from `data:` or declared domains ([`mcpApp.ts` 172–187][t3-csp]). The HTML may be at most 5 MiB.
- A view can call only its own MCP server ([`mcpApps.ts` 5][t3-apps-contract]).
- Keys pressed inside the frame do not reach T3 Code ([`McpAppFrame.tsx` 69][t3-frame]).

**Built-in browser.** It opens any local web page beside a thread ([browser][t3-browser]). A project's `t3.json` can open an address when a script runs, on desktop only ([`t3.json`][t3-json]). Today's Sakuban page could be shown this way. It would be an ordinary page in a browser tab, with no link to the thread.

**Threads**

- Link: `https://app.t3.codes/threads/<environment>/<thread>`, which works only for someone connected to that machine ([prompt links 43][t3-links]).
- Import is in the interface only. It reads Claude Code, Codex and Pi sessions from the last 30 days, and keeps up to 200 messages without tool activity ([welcome page][t3-welcome]). The call takes a project, not a session ([`agentSessions.ts` 51–54][t3-sessions]), so a program cannot ask for one particular run.
- An imported thread's id can be worked out in advance: `import:<provider instance>:<session id>` ([`AgentSessionImporter.ts` 230][t3-importer]).
- Codex sub-agent sessions are skipped. I found no filter for `claude -p` or `codex exec` ([`AgentSessionScanner.ts` 983–1012][t3-scanner]).
- The folder a session ran in must still exist. A session from a git worktree is counted under the main repository (same file, 2335–2386).
- `t3 thread start` and the matching MCP tool start a **new** agent run ([outside agents][t3-outside]). They do not accept an existing transcript.

### Cindy

Plugin documentation is mostly in Chinese, inside the repository.

**Where UI goes**

- A plugin can add a [full page][c-main], a [side tab][c-panels], or a [tab for each task][c-task], which receives the task's id.
- Plugins can also open a file type in a program on the computer ([file opener][c-opener]). That is not an embedded editor.
- On a phone, a plugin's page is shown in an isolated web view while its logic keeps running on the computer ([mobile pages][c-mobile]).

**Files**

- Plugin pages have no disk, Node or general network access ([sandbox][c-sandbox]).
- The user can grant a folder once. The plugin keeps a reference to it and can read, write, list, delete and watch there without an agent being involved ([directory picker][c-picker], [files][c-files]).
- Limits: listing one level at a time, 16 MiB per read or write, and no hidden paths or symbolic links. The watcher remembers the last 256 events and says when the plugin must list again ([files 55–76][c-files]).

**Security policy.** The host sets it: scripts and fonts only from the package, no inline script, images also from `https:` ([`ghostPageHandler.ts` 9][c-page]). A plugin that has a Node worker and declares `localhost` may show a local page in a frame ([`ghost.ts` 784][c-ghost]).

**Theme.** The host provides variables such as `--panel-bg` ([panels 46–48][c-panels]). With a wallpaper on, a full page's background becomes transparent ([main view 38–44][c-main]).

**Keys and links.** Cindy forwards app shortcuts from its browser pages. For plugin pages the code only notes that a key was pressed ([`webview-security.ts` 683–712 and 758][c-webview]). Opening new windows is refused.

**State.** One JSON store per plugin, at `/kv` ([settings 63–81][c-settings]). The name of the page's web storage area contains a hash of the install approval ([`ghostWebviewPartition.ts`][c-partition]), so local storage probably does not survive a new approval. That is my inference.

**Threads**

- Link: `cindy://session/<task id>` ([`deepLink.ts` 147][c-deeplink]).
- Import reads about twenty tools, including Claude Code, Codex, Pi and OpenCode. It is available in settings and to an agent running inside Cindy, which can name one session. Plugins are refused ([`session_import.ts`][c-import-tool]).
- **Headless runs are left out.** Claude sessions marked `sdk-cli` ([`claude.ts` 28 and 231][c-claude]) and Codex sessions from `exec` ([`codex.ts` 47–54][c-codex]) count as internal. Cindy's own test uses `claude -p` as the example ([test 511][c-test]). Even the option to show hidden sessions does not show these.
- Pi sessions are read from Pi's usual folder, or one named by Pi's settings or environment ([`pi.ts` 28–39][c-pi]).
- An imported task's id can be worked out in advance: `imp-<source>-` and 24 characters of a hash of the source and session id ([`executor.ts` 163–166][c-executor]).
- Cindy can also import its own `.cshare` file ([host tools][c-host-tools]). I did not find the format documented for other programs to write.

### Tauri 2, as used by this app

- **The app decides everything.** Tauri enforces a content policy only if the app sets one ([CSP][ta-csp]), and the page may call only the commands a capability grants ([capabilities][ta-cap]).
- Tauri's file plugin offers reading, writing and watching, limited to listed paths ([file system][ta-fs]). **Sakuban grants none of this.** Its page may ask for seven things, and file work goes through Sakuban's helper (`src-tauri/capabilities/`, ADR 0014, `spec/06-desktop.md`).
- **The browser engine differs by system:** Chromium on Windows and Android, WebKit on macOS, iOS and Linux ([webview versions][ta-webviews]). WebKit on a Mac is updated with the operating system.
- **Drag and drop:** on Windows, HTML drag and drop works only if `dragDropEnabled` is turned off ([`config.rs` 1978–1988][ta-config]). Sakuban's drags use pointer events, so they are not affected.
- **Web storage belongs to the page's address.** Changing the address scheme loses it ([`config.rs` 2207–2217][ta-config]).
- **Links:** the desktop app opens only `http` and `https` addresses (`src-tauri/src/links.rs:32`). `vscode://` and `cindy://` links to a thread are refused today. T3 Code's link is an `https` address, so it would open.
- It has no chat threads of its own.

### Mobile web view

**iOS**

- Web pages have no folder picker and no file watching, in Safari or in an app's web view ([folder picker data][mdn-window], [observer data][mdn-observer]).
- A native app can ask for a folder and keep access to it ([Apple, directories][ios-dirs]). It can pass files to its page through a message handler that returns replies ([Apple, message handler][ios-handler]) or its own address scheme ([Apple, scheme handler][ios-scheme]).
- Unless the native app implements `confirm()`, the page is told the user chose Cancel ([`WKUIDelegate.h` 132–146][ios-confirm]).
- The "you have unsaved changes" warning, `beforeunload`, is not supported ([compatibility data][mdn-window]).

**Android**

- Since version 132, web pages can ask for a folder, in Chrome and in an app's web view ([Chrome 132][chrome-132]). In an app, file requests are cancelled unless the app handles them ([`WebChromeClient`][an-chooser]).
- File watching from a web page is not available ([observer data][mdn-observer]).
- Local storage is **off** by default in an app's web view ([`WebSettings`][an-settings]).
- A native app can keep access to a chosen folder ([documents][an-docs]) and talk to its page through a message listener limited to named origins ([bridge][an-bridge]).

**Storage.** WebKit may delete a site's data when space is short, and by default makes no promise to keep it ([storage policy][wk-storage]). Script-written data is also deleted after 7 days without use. Web apps on the Home Screen are exempt from that rule ([tracking prevention][wk-itp]).

**Touch.** Once the browser decides a finger is scrolling, it sends `pointercancel` and the drag ends. Only the CSS property `touch-action` prevents this ([Pointer Events][w3-pointer]).

**Installed web apps.** From iOS 26, any site added to the Home Screen opens as a web app by default ([Safari 26][wk-26]). It still needs a server the phone can reach. Sakuban's listens only on the computer itself.

**Threads.** A page can only follow the links above. I found no system-wide way to open an agent session.

### MCP Apps, shared by the three chat hosts

The [specification][mcp-spec] (2026-01-26) defines a view supplied by an MCP server and shown in a sandboxed frame. The view can call its server's tools, read its resources, send a message and receive theme variables. It defines **no file access and no storage**, so all reading and writing would go through the MCP server's tools.

Hosts differ in ways that matter. T3 Code's frame has no web storage. Cindy's phone app keeps the ability but clears it before each view loads ([`mcp-apps.md` 185–204][c-mcp]). Cindy's phone app has no full screen (same file, 107).

## 4. What in today's code would collide

| Today | Where | Collides with |
| --- | --- | --- |
| Only two ways to reach data, chosen by checking for Tauri. No way to supply a third | `src/api/client.ts:35-66`, `src/desktop/bridge.ts:3-5` | VS Code and Cindy, which need messages to the host |
| Requests go to `/api/…` on the page's own address | `src/api/client.ts:44,48` | Every embedded page, whose address is not Sakuban's server |
| The server refuses other origins and forbids being framed | `server/app.ts:21-47`, `server/index.ts:56-71`, ADR 0002 | Showing Sakuban's page in a frame inside VS Code or Cindy. T3 Code's browser is not a frame, so it is not affected |
| Document and run calls share one `api` object and one state | `src/api/client.ts`, `src/store/store.ts` | Hosts that edit files but run no agents |
| One planner per page, with state kept at module level | `src/store/store.ts:143` | Two planners on one page. Separate webviews are separate pages, so they are not affected |
| Preferences kept in local storage | `src/store/store.ts:82-131`, `src/store/actions.ts:399-929`, `src/features/theme/preferencesMachine.ts` | T3 Code's frame, and Android and iOS, where it can be missing or deleted |
| Theme set by classes on the page's root element and the system's light or dark setting | `src/styles/themes/*.css`, `src/features/theme/preferencesMachine.ts:33-130` | VS Code and Cindy, which supply their own theme |
| Shortcuts listened for on the whole window | `src/features/shell/useKeyboard.ts:53` | VS Code, where one press acts twice. Cmd/Ctrl+K also starts many VS Code shortcuts, and Cmd/Ctrl+Z is its undo |
| Sakuban has its own undo across every chapter | `spec/04-interface.md`, `src/store/` | VS Code's custom editors, where undo belongs to one file |
| Layout sized to the window (`100dvh`, `innerWidth`, `position: fixed`) | `src/styles/features/shell.css:6`, `src/store/store.ts:91-93`, `src/features/columns/Column.tsx:282` | Sharing a page with anything else, and narrow side views |
| `confirm()` as a fallback, and `beforeunload` | `src/ui/confirm.tsx:37`, `src/App.tsx:65` | VS Code and iOS |
| Logo at `/logo.svg`; fonts as separate files | `src/features/shell/Seal.tsx:2`, `src/main.tsx:3-6` | VS Code, which needs converted addresses, and T3 Code's frame, which takes fonts only as `data:` or from declared domains |
| Drags ignore touch, and no `touch-action` is set | `src/features/columns/useCanvasGestures.ts:19,258` | Phones and tablets: cards cannot be dragged there today |
| Pi sessions kept in Sakuban's folder | `server/runs/engine.ts:1004`, `server/agents/pi.ts:72-76`, ADR 0003 | Any host finding a Pi run |
| Runs start with `claude -p` and `codex exec` | `server/agents/claude.ts:24-38`, `server/agents/codex.ts:100` | Cindy for both, VS Code for Codex |

One thing fits well: writes already carry the hash of the version they were based on. A host that only offers "write this file" can still detect a conflict, as long as something on its side does the comparison.

## 5. Open questions

1. **Do the thread findings hold in practice?** Someone should try one Claude and one Codex run in each host. This research did not.
2. **What happens to a thread when its worktree is removed?** T3 Code will not import it. I did not establish this for VS Code.
3. **Do threads from container and sandbox runs appear anywhere?** Section 1 covers only runs without isolation.
4. **Is VS Code's session link meant for outside use?** It is in the source but not documented.
5. **Is one host page per folder acceptable in VS Code?** A custom editor gets VS Code's undo and saving but covers one file. A webview tab covers the folder but brings its own undo and saving.
6. **Should the planner work as an MCP App at all?** It would reach three hosts with one format, but only beside a tool call and with file access through a server.
7. **How does a phone reach the files?** Sakuban's server does not leave the computer, and `spec/06-desktop.md` says this is not planned. Cindy's way, with the page on the phone and the logic on the computer, is one existing example.
8. **Does VS Code keep a webview's local storage?** The guide recommends `setState` and does not promise local storage.

[vs-webview]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/extension-guides/webview.md
[vs-custom]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/extension-guides/custom-editors.md
[vs-publish]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/working-with-extensions/publishing-extension.md?plain=1#L385
[vs-web]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/extension-guides/web-extensions.md?plain=1#L89
[vs-when]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/references/when-clause-contexts.md?plain=1#L271
[vs-mcp]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/extension-guides/ai/mcp.md?plain=1#L141
[vs-148]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/release-notes/v1_148.md?plain=1#L165
[vs-sessions]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/docs/agents/run/sessions/manage-sessions.md?plain=1#L90
[vs-history]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/docs/agents/run/sessions/session-history.md?plain=1#L22
[vs-proposed]: https://github.com/microsoft/vscode-docs/blob/625eb6c838d963fe8e080e6119e39fd2aab766d1/api/advanced-topics/using-proposed-api.md?plain=1#L47
[vs-dts]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L14225-L14318
[vs-index]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/contrib/webview/browser/pre/index.html#L611
[vs-element]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/contrib/webview/browser/webviewElement.ts#L797-L813
[vs-claude]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/platform/agentHost/node/claude/claudeAgentSdkService.ts#L174
[vs-codex-list]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/platform/agentHost/node/codex/codexThreadList.ts
[vs-link]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/platform/agentHost/common/openSessionLink.ts
[vs-app]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/code/electron-main/app.ts#L1097
[vs-chatsessions]: https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.proposed.chatSessionsProvider.d.ts
[claude-sdk]: https://unpkg.com/@anthropic-ai/claude-agent-sdk@0.3.353/sdk.d.ts
[codex-thread]: https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L1564-L1567
[codex-sources]: https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/rollout/src/lib.rs#L101-L108
[t3-contrib]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/CONTRIBUTING.md?plain=1#L28
[t3-frontends]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/custom-frontends.md
[t3-renders]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/html-renders.md?plain=1#L13
[t3-tools]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/tools.md
[t3-frame]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/apps/web/src/components/chat/McpAppFrame.tsx#L553-L558
[t3-csp]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/packages/shared/src/mcpApp.ts#L172-L187
[t3-apps-contract]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/packages/contracts/src/mcpApps.ts#L5
[t3-browser]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/browser.md
[t3-json]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/t3-json.md?plain=1#L77
[t3-links]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/prompt-links.md?plain=1#L41
[t3-welcome]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/welcome-page.md?plain=1#L36
[t3-sessions]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/packages/contracts/src/agentSessions.ts#L51-L54
[t3-importer]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/apps/server/src/project/AgentSessionImporter.ts#L230
[t3-scanner]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/apps/server/src/project/AgentSessionScanner.ts#L983-L1012
[t3-outside]: https://github.com/pingdotgg/t3code/blob/b700c494c8ea89b6e5f143d89d319f56224cb579/docs/user/outside-agents.md?plain=1#L45
[c-main]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-main-view.md
[c-panels]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-panels.md
[c-task]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-task-view.md
[c-opener]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-file-opener.md
[c-mobile]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-mobile-pages.md
[c-sandbox]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-sandbox.md
[c-picker]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-directory-picker.md
[c-files]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-files-and-library.md
[c-settings]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-settings.md
[c-host-tools]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-tool-operations.md
[c-page]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/cindy-brain/runtime/ghostPageHandler.ts#L9
[c-ghost]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/shared/ghost.ts#L784
[c-webview]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/webview-security.ts#L683
[c-partition]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/cindy-brain/ghostWebviewPartition.ts
[c-deeplink]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/deepLink.ts#L147
[c-import-tool]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/packages/lizi-mcps/src/xdt-helper/session_import.ts
[c-claude]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/session-import/sources/claude.ts#L28
[c-codex]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/session-import/sources/codex.ts#L47-L54
[c-test]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/session-import/__tests__/foreignSourceAdapters.test.ts#L511
[c-pi]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/session-import/sources/pi.ts#L28-L39
[c-executor]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/apps/desktop/src/main/session-import/executor.ts#L163-L166
[c-mcp]: https://github.com/makecindy/cindy/blob/6566590ab24c24672d17da3276e1a4b47cbcb5f8/docs/mcp-apps.md
[ta-csp]: https://v2.tauri.app/security/csp/
[ta-cap]: https://v2.tauri.app/security/capabilities/
[ta-fs]: https://v2.tauri.app/plugin/file-system/
[ta-webviews]: https://v2.tauri.app/reference/webview-versions/
[ta-config]: https://github.com/tauri-apps/tauri/blob/tauri-v2.12.4/crates/tauri-utils/src/config.rs#L1978-L1988
[mdn-window]: https://github.com/mdn/browser-compat-data/blob/main/api/Window.json
[mdn-observer]: https://github.com/mdn/browser-compat-data/blob/main/api/FileSystemObserver.json
[ios-dirs]: https://developer.apple.com/documentation/uikit/providing-access-to-directories
[ios-handler]: https://developer.apple.com/documentation/webkit/wkscriptmessagehandlerwithreply
[ios-scheme]: https://developer.apple.com/documentation/webkit/wkurlschemehandler
[ios-confirm]: https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/API/Cocoa/WKUIDelegate.h
[chrome-132]: https://developer.chrome.com/release-notes/132
[an-chooser]: https://developer.android.com/reference/android/webkit/WebChromeClient
[an-settings]: https://developer.android.com/reference/android/webkit/WebSettings
[an-docs]: https://developer.android.com/training/data-storage/shared/documents-files
[an-bridge]: https://developer.android.com/develop/ui/views/layout/webapps/native-api-access-jsbridge
[wk-storage]: https://webkit.org/blog/14403/updates-to-storage-policy/
[wk-itp]: https://webkit.org/tracking-prevention/
[wk-26]: https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
[w3-pointer]: https://www.w3.org/TR/pointerevents3/
[mcp-spec]: https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
