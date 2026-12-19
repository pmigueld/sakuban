#!/usr/bin/env bun
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const BUN_TARGETS: Record<string, string> = {
  'aarch64-apple-darwin': 'bun-darwin-arm64',
  'x86_64-apple-darwin': 'bun-darwin-x64',
  'aarch64-unknown-linux-gnu': 'bun-linux-arm64',
  'x86_64-unknown-linux-gnu': 'bun-linux-x64',
  'aarch64-pc-windows-msvc': 'bun-windows-arm64',
  'x86_64-pc-windows-msvc': 'bun-windows-x64',
};

function hostTriple(): string {
  const arch = ({ arm64: 'aarch64', x64: 'x86_64' } as Record<string, string>)[process.arch];
  const system = ({ darwin: 'apple-darwin', linux: 'unknown-linux-gnu', win32: 'pc-windows-msvc' } as Record<string, string>)[process.platform];
  return `${arch}-${system}`;
}

function option(name: string): string | undefined {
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

const NO_AUTOLOAD = [
  '--no-compile-autoload-bunfig',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-tsconfig',
  '--no-compile-autoload-package-json',
];

const piExtension = await Bun.file(join(root, 'server', 'agents', 'pi-container-tools.ts')).text();

const build = Bun.spawnSync(
  [
    process.execPath, 'build', '--compile', '--trim', '--minify', ...NO_AUTOLOAD, `--target=${bunTarget}`,
    '--define', `SAKUBAN_PI_EXTENSION=${JSON.stringify(piExtension)}`,
    join(root, 'server', 'desktop.ts'), '--outfile', outFile,
  ],
  { cwd: root, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' }
);
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1);
console.log(`helper  ${outFile}  ${(Bun.file(outFile).size / 1048576).toFixed(1)} MB`);
