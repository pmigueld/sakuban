# Toolchains are pinned, Linux ships packages, and a preflight checks the machine

Sakuban now builds on Linux as well as macOS. Linux needed a way to get the same tools on every machine, a way to work on immutable distributions, and a package that installs with the system's own tools. Windows waits until there is a machine to test on. This records the decisions and what was measured to reach them.

**Exact tool versions.** Bun is pinned to 1.4.4 in `package.json` (`packageManager`), and Rust to 1.93.1 in `rust-toolchain.toml`. `mise.toml` pins Bun and `tla-mc` 0.3.0, for anyone who uses mise. It does not pin Rust: rustup owns the Rust pin, reading `rust-toolchain.toml` itself. A Rust version in `mise.toml` would make mise export `RUSTUP_TOOLCHAIN`, which overrides the file and could drift from it. The crate declares `rust-version = "1.90"`, the oldest Rust it is meant to build with, which is separate from the version the project builds with. The pins exist because lockfile compatibility and Rust minimum versions drifted between machines. Bun 1.3.10 could not read the committed `bun.lock` and rewrote it, so a fresh install changed a tracked file.

**A preflight, not a devcontainer or Nix, as the main setup.** `bun run doctor` reads the machine and reports what is missing: Bun, git, Rust, and the system libraries the window needs. It changes nothing. Its Rust check is read-only on every rustup version: it reads `$RUSTUP_HOME/toolchains`, and runs `rustc` only when the pinned toolchain is installed or `rustc` is not a rustup proxy, so it never installs the pin. A devcontainer or a Nix flake could describe the same environment, but the desktop window has to reach the host's display, and forwarding that from a container is fragile. Either would also be a second environment to keep current beside the one a developer already has. A preflight has no image or flake to maintain.

**distrobox for immutable Linux.** On Bazzite and Silverblue, the packages the window needs cannot be installed on the host without changing the operating system image. `distrobox.ini` defines `sakuban-dev`, a Fedora 45 toolbox with those packages. The toolbox shares the user's home folder, so Bun and Rust are the ones installed on the host, in `~/.bun` and `~/.cargo`. They are not installed a second time in the image.

**deb and rpm, not AppImage.** The Linux bundles are `deb` and `rpm`, set in `src-tauri/tauri.linux.conf.json`. AppImage is left out because its bundler, linuxdeploy, fails on newer distributions. The packages are installed by the system's own package manager, which is the path most Linux users already trust.

**Native CI on Ubuntu and macOS.** Continuous integration runs on `ubuntu-24.04` and `macos-15`, each natively, with no emulation and no container. Windows is deferred. The helper's loopback fallback for Windows has not been exercised in the app, and no Windows build has been run.

**The memory budget stops at the cgroup limit.** The test runner gives each live run an equal part of 40% of the machine's memory (ADR 0026). Inside a container or a cgroup with a lower limit, that share overstates what is available, so several runs would each plan for memory they do not have. The budget is now max(300 MB, floor(min(total, limit) × 0.4 / runs)), where `total` is the machine's memory, `runs` is the number of live runs, and `limit` is the lowest finite memory limit in the process's own cgroup and its ancestors. The 300 MB minimum per run is `DEFAULT_FILE_MB` in `scripts/test-run.ts`, the peak assumed for a file with no record yet. `SAKUBAN_TEST_MEMORY_MB`, when set to a positive whole number, overrides the whole budget. The cgroup is now resolved through `/proc/self/cgroup` and `/proc/self/mountinfo`, so a container that exposes a sub-hierarchy is handled. With no limit set, `limit` is `total`.

**Measurements.** On Bazzite 45 (Fedora 45, KDE on Wayland, x86_64), with Bun 1.4.4:

- all 2,940 tests in 185 files pass, in 20.3 s wall time and 238.6 s of CPU;
- `bun run verify:tla` passes;
- `bun run desktop:dev` opens and serves in the Fedora 45 distrobox;
- before this change, `bun run test:desktop` failed on a fresh clone, because `src-tauri/binaries/` did not exist. It now builds the helper first.

The figures above were measured on 2,940 tests in 185 files. At the time of writing, the branch has 2,980+ tests in 187+ files.

Under Bun 1.3.10, Vite's watcher stalled while cargo wrote `src-tauri/target`, and the window stayed blank. Under 1.4.4, Vite uses inotify and no stall was seen. Watching `src-tauri` is still pointless, so Vite ignores it. The stall and its fix are recorded in `.claude/post-mortems/2026-11-30-linux-fresh-clone/POST-MORTEM.md`.
