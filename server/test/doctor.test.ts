import { describe, expect, it } from 'bun:test';
import { compareVersions, diagnose, exitCode, familyOf, immutableHost, inContainer, parseVersion, pinnedBun, render, rustMinimum, type Check, type Facts } from '../../scripts/doctor.ts';

const FEDORA = 'NAME="Fedora Linux"\nID=fedora\nVERSION_ID=45\n';
const BAZZITE = 'NAME="Bazzite"\nID=bazzite\nID_LIKE="fedora"\nVERSION_ID=45\n';
const UBUNTU = 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n';
const ARCH = 'NAME="Arch Linux"\nID=arch\n';
const NIXOS = 'NAME=NixOS\nID=nixos\n';

const PACKAGE_JSON = JSON.stringify({ packageManager: 'bun@1.4.4' });
const CARGO_TOML = '[package]\nname = "sakuban"\nrust-version = "1.90"\n';

const NO_HEADERS = ['webkit2gtk-4.1', 'javascriptcoregtk-4.1', 'libsoup-3.0', 'gtk+-3.0', 'librsvg-2.0'].map((module) => `pkg-config --exists ${module}`);

type Machine = {
  platform?: string;
  bun?: string;
  packageJson?: string;
  cargoToml?: string;
  osRelease?: string;
  files?: string[];
  env?: Record<string, string>;
  missing?: string[];
  rustc?: string;
};

function machine(options: Machine = {}): Facts {
  const missing = new Set(options.missing ?? []);
  const files = new Set(options.files ?? []);
  return {
    platform: options.platform ?? 'linux',
    env: options.env ?? {},
    bun: options.bun ?? '1.4.4',
    packageJson: 'packageJson' in options ? options.packageJson : PACKAGE_JSON,
    cargoToml: 'cargoToml' in options ? options.cargoToml : CARGO_TOML,
    osRelease: 'osRelease' in options ? options.osRelease : FEDORA,
    exists: (path) => files.has(path),
    which: (name) => !missing.has(name),
    run: (name, args) => {
      if (missing.has(name)) return undefined;
      const key = [name, ...args].join(' ');
      if (missing.has(key)) return undefined;
      if (name === 'git') return 'git version 2.45.2';
      if (name === 'rustc') return `rustc ${options.rustc ?? '1.90.0'} (abc 2025-09-14)`;
      if (name === 'xcode-select') return '/Library/Developer/CommandLineTools';
      return '';
    },
  };
}

function byName(checks: Check[], name: string): Check {
  const found = checks.find((check) => check.name === name);
  if (found === undefined) throw new Error(`no check named ${name}`);
  return found;
}

function failing(checks: Check[]): string[] {
  return checks.filter((check) => check.required && check.status === 'missing').map((check) => check.name);
}

describe('versions', () => {
  it('reads the first dotted version out of a tool line', () => {
    expect(parseVersion('1.4.4')).toEqual([1, 4, 4]);
    expect(parseVersion('rustc 1.90.0 (1159e78c4 2025-09-14)')).toEqual([1, 90, 0]);
    expect(parseVersion('git version 2.45.2')).toEqual([2, 45, 2]);
    expect(parseVersion('no digits here')).toBeUndefined();
  });

  it('compares numbers, not text, and treats a missing part as zero', () => {
    expect(compareVersions([1, 10, 0], [1, 9, 9])).toBe(1);
    expect(compareVersions([1, 89, 0], [1, 90])).toBe(-1);
    expect(compareVersions([1, 4], [1, 4, 0])).toBe(0);
    expect(compareVersions([1, 4, 4], [1, 4, 4])).toBe(0);
    expect(compareVersions([], [1, 4, 4])).toBe(-1);
  });

  it('reads the bun pin from packageManager and nothing else', () => {
    expect(pinnedBun(PACKAGE_JSON)).toBe('1.4.4');
    expect(pinnedBun(JSON.stringify({ packageManager: 'bun@1.4.4+sha512.abc' }))).toBe('1.4.4');
    expect(pinnedBun(JSON.stringify({ packageManager: 'pnpm@9.0.0' }))).toBeUndefined();
    expect(pinnedBun(JSON.stringify({}))).toBeUndefined();
    expect(pinnedBun('{ not json')).toBeUndefined();
    expect(pinnedBun(undefined)).toBeUndefined();
  });

  it('reads rust-version from Cargo.toml', () => {
    expect(rustMinimum(CARGO_TOML)).toBe('1.90');
    expect(rustMinimum('[package]\nname = "x"\n')).toBeUndefined();
    expect(rustMinimum(undefined)).toBeUndefined();
  });
});

