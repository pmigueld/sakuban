<p align="center">
  <img src=".github/banner.svg" alt="Sakuban — flowing card columns connected by an agent" width="100%">
</p>

# Sakuban (策盤)

*Just according to keikaku.*

A living specification that agents build from.

You write one flowing markdown document, split across as many files as it needs, and can switch it to a Gingko-style tree of cards in columns when you want to work on its shape. Models implement sections of it in the background, each in its own git worktree. You read their work side by side and keep what is good. The specification is the only input a model gets, so the same section can be handed to several models and the results compared.

The design is written down in [`spec/`](spec/), in the format Sakuban itself reads. Start with [`spec/00-vision.md`](spec/00-vision.md).

## Run it

Requires Node 20.11 or later and [Bun](https://bun.sh) (or npm) for installing dependencies, plus git.

```sh
bun install
bun run dev            # http://localhost:3000, on this repository's own spec/
```

To open another project, point Sakuban at its folder. The project needs a `spec/` folder of markdown files; Sakuban offers to create the first chapter if there is none.

```sh
node bin/sakuban.mjs /path/to/project --port 3000
```

For a built copy instead of the development server:

```sh
bun run build
bun run start
```

## Desktop app

Sakuban can also be built as an app with its own window, using [Tauri 2](https://tauri.app). It is the same interface and the same server; the server runs as a helper process that only the app can reach, with no network port open. This needs a [Rust](https://rustup.rs) toolchain as well as Bun.

```sh
bun run desktop:dev      # the app in a window, reloading as the interface is edited
bun run desktop:build    # the installable app, under src-tauri/target/release/bundle/
```

On macOS the last step of a build lays out the disk image's window by driving Finder. Where that is not possible, such as a remote or automated session, build with `CI=true bun run desktop:build`, which skips it.

Open a project with File → Open Folder, by dropping its folder on the app's icon, or by naming it: `open -a Sakuban /path/to/project` on macOS. The app starts in the folder that was open last.

The build is for the machine it was made on and is not signed for distribution; signing, updates and builds for Windows and Linux are not done yet. How the app is put together, and what the page inside it may and may not do, is in [`spec/06-desktop.md`](spec/06-desktop.md).

## Agents

Sakuban does not call model APIs and never asks for or stores an API key. It drives command-line agents already installed on your machine, using whatever each is signed in to: your own subscription, or a tool such as opencode that manages provider credentials itself.

- [Claude Code](https://claude.com/claude-code) (`claude`)
- [opencode](https://opencode.ai) (`opencode`)
- any other command, configured in `~/.sakuban/config.json`

A run starts the agent in a fresh worktree under `~/.sakuban/worktrees/`, on its own branch, and allows it to edit files and run commands there without asking. It is told not to push, and Claude Code is started with `git push` denied. See [`spec/03-execution.md`](spec/03-execution.md) for the details and [`spec/05-server.md`](spec/05-server.md) for configuration.

Runs need the project to be a git repository with at least one commit. Run records are kept in `.sakuban/` inside the project and are ignored by git.

## The same context, outside Sakuban

```sh
node bin/sakuban.mjs context                              # list every section
node bin/sakuban.mjs context 03-execution#lifecycle       # the context a model would be given
node bin/sakuban.mjs context 03-execution#runs --chain    # a section and everything beneath it
```

## Themes an agent can set

Beyond the built-in themes, Sakuban wears any theme published in `~/.sakuban/themes/`. Ask an agent on this machine (in Claude Code, Codex or any other harness) to "give Sakuban a Tokyo Night theme" and tell it to run `sakuban theme guide`.

```sh
node bin/sakuban.mjs theme guide                  # the format, the colour roles and the limits
node bin/sakuban.mjs theme check nightfall.json   # is it accepted, and how readable is it
node bin/sakuban.mjs theme set nightfall.json     # publish it and switch Sakuban to it
node bin/sakuban.mjs theme set system             # back to following the system
```

Sakuban takes the theme up the next time its window is opened or brought to the front, and says that it did. A theme is colours only: it cannot carry CSS, fonts or images, its text is held to a minimum contrast on every surface Sakuban draws it on, and the colours for succeeded, warning and failed are not its to change. See [`spec/05-server.md`](spec/05-server.md) for the format and the reasons. The desktop app shows published themes too, but does not install the `sakuban` command; run it from a checkout.

## Develop

```sh
bun run test           # vitest: core, interface and server, including the compiled desktop helper
bun run test:desktop   # cargo: the desktop shell
bun run lint           # type-check the client and the server
```

| Folder | What is in it |
| --- | --- |
| `spec/` | The specification of Sakuban itself |
| `src/core/` | Parsing, lossless edits, links and the context compiler. Shared by the server and the browser |
| `src/features/`, `src/store/` | The interface |
| `server/` | The local server: files, git, agents and runs. `server/desktop.ts` is the same server as the desktop app's helper |
| `src/desktop/` | The interface's side of the desktop app: everything the page may ask the shell for |
| `src-tauri/` | The desktop shell: the window, and the only way from the page to the helper |
| `scripts/` | Build steps, such as compiling the helper |

The server listens on the loopback interface only and answers only its own page, but any program running as you can call it, just as it could run the same commands itself. The desktop app opens no port: its helper listens on a socket file only your account can reach.

## Licence

MIT. See [`LICENSE`](LICENSE).
