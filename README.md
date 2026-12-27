<p align="center">
  <img src=".github/banner.svg" alt="Sakuban — flowing card columns connected by an agent" width="100%">
</p>

# Sakuban (策盤)

*Just according to keikaku.*

A living specification that agents build from.

You write one markdown document, split across as many files as it needs. It opens as a Gingko-style tree of cards in columns, for working on its shape, and switches to one flowing page for reading through. Models implement sections of it in the background, each in its own git worktree. You read their work side by side and keep what is good. The specification is the only input a model gets, so the same section can be handed to several models and the results compared.

The design is written down in [`spec/`](spec/), in the format Sakuban itself reads. Start with [`spec/00-vision.md`](spec/00-vision.md).

## Two views

The header switches between two views of the same workspace.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/views-dark.gif">
  <img src=".github/screenshots/views-light.gif" alt="The views of Sakuban, each shown in every theme in turn" width="100%">
</picture>

- **Columns** is what a workspace opens in: the specification as a tree of cards, each section between its parent and its subsections.
- **Document** is the same sections as one flowing page. The margin beside it holds everything about the selected section that is not its text: here, its runs.

The picture follows your light or dark setting. It was recorded with an earlier version of the app, so details differ.

## Run it

Sakuban is a desktop app for macOS and Linux. Windows is not supported yet. Building it from this repository needs git, a C compiler and [Rust](https://rustup.rs). The Rust version is pinned in `rust-toolchain.toml`; `rustup` reads that file and installs the version the first time it is needed.

| System | Install first |
| --- | --- |
| macOS 13 or newer | Xcode Command Line Tools: `xcode-select --install` |
| Debian, Ubuntu | `sudo apt install git procps util-linux build-essential libvulkan1 libxkbcommon0 libxkbcommon-x11-0 libwayland-client0 libfontconfig1 libssl3` |
| Fedora | `sudo dnf install git procps-ng util-linux gcc vulkan-loader libxkbcommon libxkbcommon-x11 libwayland-client fontconfig openssl-libs` |
| Arch | `sudo pacman -S --needed git procps-ng util-linux gcc vulkan-icd-loader libxkbcommon libxkbcommon-x11 wayland fontconfig openssl` |

```sh
cargo xtask doctor               # read-only: reports what is missing and changes nothing
cargo run -- /path/to/project    # the app in a window, on that project
cargo run -- .                   # on this repository's own spec/
```

The project needs a `spec/` folder of markdown files; Sakuban offers to create the first chapter if there is none. Started without a folder, the app opens the project that was open last. Another project is opened with File → Open Folder, by dropping its folder on the window, or by naming it in a second start. On Linux there is a File menu only where the desktop shows a global menu, as KDE Plasma can; elsewhere the Files button in the header opens a folder.

It has been run on macOS on Apple silicon, and from its packages on Ubuntu 22.04 and Fedora 45 on arm64. No x86_64 build has been run, and the package names for Arch have not been tried.

### Packages

```sh
cargo xtask bundle                     # everything this system can make, into dist/
cargo xtask bundle --format app        # only the .app on macOS; also zip, dmg, tar, deb, rpm, appimage
```

On macOS this makes `Sakuban.app`, a `.zip` and a `.dmg`. On Linux it makes a `.deb`, an `.rpm`, an AppImage and a `.tar.gz`; the tools it needs are listed by `cargo xtask doctor`. A Linux package needs at least the glibc of the system it was built on, so build in the container of `packaging/linux/Dockerfile`, which is Ubuntu 22.04 and gives packages for glibc 2.35 and newer:

```sh
docker build -t sakuban-linux:22.04 packaging/linux
docker run --rm -v "$PWD":/work sakuban-linux:22.04 cargo xtask bundle
```

An app built this way is not signed for distribution: on macOS it is signed ad hoc, which is enough for the machine it was built on, and the names of the `.zip` and the `.dmg` end in `-unsigned`. Every package carries the licences of the libraries, typefaces and icons in it. How the app is put together, and how a release is made, is in [`spec/06-desktop.md`](spec/06-desktop.md).

### In a browser

The same interface also runs in a browser, as an editor only: it has no agents, no runs and no git history.

```sh
cargo xtask web                                     # into dist/web; also needs wasm-bindgen and python3
python3 -m http.server --directory dist/web 8000    # or any other static web server
```

There is no server behind it. In Chrome and Edge it opens a folder on your computer, once you allow it. Every browser can also keep one document of its own, which markdown files can be brought into and saved out of. That document exists in that browser only. See [`spec/05-server.md`](spec/05-server.md#running-agents-or-only-editing).

## Agents

Sakuban does not call model APIs and never asks for or stores an API key. It drives command-line agents already installed on your machine, using whatever each is signed in to: your own subscription, or a tool such as opencode that manages provider credentials itself.

- [Claude Code](https://claude.com/claude-code) (`claude`)
- [Pi](https://pi.dev) (`pi`), which reaches many providers, a ChatGPT plan among them
- [Codex](https://developers.openai.com/codex/cli/) (`codex`)
- [opencode](https://opencode.ai) (`opencode`)
- any other command, configured in `~/.sakuban/config.json`

A run starts the agent on its own branch, with a worktree under `~/.sakuban/worktrees/`, and allows it to edit files and run commands without asking. It is told not to push, and Claude Code is started with `git push` denied.

Where a run's agent works is its **isolation**, set per agent in `~/.sakuban/config.json` and never by a project:

| `isolation` | Where the work happens | Needs |
| --- | --- | --- |
| `off` | On your machine, in the run's worktree | Nothing |
| `container` | Pi stays on your machine with its sign-in; its file and shell tools run in a Docker container with no network, holding a copy of the run's work | [Docker](https://www.docker.com/products/docker-desktop/) running |
| `sandbox` | Claude Code runs whole in a [Docker Sandbox](https://docs.docker.com/ai/sandboxes/), a virtual machine per run; the sign-in stays in your keychain | `sbx`, signed in; sign Claude in once with `sbx run --rm claude` and `/login` |

Pi's runs use `container` unless you choose otherwise, since Pi never asks before an action; every other agent's use `off`. An agent whose isolation cannot be used is shown unavailable with the reason, and its runs are refused rather than started without their boundary. The work of an isolated run comes back to its branch as git objects when the agent ends.

A `container` run keeps file contents and commands inside the container, but not whether a path exists on your machine: Pi itself stays on your machine and still checks some paths there. A timeout or an abort stops the command and what is in its process group; a process that starts its own session keeps running until the run's container is removed when the run ends.

```json
{
  "agents": { "claude": { "isolation": "sandbox" }, "pi": { "isolation": "container" } },
  "container": { "image": "node:24-bookworm" },
  "sandbox": { "memory": "4g", "cpus": 4 }
}
```

Another image works if it has `sh`, `git` and `setsid` (util-linux or busybox). See [`spec/03-execution.md`](spec/03-execution.md) for the details and [`spec/05-server.md`](spec/05-server.md) for configuration.

Runs need the project to be a git repository with at least one commit. Run records are kept in `.sakuban/` inside the project and are ignored by git.

## The same context, outside Sakuban

Sakuban is meant to work alongside a chat harness such as T3 Code or Cindy: the harness holds the conversation, Sakuban holds the specification. Any agent can be handed exactly the slice a run would get, by the same program that is the app:

```sh
sakuban context                               # list every section
sakuban context 03-execution#lifecycle        # the context a model would be given
sakuban context 03-execution#runs --chain     # a section and everything beneath it
sakuban propose 03-execution.md draft.md      # queue a changed chapter for your review; never writes it
```

Both commands work on the project in the current folder, or on the one named with `--root <folder>`. The `.deb` and the `.rpm` install `sakuban` on the `PATH`. On macOS it is inside the app: `Sakuban.app/Contents/MacOS/sakuban context <ref>`. From this repository it is `cargo run -q -- context <ref>`.

## Develop

```sh
cargo xtask check                 # format, comments, lints, tests and the web build
cargo xtask check sakuban-core    # the same for the named crates only
cargo test --workspace            # the tests alone
cargo test -p sakuban-ui <name>   # one crate's tests, or those whose name contains <name>
cargo xtask verify                # TLA+ model checks via tla-mc (cargo install tla-mc --version 0.3.0 --locked)
cargo xtask comments              # code comments that should not be there
```

A debug build can draw a named screen to a picture without opening a window, which is the quickest way to see a change:

```sh
cargo run -- --list-scenes
cargo run -- --snap page.png --scene page --theme dark --size 1360x860
```

The checks of the web editor in Chromium, Firefox and WebKit are described in [`crates/sakuban-web/checks`](crates/sakuban-web/checks/README.md). They are the only part that needs Node.

The code carries no comments. A design decision goes in [`docs/adr/`](docs/adr/).

| Folder | What is in it |
| --- | --- |
| `spec/` | The specification of Sakuban itself |
| `docs/adr/` | Why the code is the way it is: one decision record per decision |
| `crates/sakuban-core/` | Parsing, lossless edits, links and the context compiler, and the requests and answers the other crates share |
| `crates/sakuban-engine/` | Files, git, agents and runs. It runs inside the app |
| `crates/sakuban-ui/` | The interface, drawn with [Rune](https://github.com/anomalyco/rune). The same on the desktop and in a browser |
| `crates/sakuban-app/` | The `sakuban` program: the window, the menus, opening folders and the command line |
| `crates/sakuban-web/` | The web editor: the interface in a browser, with the browser's own storage behind it |
| `packaging/` | Icons and what the macOS and Linux packages are made from |
| `verify/tla/` | TLA+ models of the protocols where programs and requests interleave |
| `xtask/` | Checks, builds and packages: `cargo xtask` |

The app opens no network port, so no web page and no other computer can reach it. That is no boundary against a program running as you, which can run the same commands itself.

## Licence

MIT. See [`LICENSE`](LICENSE).