describe('the distro that the install command follows', () => {
  it('reads fedora from its own id and from the id Bazzite lists as like fedora', () => {
    expect(familyOf(FEDORA)).toBe('fedora');
    expect(familyOf(BAZZITE)).toBe('fedora');
  });

  it('reads ubuntu and debian as debian', () => {
    expect(familyOf(UBUNTU)).toBe('debian');
    expect(familyOf('ID=debian\n')).toBe('debian');
  });

  it('reads arch', () => {
    expect(familyOf(ARCH)).toBe('arch');
  });

  it('reads nothing it does not know, or no file at all', () => {
    expect(familyOf(NIXOS)).toBeUndefined();
    expect(familyOf(undefined)).toBeUndefined();
    expect(familyOf('')).toBeUndefined();
  });

  it('reads quoted values', () => {
    expect(familyOf('ID="fedora"\n')).toBe('fedora');
  });
});

describe('whether the desktop packages come from the distrobox', () => {
  it('sees a container by its marker file or its CONTAINER_ID variable', () => {
    expect(inContainer(machine({ files: ['/run/.containerenv'] }))).toBe(true);
    expect(inContainer(machine({ env: { CONTAINER_ID: 'sakuban-dev' } }))).toBe(true);
    expect(inContainer(machine({ env: { CONTAINER_ID: '' } }))).toBe(false);
    expect(inContainer(machine())).toBe(false);
  });

  it('suggests the distrobox only on an immutable host that is not a container', () => {
    expect(immutableHost(machine({ files: ['/run/ostree-booted'] }))).toBe(true);
    expect(immutableHost(machine({ files: ['/run/ostree-booted', '/run/.containerenv'] }))).toBe(false);
    expect(immutableHost(machine({ files: ['/run/ostree-booted'], env: { CONTAINER_ID: 'sakuban-dev' } }))).toBe(false);
    expect(immutableHost(machine())).toBe(false);
  });

  it('gives the distrobox commands on Bazzite and the distro install command inside the container', () => {
    const host = diagnose(machine({ files: ['/run/ostree-booted'], osRelease: BAZZITE, missing: NO_HEADERS }));
    const headers = byName(host.checks, 'libraries');
    expect(headers.status).toBe('missing');
    expect(headers.fix).toEqual(['distrobox assemble create --file distrobox.ini', 'distrobox enter sakuban-dev']);
    expect(headers.detail).toBe('missing webkit2gtk-4.1, javascriptcoregtk-4.1, libsoup-3.0, gtk+-3.0, librsvg-2.0');

    const inside = diagnose(machine({ files: ['/run/ostree-booted', '/run/.containerenv'], osRelease: BAZZITE, missing: ['pkg-config --exists webkit2gtk-4.1'] }));
    const insideHeaders = byName(inside.checks, 'libraries');
    expect(insideHeaders.fix).toEqual(['sudo dnf install webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel librsvg2-devel libxdo-devel gcc gcc-c++']);
    expect(JSON.stringify(inside.checks)).not.toContain('distrobox');
  });
});

describe('the install command for each distro', () => {
  const headersFor = (osRelease: string | undefined) => byName(diagnose(machine({ osRelease, missing: ['pkg-config --exists libsoup-3.0'] })).checks, 'libraries').fix;

  it('gives dnf on fedora', () => {
    expect(headersFor(FEDORA)).toEqual(['sudo dnf install webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel librsvg2-devel libxdo-devel gcc gcc-c++']);
  });

  it('gives apt on ubuntu', () => {
    expect(headersFor(UBUNTU)).toEqual(['sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev']);
  });

  it('gives pacman on arch', () => {
    expect(headersFor(ARCH)).toEqual(['sudo pacman -S --needed webkit2gtk-4.1 base-devel openssl libayatana-appindicator librsvg xdotool']);
  });

  it('names the packages when it does not know the distro', () => {
    const fix = headersFor(NIXOS);
    expect(fix).toHaveLength(1);
    expect(fix[0]).toMatch(/WebKitGTK 4\.1/);
  });
});

