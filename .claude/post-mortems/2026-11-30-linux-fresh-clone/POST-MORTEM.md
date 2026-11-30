# Post-mortem: linux-fresh-clone

- **DATE:** 2026-11-30
- **BRANCH:** linux/portable-build (stacked on PR #27, which moved the project to Bun only)
- **ISSUE TRACKER NUMBER:** none
- **SHORT LABEL:** linux-fresh-clone

## Symptoms

1. Under Bun 1.3.10, `bun run desktop:dev` opened a blank window. The watcher stalled while cargo was writing `src-tauri/target`.
2. Under Bun 1.3.10, the first install rewrote the committed `bun.lock`. The lockfile in the repository could not be read by that Bun version.
3. On a fresh clone, `bun run test:desktop` failed before any test ran, because `src-tauri/binaries/` did not exist.

## Causes

1. Vite's file watcher stalled under Bun 1.3.10 when the watched folder changed rapidly. The desktop build writes `src-tauri/target` constantly, and Vite watched it. Watching `src-tauri` serves no purpose, because nothing in it is served to the page.
2. The project did not pin Bun. Bun 1.3.10 cannot read the lockfile written by a newer release.
3. `src-tauri/binaries/` holds the compiled helper, is ignored by git, and is written by `scripts/build-helper.ts`. `test:desktop` ran `cargo test` without building the helper first, so the Tauri build script found no binary to bundle.

## Fixes

1. `bun@1.4.4` is pinned in `package.json` (`packageManager`) and in `mise.toml`. Under 1.4.4, Vite uses inotify, and no stall was seen. `vite.config.ts` also ignores `src-tauri`, using forward-slash globs (`**/src-tauri/**`) so the setting works on Windows paths too.
2. The same pin fixes the lockfile rewrite. Bun 1.4.4 reads the committed `bun.lock` without rewriting it.
3. `test:desktop` now runs `bun run desktop:helper` before `cargo test --locked`.

Related changes on this branch: Rust is pinned to 1.93.1 in `rust-toolchain.toml`; `bun run doctor` checks the machine before setup; `distrobox.ini` provides a Fedora 45 container for immutable Linux; the test memory budget respects cgroup limits; and CI runs on `ubuntu-24.04` and `macos-15`.

## Open

- Windows is not built or tested.
- AppImage is not produced, because linuxdeploy fails on newer distributions. Only `deb` and `rpm` are built.
- Debian, Ubuntu and Arch package lists in the README come from the Tauri prerequisites and have not been tried. Fedora 45 (Bazzite, in a distrobox) is the tested Linux.

See `docs/adr/0028-toolchains-are-pinned-and-linux-ships-packages.md` for the decisions.
