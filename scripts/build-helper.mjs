#!/usr/bin/env node
/**
 * Compiles the desktop app's helper (server/desktop.ts) into one executable and puts it where the
 * desktop shell's bundler looks for it: src-tauri/binaries/sakuban-helper-<target triple>.
 *
 *   node scripts/build-helper.mjs [--target <rust target triple>] [--outfile <path>]
 *
 * The target defaults to the one Tauri is building for, then to this machine's. Bun does the
 * compiling, because it can produce an executable for another system from this one.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Rust target triple → the name Bun gives the same system. */
const BUN_TARGETS = {
  'aarch64-apple-darwin': 'bun-darwin-arm64',
  'x86_64-apple-darwin': 'bun-darwin-x64',
  'aarch64-unknown-linux-gnu': 'bun-linux-arm64',
  'x86_64-unknown-linux-gnu': 'bun-linux-x64',
  'aarch64-pc-windows-msvc': 'bun-windows-arm64',
  'x86_64-pc-windows-msvc': 'bun-windows-x64',
};

/** This machine's triple, worked out without needing a Rust toolchain. */
function hostTriple() {
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
  const system = { darwin: 'apple-darwin', linux: 'unknown-linux-gnu', win32: 'pc-windows-msvc' }[process.platform];
  return `${arch}-${system}`;
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

const triple = option('--target') ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? hostTriple();
const bunTarget = BUN_TARGETS[triple];
if (!bunTarget) {
  console.error(`No helper can be built for ${triple}. Known targets: ${Object.keys(BUN_TARGETS).join(', ')}`);
  process.exit(1);
}

const outFile = resolve(
  option('--outfile') ?? join(root, 'src-tauri', 'binaries', `sakuban-helper-${triple}${triple.includes('windows') ? '.exe' : ''}`)
);
mkdirSync(dirname(outFile), { recursive: true });

// A compiled Bun program by default reads `bunfig.toml` and `.env` from the folder it is started
// in, and a `bunfig.toml` can name scripts to run first. The helper's wrapper mode starts in a run's
// worktree, which is a checkout of the project: without these flags, opening or running a project
// would run whatever that project's `bunfig.toml` names, and its `.env` could point Sakuban at
// another settings folder. All four kinds of automatic loading are turned off, including the two
// that are off by default, so a change of default cannot turn them on.
const NO_AUTOLOAD = [
  '--no-compile-autoload-bunfig',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-tsconfig',
  '--no-compile-autoload-package-json',
];

// Pi loads the extension that sends its tools into a run's container from a file, and the helper
// has no files beside it: the source goes into the helper as a constant, which it writes out to
// the author's Sakuban folder when a run needs it. See server/runs/places.ts.
const piExtension = readFileSync(join(root, 'server', 'agents', 'pi-container-tools.ts'), 'utf8');

execFileSync(
  'bun',
  [
    'build', '--compile', '--minify', ...NO_AUTOLOAD, `--target=${bunTarget}`,
    '--define', `SAKUBAN_PI_EXTENSION=${JSON.stringify(piExtension)}`,
    join(root, 'server', 'desktop.ts'), '--outfile', outFile,
  ],
  { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] }
);
console.log(`helper  ${outFile}  ${(statSync(outFile).size / 1048576).toFixed(1)} MB`);
