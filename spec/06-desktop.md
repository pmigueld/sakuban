---
title: Desktop App
---

# Desktop App <!-- section:id="desktop" status="done" -->

Sakuban can be installed as an app with its own window. It is the same interface and the same local server as [[05-server|the browser version]]; what changes is how the two reach each other, and who else can reach them. Running `sakuban` and opening a browser keeps working and is not changed by anything here.

The app is where agents run. A copy started as `sakuban` in a browser shows the document and the record of runs and starts no agent, see [[05-server#run-mode|Running agents or only reading]].

The app is built with Tauri 2, chosen for security first and speed second: the page can call only what it is granted, the web engine is the operating system's and is patched with it, and the app itself adds a few megabytes. Tauri is never taken below 2.11.6, the first release with both of its 2026 advisories about calls from the page fixed.

## Parts <!-- section:id="desktop-parts" status="done" -->

| Part | What it is | What it may do |
| --- | --- | --- |
| Page | The interface, packaged inside the app | Ask the shell for the seven things in [[#desktop-bridge]] |
| Shell | A small Rust program: the window, the menu, and the only way from the page to the helper | Start the helper, forward Sakuban's own requests to it, show the folder chooser, hand a web link to the browser |
| Helper | The local server of [[05-server]], compiled to one executable | Everything the server does: files, git, agents and runs |

The helper is the existing TypeScript server, not a second implementation. The parser and the context compiler in `src/core/` are shared by the page and the server, and a run is refused when the two disagree about a [[02-context#revision|revision]], so there must be exactly one of each.

The helper serves the API only. The interface is inside the shell, so the helper has no page to serve and no development server to fall back to: any request outside `/api` is answered "not found".

The helper takes no settings from the folder it opens. A workspace can be somebody else's repository, and opening one must not run anything in it or change how Sakuban behaves, see [[05-server#config|Configuration]]. The runtime inside the helper would by default read settings from the folder it is started in, including a list of scripts to run first, so that is switched off when the helper is built, and the shell starts the helper in a folder of its own, never in the workspace.

## What the page may ask <!-- section:id="desktop-bridge" status="done" -->

The page cannot read a file, start a program or open a network connection through the shell. It can ask for exactly these, and each one has to be granted to the app's one window by name:

| Request | What the shell does |
| --- | --- |
| An API request | Checks it is one of Sakuban's own, then forwards it to the helper and returns the answer. |
| Open the event stream | Follows the helper's [[05-server#api-events|event stream]] and passes each event on. Reconnects by itself. |
| Close the event stream | Stops following it. |
| What is open | Answers with the open workspace, the folders opened recently, and why the last attempt failed if it did. |
| Choose a folder | Shows the system's folder chooser and opens what the author picks. |
| Open a recent folder | Opens one of the recently opened folders, named by its place in the list. |
| Open a web link | Opens an `http` or `https` address in the author's browser. |

An API request is forwarded only if its method is `GET`, `PUT`, `POST` or `DELETE`, its path begins with `/api/`, and the path is plain printable characters with no segment that steps out of a folder. A request that changes something carries a JSON body, as in a browser. The helper applies all of [[05-server#access|its own checks]] to what arrives; the shell's check is in front of them, not instead of them.

A request belongs to the workspace its page was showing. The shell numbers every change of what is open, tells the page the number when it loads, and expects it back with each request and with the event stream. From the moment another folder starts to open, requests carrying the old number are refused, however long they then wait: something saved in the page of one workspace can never be written into the next. A page learns its number once and keeps it. It does not ask again, because an answer about the next workspace must not move the page that is still on screen over to it; the shell loads a fresh page whenever what is open changes.

The page never names a folder to open. It can only ask for the chooser, where the author decides, or for a place in the list of recent folders. A place means the folder that was shown there: the list a page is given stays the same for as long as that page lasts, however often it is asked for, and a place in an earlier page's list means nothing. A page that has been taken over cannot point Sakuban at a folder of its choosing.

Anything else the page asks for is refused, including every command that Tauri and its plugins provide for windows, events, dialogs, files and processes: none of them is granted.

### What this does not stop <!-- section:id="desktop-limits" status="done" -->

A page that has been taken over by something it displayed can still do what the interface does: edit the specification and start a run with an agent the author has configured. That is Sakuban's purpose and no shell can tell the two apart. Raw HTML is never rendered and the page may only run its own script, see [[#desktop-window]], so there is no known way to take it over; running each agent in a container, in [[03-execution#later|Later]], is what would limit the damage if one were found.

## Who may reach the helper <!-- section:id="desktop-access" status="done" -->

In a browser the server listens on a loopback port and turns away other web pages, see [[05-server#access]]. The app does not open a port at all.

- The helper listens on a socket file in a folder that only the author's account can enter. The shell makes the folder, checks that it is really its own and closed to others, and tells the helper where to listen. On Windows, where socket files are not available to it, the helper listens on a loopback port the system picks.
- Every request must carry a secret. The shell makes up a new one for each helper it starts and writes it to the helper's standard input. It is never in a file, a command line or an environment variable, so neither an agent, which inherits the helper's environment, nor a look at the process list reveals it. The page never sees it either: the shell adds it to each request it forwards.
- The helper is told where it listens by the shell, and the shell believes only the place it chose.
- The helper stops when its standard input closes. The shell holds the other end for as long as it lives, so a helper cannot be left serving after the app is gone, even if the app is killed, and even if that happens while the helper is still starting.

This shuts out other accounts on the machine and every web page. It is still not a boundary against a program running as the author, which can run the same agents itself.

## The window stays on the interface <!-- section:id="desktop-window" status="done" -->

The window shows the packaged interface and nothing else.

- It never goes to another address. A page from somewhere else, shown inside the app's window, would be one mistake away from the shell's commands; both Tauri advisories of 2026 needed exactly that.
- It never opens a second window.
- A link in the document opens in the author's own browser, and only when it is an ordinary `http` or `https` address without a user name or password in it. At most a few are opened in a short time.
- The page may only run its own script and may only connect to the shell. It loads nothing from the network except images the document itself refers to over `https`.

The typefaces are part of the interface, in the app and in the browser version alike, so opening Sakuban does not contact a font service.

## Opening a workspace <!-- section:id="desktop-workspace" status="done" -->

One workspace is open at a time, in one window. The author opens a folder from the File menu, from the welcome page shown when nothing is open, or by naming it when the app is started. On macOS a folder can also be dropped on the app's icon. The app starts in the folder that was open last.

Opening a folder starts a helper for it and stops the helper of the folder that was open; runs in that folder carry on, see [[#desktop-lifetime]]. The interface is then loaded afresh: it keeps nothing from one workspace to the next.

Choosing a project's specification folder opens the project, as in [[05-server#process|Process]], and the app says that it did. The project, not the folder chosen, is what is remembered.

If a folder cannot be opened, nothing is open and the welcome page says why. The folders opened recently are kept in `desktop.json` in the author's Sakuban folder; folders that no longer exist are not offered.

On Linux the menu is the one GTK draws, and the File menu holds Quit (Ctrl+Q) and Close Window as the app's own items, because the GTK menu backend does not implement the predefined items for them. Cut, Copy, Paste and Select All run WebKitGTK's own editing commands, because GTK's predefined versions do nothing without libxdo and never on Wayland. Undo and Redo are not in the Linux menu; the page handles those keys itself.

## Environment <!-- section:id="desktop-environment" status="done" -->

An app started from the Dock or a launcher is given a bare environment: no `PATH` entries for the places agent tools are installed, and nothing the author's shell profile sets. `claude` would not be found, or would run with different settings than in a terminal.

So the shell starts the helper with the environment the author's login shell would have, read once when the app starts by asking that shell to print it. A run from the app then behaves like a run from `sakuban` in a terminal. The values are held in memory and passed on, never stored, which keeps to [[03-execution#sign-in|Bring your own subscription]]: Sakuban does not ask for, look for or keep any credential, and an agent sees exactly what it would see if the author ran it by hand.

A profile that takes too long, or a shell that is not one of the common ones, leaves the app with the environment it was started with.

## The context command <!-- section:id="desktop-context" status="done" -->

The helper answers `context` as `sakuban context` does, so a slice can be handed to an agent in a chat harness without Sakuban's source on the machine. On macOS it is `Sakuban.app/Contents/MacOS/sakuban-helper context [ref] [--chain] [--root <folder>]`. It prints and exits; it opens no socket and starts no server.

## Runs and the app's lifetime <!-- section:id="desktop-lifetime" status="done" -->

Quitting the app stops the helper and nothing else. Agents run apart from the server, see [[03-execution#lifecycle]]: a run in progress carries on, and the next time its workspace is opened, in the app or in a browser, it is followed again or finalised. The lock that lets only one server manage a workspace's runs applies between the app and `sakuban` in a terminal too.

The wrapper that records how an agent ended is a script beside the server when Sakuban runs from source. The helper is a single file with no script beside it, so it plays the wrapper itself when started in that mode.

If the helper stops without being asked to, the shell starts another for the same workspace; the interface shows that it is reconnecting and then reloads. After three such restarts within a minute it stops trying and says so.

## Building <!-- section:id="desktop-building" status="done" -->

Building needs a Rust toolchain and Bun, as well as what the browser version needs. Rust is pinned to 1.93.1 in `rust-toolchain.toml`, and on Linux the window needs WebKitGTK and the related system libraries. `bun run doctor` reports what is missing and changes nothing.

| Command | Result |
| --- | --- |
| `bun run desktop:dev` | The app in a window, with the interface reloading as it is edited. |
| `bun run desktop:build` | The installable app for this machine, under `src-tauri/target/release/bundle/`. On Linux, a `.deb` and an `.rpm`. |
| `bun run desktop:helper` | The helper alone. |
| `bun run test:desktop` | Builds the helper, then runs the shell's own tests. |

The helper is compiled with Bun, which packs the server and a JavaScript runtime into one file. That file is most of the app's size: about 86 MB of roughly 90 MB on an Apple silicon Mac, where the shell itself is under 5 MB. The server's tests run on Bun, and a further set of tests drives the compiled helper itself.

## Releasing <!-- section:id="desktop-releasing" status="draft" -->

What is built so far is an app for the machine it was built on. Still to be designed and done before it is handed to other people:

- **Signing.** A macOS build is signed only for local use. Distribution needs a Developer ID signature and notarisation, and the helper, being a JavaScript runtime that compiles code as it runs, will need the entitlement for that under the hardened runtime. Windows needs its own signing, and the Linux packages are not signed.
- **Windows and Linux.** The shell is written for all three systems. Linux builds a `.deb` and an `.rpm`, with no AppImage, and has been run on Fedora 45 in a distrobox; Debian, Ubuntu and Arch have not been tried. Windows has not been built or run, and the loopback port the helper falls back to on Windows has not been exercised in the app.
- **Updates.** Nothing checks for or installs a new version. Updates should be signed, and refused when the signature does not match.
- **Building for release.** Builds for every system should come from a clean machine, not from a developer's.

## Not planned <!-- section:id="desktop-not-planned" status="done" -->

A phone or tablet version is not planned, and Sakuban does not offer a way to reach a workspace from another device. Reaching the author's computer from a phone is the business of a chat harness that already does it; Sakuban is meant to work alongside one, the same way it leaves signing in to the agent tools.
