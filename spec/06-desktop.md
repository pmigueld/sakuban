---
title: Desktop App
---

# Desktop App <!-- section:id="desktop" status="done" -->

Sakuban is an app with its own window. The interface and the [[05-server|engine]] are parts of one program, in one process, and the same program answers the commands of [[05-server#command-line|the command line]].

The app is where agents run. The web editor, the same interface in a browser, edits a document and starts no agent, see [[05-server#run-mode|Running agents or only editing]].

The interface is drawn with Rune, a toolkit for Rust that draws every part of it itself. There is no web page in the app and no web engine under it, so a document has nothing to run a script in.

## Parts <!-- section:id="desktop-parts" status="done" -->

| Part | What it is | What it does |
| --- | --- | --- |
| Interface | `crates/sakuban-ui`, the views and the state behind them | Shows the document and the runs, and takes the author's edits. It touches no file, no process and no network; it asks for them, see [[#desktop-bridge]] |
| Host | `crates/sakuban-app`, the program itself | The window, the menu, which folder is open, web links, pictures, preferences, and passing requests to the engine |
| Engine | `crates/sakuban-engine`, see [[05-server]] | Files, git, agents and runs |

What the parts share, such as the parser and the context compiler, is in `crates/sakuban-core`. There must be exactly one of each, because a run is refused when the interface and the engine disagree about a [[02-context#revision|revision]].

The app takes no settings from the folder it opens but the two in `sakuban.config.json`, neither of which can run anything. A workspace can be somebody else's repository, and opening one must not run anything in it or change how Sakuban behaves, see [[05-server#config|Configuration]].

## What the interface may ask <!-- section:id="desktop-bridge" status="done" -->

The interface reaches everything outside itself through one list, the `Backend` of `crates/sakuban-ui/src/backend.rs`. That is what lets the same views run on the app's engine, on a browser's storage, and on neither in the tests.

| It asks | What the host does |
| --- | --- |
| One of the engine's [[05-server#api|requests]] | Hands it to a worker thread and brings back the answer. |
| Choose a folder | Shows the system's folder chooser and opens what the author picks. |
| Open a folder | Opens a folder the host itself reported: one that was chosen, dropped on the window, or named by a second start. |
| Open a recent folder | Opens one of the folders opened recently. One that is no longer in the list is refused. |
| Open a web link | Opens an `http` or `https` address in the author's browser, see [[#desktop-window]]. |
| Fetch a picture | Fetches a picture the document refers to, see [[#desktop-window]]. |
| Read or keep a preference | Keeps it in the author's Sakuban folder. |

At most eight requests are worked on at once. Changes to chapters are made one at a time and in the order they were asked for, and anything asked after a change waits until that change is written, so an answer never shows the text from before it.

A request belongs to the workspace it was asked in. The host numbers every opening of a folder, tells the interface the number, and expects it back with each request. A request for a workspace the app has left is refused, however long it waited: something saved in one workspace can never be written into the next. Events carry the number too, and the interface drops those of a workspace that is no longer shown.

### What this does not stop <!-- section:id="desktop-limits" status="done" -->

This list keeps the parts apart; it is not a wall between programs. The interface is Sakuban's own code in the same process as the engine, and nothing the document says is ever run, see [[04-interface#untrusted-text|Untrusted text]].

What is left is what Sakuban is for. A section somebody else wrote becomes an agent's instructions when the author runs it, and an agent on the author's machine can do what the author can. [[03-execution#isolation|Isolation]] is what limits that.

## Who may reach the app <!-- section:id="desktop-access" status="done" -->

The app opens no network port, so no web page and no other computer can reach it.

One app runs for each settings folder. A second start gives the folder it was named to the app that is running, brings that window forward, and ends. For this the app listens on a socket file in a folder that only the author's account can enter, and on Linux under its name on the session bus as well; on macOS an installed app is found by the system itself. All that can be said there is to come forward and to open a folder, the same as the author can do from the menu.

This shuts out other accounts on the machine and every web page. It is still not a boundary against a program running as the author, which can run the same agents itself.

## The window shows the interface <!-- section:id="desktop-window" status="done" -->

The window shows Sakuban's own interface and nothing else.

- A link in the document opens in the author's own browser, and only when it is an ordinary `http` or `https` address without a user name or password in it, of at most 2,048 characters. At most eight are opened within ten seconds.
- The only thing the app itself loads from the network is a picture the document refers to over `https`. It sends no cookies, gives up after 45 seconds, and shows nothing larger than 16 MiB.
- The typefaces are part of the interface, in the app and in the web editor alike, so opening Sakuban does not contact a font service.

## Opening a workspace <!-- section:id="desktop-workspace" status="done" -->

One workspace is open at a time, in one window. The author opens a folder from the File menu, from the Files button in the header where the desktop shows no menu, from the welcome page shown when nothing is open, by dropping it on the window, or by naming it when the app is started. On macOS a folder can also be dropped on the app's icon. The app starts in the folder that was open last, with the window where it was.

Another folder is opened only once the text being written is saved and every change is on disk. If the text cannot be saved, the folder stays open and the editor says why. Then an engine is opened for the new folder. Until it is ready the author can go on writing in the old one, and that text is saved before the window changes over; the old engine is closed in the background after that. Runs in the old folder carry on, see [[#desktop-lifetime]]. The interface keeps nothing from one workspace to the next. Choosing the folder that is already open changes nothing.

Choosing a project's specification folder opens the project, as in [[05-server#process|Process]], and the app says that it did. The project, not the folder chosen, is what is remembered.

If a folder cannot be opened, the app says why, and what was open stays open; with nothing open, the welcome page says it. The ten folders opened last are kept in `desktop.json` in the author's Sakuban folder; folders that no longer exist are not offered, and the File menu can clear the list.

On Linux the menu is offered to the desktop's global menu, which KDE Plasma has. Where the desktop has none, no menu bar is shown, and the header has a Files button instead, with “Open a folder…” and the folders opened recently. The window itself then takes the menu's shortcuts: Ctrl + O opens a folder, Ctrl + Q or Ctrl + W quits, and F11 turns full screen on and off.

## Environment <!-- section:id="desktop-environment" status="done" -->

An app started from the Dock or a launcher is given a bare environment: no `PATH` entries for the places agent tools are installed, and nothing the author's shell profile sets. `claude` would not be found, or would run with different settings than in a terminal.

So the app takes on the environment the author's login shell would have, read once when it starts by asking that shell to print it. A run then behaves like a run from an app started in a terminal, where the app keeps the environment it was given. The values are held in memory and passed on, never stored, which keeps to [[03-execution#sign-in|Bring your own subscription]]: Sakuban does not ask for, look for or keep any credential, and an agent sees exactly what it would see if the author ran it by hand.

A profile that takes more than six seconds, or a shell that is not one of the common ones, leaves the app with the environment it was started with.

## The context command <!-- section:id="desktop-context" status="done" -->

The app's own program answers `sakuban context`, so a slice can be handed to an agent in a chat harness without Sakuban's source on the machine. On macOS it is `Sakuban.app/Contents/MacOS/sakuban context [ref] [--chain] [--root <folder>]`; the `.deb` and the `.rpm` install it as `sakuban`. It prints and exits; it opens no window and does not need the app to be running. `sakuban propose` works the same way.

## Runs and the app's lifetime <!-- section:id="desktop-lifetime" status="done" -->

Quitting the app closes the engine and nothing else. Agents run apart from the app, see [[03-execution#lifecycle]]: a run in progress carries on, and the next time its workspace is opened it is followed again or finalised. Each agent is started through the app's own program in a mode of its own, which waits beside the agent and records how it ended.

On macOS, closing the window leaves the app running. On Linux it quits the app.

**Text being written is saved before the app goes.** Quitting saves the open editor and waits for every change to be on disk. If the text cannot be saved, the app asks whether to keep writing or to quit without it. There are two cases in which it cannot ask:

- The system ends the session. The app saves at once and waits at most three seconds.
- A program asks it to stop, with `SIGTERM`, `SIGINT` or `SIGHUP`, as a terminal does when it is closed. The app saves at once in the same way and then ends. The same signal a second time ends it without waiting.

A text that cannot be saved in these two cases is kept in the author's Sakuban folder, `~/.sakuban/state/<workspace>/drafts/`, where only the author can read it. The next time that workspace opens it is in the editor again, for the author to save or to discard. If its section or chapter has changed in the meantime, it is shown above the document instead and can be saved as a new chapter. The copy goes once the text is saved or discarded. No copy is kept while the author types, so unsaved text is lost when the app is killed or the machine stops.

## Building <!-- section:id="desktop-building" status="done" -->

Building needs git, a C compiler and the Rust toolchain that `rust-toolchain.toml` pins, and on Linux the Vulkan loader, xkbcommon with its X11 part, the Wayland client library, fontconfig and OpenSSL 3. `cargo xtask doctor` reports what is missing and changes nothing.

| Command | Result |
| --- | --- |
| `cargo run -- [folder]` | The app in a window. |
| `cargo xtask check` | Format, comments, lints, every test, and the web editor's build. |
| `cargo xtask bundle` | The packages for this system, in `dist/`: `Sakuban.app`, a `.zip` and a `.dmg` on macOS; a `.deb`, an `.rpm`, an AppImage and a `.tar.gz` on Linux. |
| `cargo xtask web` | The web editor, in `dist/web`. |

The macOS app needs macOS 13. A Linux package needs at least the glibc it was built with; the container in `packaging/linux/Dockerfile` is Ubuntu 22.04, so what it makes runs with glibc 2.35 and newer.

Every package and the web editor carry the licence texts of the libraries, typefaces and icons in them, gathered from their sources when the package is made. A library that ships without its licence text stops the build.

## Releasing <!-- section:id="desktop-releasing" status="draft" -->

A tag `v` followed by the version of the workspace starts `.github/workflows/release.yml`. It builds the packages for macOS and Linux, each for arm64 and x86_64, and an archive of the web editor, on clean machines. Only when every one of these files is there does it put them with their checksums in a draft release, which then holds those files and no others. A person looks at the draft and publishes it. A release that is published is not changed any more. The workflow can also be started by hand: on a branch it makes the files and no release, and it publishes the web editor to GitHub Pages when asked to. Still to be done before the app is handed to other people:

- **Signing.** The workflow signs the macOS app with a Developer ID and has Apple notarise it when the secrets for that are set in the repository. It does this apart from the build, in a job that runs nothing that was built. Without the secrets the names of the macOS files end in `-unsigned`, and the notes of the release say that macOS will not open the app until the reader allows it. With only some of the secrets the release fails. The Linux packages are not signed.
- **Systems it has run on.** The app has been run on macOS on arm64 and on Ubuntu 22.04 on arm64. The x86_64 packages have never been run, and neither has the app on another Linux distribution.
- **Windows.** It is not supported, and nothing is packaged for it.
- **Updates.** Nothing checks for or installs a new version. Updates should be signed, and refused when the signature does not match.

## Not planned <!-- section:id="desktop-not-planned" status="done" -->

A phone or tablet version is not planned, and Sakuban does not offer a way to reach a workspace from another device. Reaching the author's computer from a phone is the business of a chat harness that already does it; Sakuban is meant to work alongside one, the same way it leaves signing in to the agent tools.
