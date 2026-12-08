import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compareVersions, parseVersion } from '../../scripts/doctor.ts';

const ROOT = resolve(import.meta.dir, '..', '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

function found(text: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(text);
  if (match?.[1] === undefined) throw new Error(`no ${label} found`);
  return match[1];
}

function version(text: string): number[] {
  const parsed = parseVersion(text);
  if (parsed === undefined) throw new Error(`${text} is not a version`);
  return parsed;
}

const VERSION = String.raw`(\d+(?:\.\d+)+)`;

describe('bun pins', () => {
  it('agree between package.json, mise.toml and the CI workflow', () => {
    const packageManager = (JSON.parse(read('package.json')) as { packageManager?: string }).packageManager ?? '';
    const bun = found(packageManager, new RegExp(String.raw`^bun@${VERSION}`), 'bun packageManager pin');
    expect(found(read('mise.toml'), /^bun\s*=\s*"([^"]+)"/m, 'mise bun pin')).toBe(bun);
    expect(read('.github/workflows/ci.yml')).toContain('bun-version-file: package.json');
  });
});

describe('rust pins', () => {
  it('pins a channel at least as new as the crate rust-version', () => {
    const channel = found(read('rust-toolchain.toml'), /^\s*channel\s*=\s*"([^"]+)"/m, 'rust-toolchain channel');
    const minimum = found(read('src-tauri/Cargo.toml'), /^\s*rust-version\s*=\s*"([^"]+)"/m, 'Cargo rust-version');
    expect(compareVersions(version(channel), version(minimum))).toBeGreaterThanOrEqual(0);
  });
});

describe('tla-mc pins', () => {
  it('agree between mise.toml, the CI install and the cache key, doctor.ts and tla.ts', () => {
    const mise = found(read('mise.toml'), /^"cargo:tla-mc"\s*=\s*"([^"]+)"/m, 'mise tla-mc pin');
    const ci = read('.github/workflows/ci.yml');
    expect(found(ci, new RegExp(String.raw`cargo install tla-mc --locked --version ${VERSION}`), 'CI tla-mc install')).toBe(mise);
    expect(ci).toContain(`tla-mc-${mise}-`);
    expect(found(read('scripts/doctor.ts'), new RegExp(String.raw`cargo install tla-mc --locked --version ${VERSION}`), 'doctor tla-mc install')).toBe(mise);
    expect(found(read('scripts/tla.ts'), new RegExp(String.raw`cargo install tla-mc --locked --version ${VERSION}`), 'tla.ts tla-mc install')).toBe(mise);
  });
});
