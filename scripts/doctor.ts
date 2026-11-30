#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');

const EVERYWHERE = 'Everywhere';
const UNIX = 'Unix tools';
const DESKTOP = 'Desktop app and verify:tla';
const LINUX_DESKTOP = 'Linux desktop';
const MACOS = 'macOS';
const OPTIONAL = 'Optional';
const WINDOWS_NOTE = 'Windows is not supported yet. The desktop, Unix and optional checks are skipped.';

const LINUX_MODULES = ['webkit2gtk-4.1', 'javascriptcoregtk-4.1', 'libsoup-3.0', 'gtk+-3.0', 'librsvg-2.0', 'openssl'];
const INDICATOR_MODULES = ['ayatana-appindicator3-0.1', 'appindicator3-0.1'];

const RUSTUP_INSTALL = "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh";
const TLA_INSTALL = 'cargo install tla-mc --locked --version 0.3.0';
const DOCKER_ENGINE_DOCS = 'install Docker Engine from https://docs.docker.com/engine/install/';
const DOCKER_DESKTOP_DOCS = 'install Docker Desktop from https://docs.docker.com/desktop/setup/install/mac-install/';
const SBX_DOCS = 'install Docker Sandboxes from https://docs.docker.com/ai/sandboxes/';

export type Status = 'ok' | 'missing' | 'warning';
export type Family = 'fedora' | 'debian' | 'arch';
export type Check = { group: string; name: string; status: Status; required: boolean; detail: string; fix: string[] };
export type Report = { checks: Check[]; notes: string[] };
export type Facts = {
  platform: string;
  env: Record<string, string | undefined>;
  bun: string;
  packageJson: string | undefined;
  cargoToml: string | undefined;
  rustToolchain: string | undefined;
  rustupHome: string;
  osRelease: string | undefined;
  exists: (path: string) => boolean;
  which: (name: string) => boolean;
  run: (name: string, args: string[]) => string | undefined;
};

const HEADERS: Record<Family, string> = {
  fedora: 'sudo dnf install webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel librsvg2-devel libxdo-devel gcc gcc-c++',
  debian: 'sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev',
  arch: 'sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg xdotool',
};

const INSTALL: Record<Family, string> = { fedora: 'sudo dnf install', debian: 'sudo apt install', arch: 'sudo pacman -S --needed' };

export function parseVersion(text: string): number[] | undefined {
  const match = /\d+(?:\.\d+)+/.exec(text);
  return match ? match[0].split('.').map(Number) : undefined;
}

export function compareVersions(a: number[], b: number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export function pinnedBun(packageJson: string | undefined): string | undefined {
  try {
    const manager = (JSON.parse(packageJson ?? '{}') as { packageManager?: unknown }).packageManager;
    return typeof manager === 'string' ? /^bun@(\d+(?:\.\d+)+)/.exec(manager)?.[1] : undefined;
  } catch {
    return undefined;
  }
}

export function rustMinimum(cargoToml: string | undefined): string | undefined {
  return /^\s*rust-version\s*=\s*"([^"]+)"/m.exec(cargoToml ?? '')?.[1];
}

export function rustChannel(toolchainToml: string | undefined): string | undefined {
  return /^\s*channel\s*=\s*"([^"]+)"/m.exec(toolchainToml ?? '')?.[1];
}

export type RustFacts = { rustup: boolean; rustc: string | undefined; minimum: string | undefined; channel: string | undefined; listed: string[] };

export function rustcCheckFor(facts: RustFacts): Check {
  const base = { group: DESKTOP, name: 'rustc', required: true, status: 'missing' as Status };
  const target = facts.channel ?? 'stable';
  const install = [`rustup toolchain install ${target} --profile minimal`];
  if (facts.rustc === undefined) {
    if (!facts.rustup) return { ...base, detail: 'rustc not found', fix: [RUSTUP_INSTALL] };
    const listed = facts.listed.some((name) => name === target || name.startsWith(`${target}-`));
    return { ...base, detail: listed ? `rustc did not run through rustup for pinned toolchain ${target}` : `pinned toolchain ${target} is not installed`, fix: install };
  }
  const installed = parseVersion(facts.rustc);
  if (facts.minimum !== undefined && (installed === undefined || compareVersions(installed, parseVersion(facts.minimum) ?? []) < 0)) {
    return { ...base, detail: `${facts.rustc} is older than rust-version ${facts.minimum}`, fix: facts.rustup ? install : [RUSTUP_INSTALL] };
  }
  return { ...base, status: 'ok', detail: facts.minimum === undefined ? facts.rustc : `${facts.rustc} (rust-version ${facts.minimum})`, fix: [] };
}