describe('the checks and the exit code', () => {
  it('passes everything on a machine with every requirement, with no failing check', () => {
    const report = diagnose(machine({ files: ['/run/.containerenv'], osRelease: BAZZITE, missing: ['docker', 'sbx'] }));
    expect(failing(report.checks)).toEqual([]);
    expect(exitCode(report.checks)).toBe(0);
  });

  it('fails when the bun on the machine is not the one packageManager pins', () => {
    const report = diagnose(machine({ bun: '1.3.0' }));
    const bun = byName(report.checks, 'bun');
    expect(bun.status).toBe('missing');
    expect(bun.fix).toEqual(['curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4"']);
    expect(exitCode(report.checks)).toBe(1);
  });

  it('fails when package.json pins no bun', () => {
    const report = diagnose(machine({ packageJson: '{}' }));
    expect(byName(report.checks, 'bun').status).toBe('missing');
    expect(exitCode(report.checks)).toBe(1);
  });

  it('fails when git is absent', () => {
    const report = diagnose(machine({ missing: ['git'] }));
    expect(byName(report.checks, 'git').status).toBe('missing');
    expect(exitCode(report.checks)).toBe(1);
  });

  it('fails when rustc is older than rust-version and tells the user to update', () => {
    const report = diagnose(machine({ rustc: '1.89.0' }));
    const rustc = byName(report.checks, 'rustc');
    expect(rustc.status).toBe('missing');
    expect(rustc.fix).toEqual(['rustup update stable']);
    expect(exitCode(report.checks)).toBe(1);
  });

  it('accepts rustc at exactly rust-version', () => {
    expect(byName(diagnose(machine({ rustc: '1.90.0' })).checks, 'rustc').status).toBe('ok');
  });

  it('fails when tla-mc is not on PATH and gives the cargo install', () => {
    const report = diagnose(machine({ missing: ['tla-mc'] }));
    const tla = byName(report.checks, 'tla-mc');
    expect(tla.status).toBe('missing');
    expect(tla.fix).toEqual(['cargo install tla-mc --locked']);
    expect(exitCode(report.checks)).toBe(1);
  });

  it('fails when cargo or rustc is absent', () => {
    expect(exitCode(diagnose(machine({ missing: ['cargo'] })).checks)).toBe(1);
    expect(exitCode(diagnose(machine({ missing: ['rustc'] })).checks)).toBe(1);
  });

  it('fails when ps or setsid is absent on linux, and only ps on macOS', () => {
    expect(byName(diagnose(machine({ missing: ['setsid'] })).checks, 'setsid').status).toBe('missing');
    expect(byName(diagnose(machine({ platform: 'darwin', missing: ['setsid'] })).checks, 'ps').status).toBe('ok');
    expect(exitCode(diagnose(machine({ missing: ['ps'] })).checks)).toBe(1);
  });

  it('warns about docker and sbx without failing the run', () => {
    const report = diagnose(machine({ missing: ['docker', 'sbx'] }));
    expect(byName(report.checks, 'docker').status).toBe('warning');
    expect(byName(report.checks, 'sbx').status).toBe('warning');
    expect(exitCode(report.checks)).toBe(0);
  });

  it('warns when docker is installed but its daemon is not reachable', () => {
    const report = diagnose(machine({ missing: ['docker info'] }));
    expect(byName(report.checks, 'docker info').status).toBe('warning');
    expect(exitCode(report.checks)).toBe(0);
  });

  it('fails a linux desktop without the indicator library, even when every other library is there', () => {
    const report = diagnose(machine({ missing: ['pkg-config --exists ayatana-appindicator3-0.1', 'pkg-config --exists appindicator3-0.1'] }));
    expect(byName(report.checks, 'app indicator').status).toBe('missing');
    expect(byName(report.checks, 'libraries').status).toBe('ok');
    expect(exitCode(report.checks)).toBe(1);
  });

  it('accepts appindicator3-0.1 alone', () => {
    const report = diagnose(machine({ missing: ['pkg-config --exists ayatana-appindicator3-0.1'] }));
    expect(byName(report.checks, 'app indicator').status).toBe('ok');
  });

  it('checks the xcode command line tools on macOS and not the linux libraries', () => {
    const mac = diagnose(machine({ platform: 'darwin', missing: ['xcode-select -p'] }));
    expect(byName(mac.checks, 'xcode-select').status).toBe('missing');
    expect(byName(mac.checks, 'xcode-select').fix).toEqual(['xcode-select --install']);
    expect(mac.checks.some((check) => check.group === 'Linux desktop')).toBe(false);
    expect(exitCode(mac.checks)).toBe(1);
    expect(exitCode(diagnose(machine({ platform: 'darwin' })).checks)).toBe(0);
  });

  it('on windows checks only bun and git, exits 0 even with the desktop tools gone, and says why', () => {
    const report = diagnose(machine({ platform: 'win32', missing: ['cargo', 'rustc', 'tla-mc', 'ps', 'git'] }));
    expect(report.checks.map((check) => check.name)).toEqual(['bun', 'git']);
    expect(report.notes).toEqual(['Windows is not supported yet. The desktop, Unix and optional checks are skipped.']);
    expect(exitCode(report.checks)).toBe(1);
    expect(exitCode(diagnose(machine({ platform: 'win32', missing: ['cargo', 'rustc', 'tla-mc', 'ps'] })).checks)).toBe(0);
  });

  it('reports the linux libraries as ok when every module is found', () => {
    const report = diagnose(machine());
    expect(byName(report.checks, 'libraries').status).toBe('ok');
    expect(byName(report.checks, 'app indicator').status).toBe('ok');
  });
});

describe('the lines doctor prints', () => {
  it('prints one line per check, marks it, and puts the fix under a missing check', () => {
    const text = render(diagnose(machine({ missing: ['tla-mc'] })));
    expect(text).toContain('missing  tla-mc');
    expect(text).toContain('      fix: cargo install tla-mc --locked\n');
    expect(text).toContain('ok       bun');
    expect(text.split('\n').filter((line) => /^  \S/.test(line)).length).toBe(diagnose(machine({ missing: ['tla-mc'] })).checks.length);
  });

  it('ends with the windows note on its own line', () => {
    const text = render(diagnose(machine({ platform: 'win32' })));
    expect(text.endsWith('Windows is not supported yet. The desktop, Unix and optional checks are skipped.\n')).toBe(true);
  });
});
