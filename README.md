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

## Develop

```sh
bun run test     # vitest: core, interface and server
bun run lint     # type-check the client and the server
```

| Folder | What is in it |
| --- | --- |
| `spec/` | The specification of Sakuban itself |
| `src/core/` | Parsing, lossless edits, links and the context compiler. Shared by the server and the browser |
| `src/features/`, `src/store/` | The interface |
| `server/` | The local server: files, git, agents and runs |

The server listens on the loopback interface only and answers only its own page, but any program running as you can call it, just as it could run the same commands itself.

## Licence

MIT. See [`LICENSE`](LICENSE).
