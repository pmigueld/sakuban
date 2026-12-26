# Rune is pinned to a commit

The root `Cargo.toml` takes every Rune crate from its repository at one commit, named by its full hash. Rune has no release yet. Its README asks for this: pin a commit of the `dev` branch, which is never rewritten.

**One commit for everything.** All Rune crates name the same one. The script that builds the web editor comes from the same checkout (`crates/sakuban-web/build.sh`), so the page and the program inside it always fit.

**What the pin brings with it.**

- The Rust version is the one Rune needs, 1.99.1, pinned in `rust-toolchain.toml`.
- `rune` is taken without its default features, and the desktop turns them on. One of them, `jspi`, stops a page from starting in browsers that lack that part of WebAssembly, Safari and Firefox among them.
- Nothing is built at optimisation level 1. Rune's own `Cargo.toml` warns that Rust 1.99.1 on arm64 miscompiles a comparison there. Development builds use level 0 and releases level 3.

**What it costs.** Nothing announces a new commit or says what broke. Taking one means changing the hash in every line that names it, reading what changed, running all checks and looking at the scenes, and then trying whether each workaround is still needed. ADR 0030 records one.
