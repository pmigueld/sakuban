# Post-mortem: linux-fresh-clone

- **DATE:** 2026-11-30
- **BRANCH:** linux/portable-build (stacked on PR #27, which moved the project to Bun only)
- **ISSUE TRACKER NUMBER:** none
- **SHORT LABEL:** linux-fresh-clone

## Symptoms

1. Under Bun 1.3.10, `bun run desktop:dev` opened a blank window. The watcher stalled while cargo was writing `src-tauri/target`.
2. Under Bun 1.3.10, the first install rewrote the committed `bun.lock`. The lockfile in the repository could not be read by that Bun version.
3. On a fresh clone, `bun run test:desktop` failed before any test ran, because `src-tauri/binaries/` did not exist.
4. On Linux, most of the app menu was greyed out: Close Window, Quit, Undo, Redo, Full Screen, Minimize and Maximize. Cut, Copy, Paste and Select All looked enabled but did nothing.
5. The first CI run of this branch failed 8 tests on both `ubuntu-24.04` and `macos-15`: two `checkoutGuards` tests in `places.test.ts` and `bugs-engine-filters.property.test.ts`, and six in `perf-server-repo-paths.property.test.ts`.

## Causes

1. Vite's file watcher stalled under Bun 1.3.10 when the watched folder changed rapidly. The desktop build writes `src-tauri/target` constantly, and Vite watched it. Watching `src-tauri` serves no purpose, because nothing in it is served to the page.
2. The project did not pin Bun. Bun 1.3.10 cannot read the lockfile written by a newer release.
3. `src-tauri/binaries/` holds the compiled helper, is ignored by git, and is written by `scripts/build-helper.ts`. `test:desktop` ran `cargo test` without building the helper first, so the Tauri build script found no binary to bundle.
4. The menu used Tauri's predefined items. On GTK, muda 0.20.0 implements only Separator, Copy, Cut, Paste, Select All and About, and draws every other predefined item disabled. Its Copy, Cut, Paste and Select All send keystrokes through libxdo, which this build does not enable and which is X11-only. Development had only ever happened on macOS, where every predefined item works.
5. Tests read the machine's git configuration. The runners have git-lfs filters in their global configuration, so `checkoutGuards` listed `filter.lfs.*` beside the test's own drivers. The Ubuntu runner has no commit identity, so `git commit` in the repository-paths test exited 128. The Mac Mini has an identity and no lfs, so neither showed there.

## Fixes

1. `bun@1.4.4` is pinned in `package.json` (`packageManager`) and in `mise.toml`. Under 1.4.4, Vite uses inotify, and no stall was seen. `vite.config.ts` also ignores `src-tauri`, with a path-prefix predicate rather than globs, so checkout paths containing glob characters or living inside `.cindy-worktrees` still work.
2. The same pin fixes the lockfile rewrite. Bun 1.4.4 reads the committed `bun.lock` without rewriting it.
3. `test:desktop` now runs `bun run desktop:helper` before `cargo test --locked`.
4. On Linux, Quit, Close Window, Full Screen, Minimize and Maximize are the app's own menu items with their own handlers. Cut, Copy, Paste and Select All run WebKitGTK's editing commands on the webview. Undo and Redo are left to the page's own keys. macOS keeps the predefined items.
5. `scripts/test.ts` starts every test file with `GIT_CONFIG_GLOBAL` set to the null device and `GIT_CONFIG_NOSYSTEM=1`, and the repository-paths test names its own commit identity. Reproduced locally with a global config holding lfs filters: 8 fail before, 0 after.

Related changes on this branch: Rust is pinned to 1.93.1 in `rust-toolchain.toml`; `bun run doctor` checks the machine before setup; `distrobox.ini` provides a Fedora 45 container for immutable Linux; the test memory budget respects cgroup limits; and CI runs on `ubuntu-24.04` and `macos-15`.

## Open

- Once, with cargo compiling the desktop app at the same time, `perf-server-repo-paths.property.test.ts` failed one test. It did not fail again in 15 runs under full CPU load or in a second full suite run. Its output was not kept.
- Windows is not built or tested.
- AppImage is not produced, because linuxdeploy fails on newer distributions. Only `deb` and `rpm` are built.
- Debian, Ubuntu and Arch package lists in the README come from the Tauri prerequisites and have not been tried. Fedora 45 (Bazzite, in a distrobox) is the tested Linux.

See `docs/adr/0028-toolchains-are-pinned-and-linux-ships-packages.md` for the decisions.
