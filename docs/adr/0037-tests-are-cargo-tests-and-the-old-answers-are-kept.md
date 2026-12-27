# Tests are plain cargo tests, and the old program's answers are kept as data

`cargo test` runs every test of a crate, and `cargo xtask check` runs them all with the format, the lints and the web build. The test runner of ADR 0026 is gone. It divided the machine's memory among many test processes, and there are few now: the `tests` folder of a crate becomes one program (`tests/all.rs`), which runs its tests on threads.

**The old program's answers.** While Sakuban was carried over from TypeScript, the old program was right by definition. Its answers over its own tests, over the specification and over generated input were written to JSON files, and the Rust tests compare with them (`crates/*/tests/golden`, and beside some tests of the interface). What wrote them is gone with the old program; the files stay. They hold what must not drift: how a chapter is parsed, section ids, hashes, context revisions, run records and what agents print. A run recorded by the old program depends on every one of those. Nothing writes the files again, so an answer that is changed on purpose is changed by hand.

**What is real and what stands in.** Tests of the engine use real git repositories in temporary folders and start a stand-in agent, a small program of the test crate, never a real one. Tests of the interface run the real window without a screen on a stand-in backend, and look at the state, the requests and the accessibility tree.

**No test compares pictures.** They differ with the machine that draws them, and they fail for changes nobody minds. Scenes are drawn to be looked at (ADR 0032).

**The web editor is tested in browsers as well.** `crates/sakuban-web/checks` drives Chromium, Firefox and WebKit with Playwright. Node is needed for this and for nothing else.

**What it costs.** How something looks is checked by nobody but a person. The tests of one crate share a process and so its environment; a test that needs another one starts a process of its own.
