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

Each view is shown in each of Modern's three sets of colours (Neutral, Catppuccin and Solarized), light and dark. The picture follows your light or dark setting. It shows Sakuban's own specification; the runs were made by a stand-in agent that calls no model. It was made before the Ledger and the Retro theme were removed, so it still shows both.

## Run it

Requires [Bun](https://bun.sh) and git, on macOS or Linux. Windows is not supported yet. The Bun version is pinned to 1.4.4 in `package.json`; use that one, because Bun 1.3.10 rewrites the lockfile.

| System | Install first |
| --- | --- |
| macOS | Xcode Command Line Tools: `xcode-select --install` |
| Fedora | `sudo dnf install git procps-ng webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel librsvg2-devel libxdo-devel gcc gcc-c++` |
| Debian, Ubuntu | `sudo apt install git procps build-essential libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev` |
| Arch | `sudo pacman -S --needed git procps-ng webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg xdotool` |
| Immutable Fedora, such as Bazzite or Silverblue | Nothing on the host but Bun and Rust. The packages go in a distrobox, see [Desktop app](#desktop-app) |

The packages are needed for the desktop app only: `bun run dev` needs Bun and git.

```sh
bun install
bun run doctor         # read-only: reports what is missing and changes nothing
bun run dev            # http://localhost:3000, on this repository's own spec/
```

The desktop app and the TLA+ model checks also need [Rust](https://rustup.rs). The toolchain is pinned to 1.93.1 in `rust-toolchain.toml`, and `rustup` reads that file itself, so it installs that version the first time it is needed. `mise install` installs the pinned Bun and `tla-mc` from `mise.toml`, if you use [mise](https://mise.jdx.dev); Rust is left to `rustup`.

To open another project, point Sakuban at its folder. The project needs a `spec/` folder of markdown files; Sakuban offers to create the first chapter if there is none.

```sh
bun bin/sakuban.mjs /path/to/project --port 3000           # the document, and runs shown read-only
bun bin/sakuban.mjs /path/to/project --port 3000 --runs    # runs started from the browser as well
```

Agents run from the desktop app. A copy opened in a browser shows the document, its history and every run, but starts and changes none unless it is started with `--runs`; the development server (`bun run dev`) always runs them. See [`spec/05-server.md`](spec/05-server.md#running-agents-or-only-reading).

For a built copy instead of the development server:

```sh
bun run build
bun run start
```

## Desktop app

Sakuban can also be built as an app with its own window, using [Tauri 2](https://tauri.app). It is the same interface and the same server; the server runs as a helper process that only the app can reach, with no network port open. This needs the packages in the table above, a [Rust](https://rustup.rs) toolchain and Bun.

```sh
bun run desktop:dev      # the app in a window, reloading as the interface is edited
bun run desktop:build    # the installable app, under src-tauri/target/release/bundle/
```

On macOS the last step of a build lays out the disk image's window by driving Finder. Where that is not possible, such as a remote or automated session, build with `CI=true bun run desktop:build`, which skips it.

On Linux, `desktop:build` makes a `.deb` and an `.rpm` package, and no AppImage. Linux has been run on Fedora 45 (Bazzite, in a distrobox). Debian, Ubuntu and Arch are listed from Tauri's prerequisites and have not been tried.

On an immutable system such as Bazzite or Silverblue, install the packages in a distrobox rather than on the host:

```sh
distrobox assemble create --file distrobox.ini    # creates sakuban-dev, from Fedora 45
distrobox enter sakuban-dev
bun run desktop:dev                               # in the repository, from inside the container
```

The container shares your home folder, so Bun and Rust are not installed in it: the copies in `~/.bun` and `~/.cargo` on the host are used there. If `bun` or `cargo` is not found inside the container, add `~/.bun/bin` and `~/.cargo/bin` to its `PATH`.

Open a project with File → Open Folder, or by naming it: `open -a Sakuban /path/to/project` on macOS, and `sakuban /path/to/project` on Linux, where `sakuban` is the app's binary (`src-tauri/target/release/sakuban` in a build). On macOS a folder can also be dropped on the app's icon. The app starts in the folder that was open last.

The build is for the machine it was made on and is not signed for distribution. Signing and updates are not done yet, and neither are Windows builds. How the app is put together, and what the page inside it may and may not do, is in [`spec/06-desktop.md`](spec/06-desktop.md).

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

Sakuban is meant to work alongside a chat harness such as T3 Code or Cindy: the harness holds the conversation, Sakuban holds the specification. Any agent can be handed exactly the slice a run would get:

```sh
bun bin/sakuban.mjs context                               # list every section
bun bin/sakuban.mjs context 03-execution#lifecycle        # the context a model would be given
bun bin/sakuban.mjs context 03-execution#runs --chain     # a section and everything beneath it
```

The desktop app's helper answers the same command, without the source: `Sakuban.app/Contents/MacOS/sakuban-helper context <ref>` on macOS.

## Develop

```sh
bun run test                            # bun test: core, interface and server, including the compiled desktop helper
bun run test <paths> [-t pattern]       # run matching test files, for example one file
bun run test:changed                    # only test files that reach a file changed since the last commit
bun run test:watch <paths>              # watch the named files (pass a path; watching all puts them in one process)
bun run test:desktop                    # builds the helper, then runs the desktop shell's cargo tests
bun run lint                            # type-check the client, server and tests, and refuse new code comments
bun run verify:tla                      # TLA+ model checks via tla-mc (installed by mise, or: cargo install tla-mc --version 0.3.0 --locked)
bun run bench [server|ui|all] [pattern] # mitata benchmarks
```

A bare `bun test` is refused: every test file must start through the runner (`bun run test`), which sets up its isolated environment and shares cores and memory.

The code carries no comments. A design decision goes in [`docs/adr/`](docs/adr/). `scripts/comment-ratchet.json` can hold a file that still has comments to the number it has, and `/delete-comment` clears them.

| Folder | What is in it |
| --- | --- |
| `spec/` | The specification of Sakuban itself |
| `docs/adr/` | Why the code is the way it is: one decision record per decision |
| `src/core/` | Parsing, lossless edits, links and the context compiler. Shared by the server and the browser |
| `src/features/`, `src/store/` | The interface |
| `server/` | The local server: files, git, agents and runs. `server/desktop.ts` is the same server as the desktop app's helper |
| `src/desktop/` | The interface's side of the desktop app: everything the page may ask the shell for |
| `src-tauri/` | The desktop shell: the window, and the only way from the page to the helper |
| `scripts/` | Build steps, such as compiling the helper |

The server listens on the loopback interface only and answers only its own page, but any program running as you can call it, just as it could run the same commands itself. The desktop app opens no port: its helper listens on a socket file only your account can reach.

## Licence

MIT. See [`LICENSE`](LICENSE).