export function familyOf(osRelease: string | undefined): Family | undefined {
  const fields = new Map<string, string>();
  for (const line of (osRelease ?? '').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) fields.set(match[1], match[2].replace(/^["']|["']$/g, ''));
  }
  for (const id of [fields.get('ID') ?? '', ...(fields.get('ID_LIKE') ?? '').split(/\s+/)]) {
    if (id === 'fedora') return 'fedora';
    if (id === 'debian' || id === 'ubuntu') return 'debian';
    if (id === 'arch') return 'arch';
  }
  return undefined;
}

export function inContainer(facts: Facts): boolean {
  return facts.exists('/run/.containerenv') || (facts.env.CONTAINER_ID ?? '') !== '';
}

export function immutableHost(facts: Facts): boolean {
  return !inContainer(facts) && facts.exists('/run/ostree-booted');
}

export function exitCode(checks: Check[]): number {
  return checks.some((check) => check.required && check.status === 'missing') ? 1 : 0;
}

function packageFix(facts: Facts, family: Family | undefined, names: Record<Family, string>, mac: string): string[] {
  if (facts.platform === 'darwin') return [mac];
  if (family === undefined) return ['install it with your system package manager'];
  return [`${INSTALL[family]} ${names[family]}`];
}

function bunCheck(facts: Facts): Check {
  const base = { group: EVERYWHERE, name: 'bun', required: true };
  const wanted = pinnedBun(facts.packageJson);
  if (wanted === undefined) return { ...base, status: 'missing', detail: 'package.json has no packageManager bun@<version> pin', fix: ['set "packageManager" to "bun@<version>" in package.json'] };
  const installed = parseVersion(facts.bun) ?? [];
  if (compareVersions(installed, parseVersion(wanted) ?? []) === 0) return { ...base, status: 'ok', detail: `${facts.bun} matches packageManager bun@${wanted}`, fix: [] };
  return { ...base, status: 'missing', detail: `${facts.bun} is installed, packageManager wants bun@${wanted}`, fix: [`curl -fsSL https://bun.sh/install | bash -s "bun-v${wanted}"`] };
}

function gitCheck(facts: Facts, family: Family | undefined): Check {
  const base = { group: EVERYWHERE, name: 'git', required: true };
  const version = facts.run('git', ['--version']);
  if (version !== undefined) return { ...base, status: 'ok', detail: version, fix: [] };
  return { ...base, status: 'missing', detail: 'git not found', fix: packageFix(facts, family, { fedora: 'git', debian: 'git', arch: 'git' }, 'xcode-select --install') };
}

function toolchainChecks(facts: Facts): Check[] {
  const base = { group: DESKTOP, required: true };
  const rustup = facts.which('rustup');
  const initialized = rustup && facts.exists(join(facts.rustupHome, 'settings.toml'));
  const listing = initialized ? facts.run('rustup', ['toolchain', 'list']) : undefined;
  const rustcCheck = rustcCheckFor({
    rustup,
    rustc: rustup && !initialized ? undefined : facts.run('rustc', ['--version']),
    minimum: rustMinimum(facts.cargoToml),
    channel: rustChannel(facts.rustToolchain),
    listed: (listing ?? '').split('\n').map((line) => line.trim().split(/\s+/)[0] ?? ''),
  });
  const cargo = facts.which('cargo')
    ? { ...base, name: 'cargo', status: 'ok' as const, detail: 'cargo found', fix: [] }
    : { ...base, name: 'cargo', status: 'missing' as const, detail: 'cargo not found', fix: [RUSTUP_INSTALL] };
  const tla = facts.which('tla-mc')
    ? { ...base, name: 'tla-mc', status: 'ok' as const, detail: 'tla-mc found', fix: [] }
    : { ...base, name: 'tla-mc', status: 'missing' as const, detail: 'tla-mc not found on PATH', fix: [TLA_INSTALL] };
  return [cargo, rustcCheck, tla];
}

function unixChecks(facts: Facts, family: Family | undefined): Check[] {
  const base = { group: UNIX, required: true };
  const tools = ['ps', ...(facts.platform === 'linux' ? ['setsid'] : [])];
  return tools.map((name) =>
    facts.which(name)
      ? { ...base, name, status: 'ok' as const, detail: `${name} found`, fix: [] }
      : { ...base, name, status: 'missing' as const, detail: `${name} not found`, fix: packageFix(facts, family, { fedora: 'procps-ng util-linux', debian: 'procps util-linux', arch: 'procps-ng util-linux' }, 'xcode-select --install') }
  );
}

function desktopFix(facts: Facts, family: Family | undefined): string[] {
  if (immutableHost(facts)) return ['distrobox assemble create --file distrobox.ini', 'distrobox enter sakuban-dev'];
  if (family === undefined) return ['install the WebKitGTK 4.1, libsoup 3, GTK 3, librsvg 2, OpenSSL and Ayatana AppIndicator development packages'];
  return [HEADERS[family]];
}

function linuxChecks(facts: Facts, family: Family | undefined): Check[] {
  const base = { group: LINUX_DESKTOP, required: true };
  const missing = LINUX_MODULES.filter((module) => facts.run('pkg-config', ['--exists', module]) === undefined);
  const libraries: Check = missing.length === 0
    ? { ...base, name: 'libraries', status: 'ok', detail: 'all pkg-config modules found', fix: [] }
    : { ...base, name: 'libraries', status: 'missing', detail: `missing ${missing.join(', ')}`, fix: desktopFix(facts, family) };
  const indicator = INDICATOR_MODULES.some((module) => facts.run('pkg-config', ['--exists', module]) !== undefined)
    ? { ...base, name: 'app indicator', status: 'ok' as const, detail: 'ayatana-appindicator3-0.1 or appindicator3-0.1 found', fix: [] }
    : { ...base, name: 'app indicator', status: 'missing' as const, detail: 'neither ayatana-appindicator3-0.1 nor appindicator3-0.1 found', fix: desktopFix(facts, family) };
  return [libraries, indicator];
}

function macChecks(facts: Facts): Check[] {
  const path = facts.run('xcode-select', ['-p']);
  return [
    path !== undefined
      ? { group: MACOS, name: 'xcode-select', status: 'ok', required: true, detail: path, fix: [] }
      : { group: MACOS, name: 'xcode-select', status: 'missing', required: true, detail: 'command line developer tools not found', fix: ['xcode-select --install'] },
  ];
}

function optionalChecks(facts: Facts): Check[] {
  const base = { group: OPTIONAL, required: false };
  const docker: Check = facts.which('docker')
    ? { ...base, name: 'docker', status: 'ok', detail: 'docker found', fix: [] }
    : { ...base, name: 'docker', status: 'warning', detail: 'docker not found, container runs are unavailable', fix: [facts.platform === 'darwin' ? DOCKER_DESKTOP_DOCS : DOCKER_ENGINE_DOCS] };
  const daemon: Check = !facts.which('docker')
    ? { ...base, name: 'docker info', status: 'warning', detail: 'skipped, docker not found', fix: [] }
    : facts.run('docker', ['info']) !== undefined
      ? { ...base, name: 'docker info', status: 'ok', detail: 'docker daemon reachable', fix: [] }
      : { ...base, name: 'docker info', status: 'warning', detail: 'docker daemon not reachable', fix: [facts.platform === 'linux' ? 'sudo systemctl start docker' : 'start Docker Desktop'] };
  const sbx: Check = facts.which('sbx')
    ? { ...base, name: 'sbx', status: 'ok', detail: 'sbx found', fix: [] }
    : { ...base, name: 'sbx', status: 'warning', detail: 'sbx not found, Docker Sandbox runs are unavailable', fix: [SBX_DOCS] };
  return [docker, daemon, sbx];
}

export function diagnose(facts: Facts): Report {
  const family = familyOf(facts.osRelease);
  const checks = [bunCheck(facts), gitCheck(facts, family)];
  if (facts.platform === 'win32') return { checks, notes: [WINDOWS_NOTE] };
  checks.push(...unixChecks(facts, family), ...toolchainChecks(facts));
  if (facts.platform === 'linux') checks.push(...linuxChecks(facts, family));
  if (facts.platform === 'darwin') checks.push(...macChecks(facts));
  checks.push(...optionalChecks(facts));
  return { checks, notes: [] };
}

export function render(report: Report): string {
  const width = Math.max(...report.checks.map((check) => check.name.length));
  const lines: string[] = [];
  let group = '';
  for (const check of report.checks) {
    if (check.group !== group) {
      group = check.group;
      lines.push(group);
    }
    lines.push(`  ${check.status.padEnd(8)} ${check.name.padEnd(width)}  ${check.detail}`);
    check.fix.forEach((line, index) => lines.push(`      ${index === 0 ? 'fix:' : 'then:'} ${line}`));
  }
  return [...lines, ...report.notes].map((line) => `${line}\n`).join('');
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

export function hostFacts(dir: string): Facts {
  return {
    platform: process.platform,
    env: process.env,
    bun: Bun.version,
    packageJson: readText(join(dir, 'package.json')),
    cargoToml: readText(join(dir, 'src-tauri', 'Cargo.toml')),
    rustToolchain: readText(join(dir, 'rust-toolchain.toml')),
    rustupHome: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'),
    osRelease: readText('/etc/os-release'),
    exists: existsSync,
    which: (name) => Bun.which(name) !== null,
    run: (name, args) => {
      try {
        return execFileSync(name, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, RUSTUP_AUTO_INSTALL: '0' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
      } catch {
        return undefined;
      }
    },
  };
}

if (import.meta.main) {
  const report = diagnose(hostFacts(root));
  process.stdout.write(render(report));
  process.exitCode = exitCode(report.checks);
}
