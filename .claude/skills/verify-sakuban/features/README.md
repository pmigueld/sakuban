# Sakuban verification map

This folder is the maintained source for verifying what a Sakuban user can do in the web interface. Read this index before driving the app, then use the matching feature file as the recipe. The design each feature is held to is `spec/04-interface.md` (and `spec/03-execution.md` for runs).

## Baseline preconditions

- `scripts/up.sh` has printed `VERIFY_RUN=<run>`, and `VERIFY_RUN=<run> scripts/doctor.sh` reports no `FAIL`.
- The workspace is the fixture: `01-garden.md` (Garden › Beds › Watering, Garden › Harvest) and `02-tools.md` (Tools › Lending), committed once on `main`.
- The author's config offers the `Fake agent` with models `fake-small` (writes `FAKE_AGENT.md`, exits 0) and `fake-fail` (exits 1). It also gives this workspace a setup command (`fixtures/setup.sh`) and a check command (`fixtures/check.sh`, which passes when `FAKE_AGENT.md` exists).
- `node scripts/browser.mjs open /` has loaded the page. It opens in **Columns** with nothing selected.
- `b` below is shorthand for `VERIFY_RUN=<run> node scripts/browser.mjs`. Load `$WORKSPACE`, `$SAKUBAN_HOME` and `$URL` with `. "${TMPDIR%/}/sakuban-verify/runs/$VERIFY_RUN/state.env"`.

## Driving conventions

- Prefer roles and accessible names (`--role button --name "Run on 1 model"`) over CSS.
- Keys only reach the document when focus is outside a textbox, menu or dialog. `b press --key Escape` first if unsure.
- Wait for the observable result (`b wait --text …`) rather than sleeping.
- Mutations change the disposable workspace only. Start each feature from a fresh `up.sh` when a previous one left changes it would trip over. In one instance this order works without restarting: quick switcher, views, edit a section, chapters, run a section, run endings. The Ledger's empty state needs no runs yet.

## Proof and skip reporting

- UI proof is an ARIA snapshot or screenshot saved with `--out <feature>/<step>.<ext>`.
- Mutation proof includes a second view on disk: the chapter file, `git status`, or the run's branch.
- Record the feature ID and the entry point used with every artifact.
- Report an entry point you could not reach with the command tried and the unmet precondition. Never report it as verified through a different entry point.

## Features

- [Edit a section](./edit-section.md) covers opening the editor by key, double click and pencil in Columns and in Document, saving, discarding, and undo and redo, with the chapter file as proof.
- [Run a section](./run-section.md) covers starting a run with the fake agent from each entry point, its setup and check results, its detail tabs, applying its changes to the checkout, and its ledger row.
- [Run endings](./run-endings.md) covers a run that fails: the ending shown in the row, the detail and the ledger, the reason, and no check after a failed agent.
- [Find with the quick switcher](./quick-switcher.md) covers finding by title, file key and body text, the ranking, Escape, and opening it from the header button and with Cmd+K, including from inside an editor.
- [Views](./views.md) covers switching between Columns, Document and Ledger, keeping the selection, the Ledger's empty state, and which view is remembered.
- [Chapters](./chapters.md) covers creating a chapter, renaming its file and deleting it from the contents column, with the files on disk as proof. It also records a product bug: the chapter menu can't be clicked with a mouse.
