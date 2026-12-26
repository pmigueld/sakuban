# Browser checks

Run these commands from the repository root with Node 22 or newer, Playwright and its Chromium, Firefox and WebKit binaries installed. Set `PLAYWRIGHT_HOME` to the package directory containing `node_modules/playwright` if it lives outside the repository. Set `RUNE_CHECKOUT` to the Rune checkout when using a separate build script.

```sh
crates/sakuban-web/build.sh --dev --out target/web
node crates/sakuban-web/checks/editor.mjs target/web
crates/sakuban-web/build.sh --dev --features probe --out target/web-probe
node crates/sakuban-web/checks/browsers.mjs target/web-probe
```

The editor check imports a chapter, restores a section address, types and saves with the keyboard, then reads the saved paragraph in Rune's accessibility tree after a reload. Timings are milliseconds from navigation to Rune's first drawn frame and the browser's first paint where available.

The probe build exposes storage and host requests for testing. Keep it separate from the published editor. Chromium exercises folder access with a private directory handle in place of the system picker. All checks start their own loopback server on an available port and exit nonzero on failure.

## CI and release

On an Ubuntu runner with Node 22 or newer, run the following after `cargo xtask check` in CI or `cargo xtask web` in the release job, before archiving `dist/web`. The test uses the built editor directly.

```sh
export PLAYWRIGHT_HOME="$RUNNER_TEMP/sakuban-playwright"
npm install --prefix "$PLAYWRIGHT_HOME" --no-save playwright@1.66.1
"$PLAYWRIGHT_HOME/node_modules/.bin/playwright" install --with-deps chromium firefox webkit
node crates/sakuban-web/checks/editor.mjs dist/web
```

For the storage and host checks, keep the same environment and run the two probe commands above. The probe is a separate test program and should never be built into `dist/web`.
