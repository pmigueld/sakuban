// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_PUBLISHED_THEMES, THEME_TEMPLATES, serializeThemeFile } from '../../src/core/theme.ts';
import { createApp } from '../app.ts';
import { runThemeCommand } from '../theme-cli.ts';
import {
  MAX_THEME_FILE_BYTES,
  ThemeError,
  clearThemeSelection,
  publishTheme,
  readPublishedThemes,
  readSmallFile,
  readThemeSelection,
  readThemesSnapshot,
  selectTheme,
  selectionPath,
  themePath,
  themesDir,
} from '../themes.ts';
import { makeWorkspace } from './helpers.ts';

const posix = process.platform !== 'win32';
const DARK = serializeThemeFile(THEME_TEMPLATES.dark);
const LIGHT = serializeThemeFile(THEME_TEMPLATES.light);

let base: string;
let home: string;
let cleanups: Array<() => void | Promise<void>> = [];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'sakuban-themes-'));
  home = join(base, 'home');
  mkdirSync(themesDir(home), { recursive: true });
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
  rmSync(base, { recursive: true, force: true });
});

const put = (name: string, text: string) => writeFileSync(join(themesDir(home), name), text);

/** Runs `sakuban theme ...` against the test folder and collects what it prints. */
function theme(args: string[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runThemeCommand(args, { env: { SAKUBAN_HOME: home, ...env }, cwd: base, out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('reading the themes folder', () => {
  it('serves the files that are themes, under the id their filename gives them', () => {
    put('nightfall.json', DARK);
    put('daybreak.json', LIGHT);
    const folder = readPublishedThemes(home);
    expect(folder.themes.map((item) => item.id)).toEqual(['daybreak', 'nightfall']);
    expect(folder.themes[1]).toEqual({ id: 'nightfall', ...THEME_TEMPLATES.dark });
    expect(folder.refused).toEqual([]);
  });

  it('is an empty list when the folder is missing', () => {
    rmSync(themesDir(home), { recursive: true });
    expect(readPublishedThemes(home)).toEqual({ themes: [], refused: [] });
    expect(readThemesSnapshot(home)).toEqual({ themes: [], selection: null });
  });

  it('refuses what is not a theme and keeps serving the rest', () => {
    put('good.json', DARK);
    put('broken.json', '{ "name": ');
    put('empty.json', '');
    put('css.json', JSON.stringify({ ...JSON.parse(DARK), css: 'body{display:none}' }));
    put('colour.json', DARK.replace('"#e8e6e1"', '"red; background:url(https://example.com)"'));
    put('binary.json', Buffer.from([0x7b, 0xff, 0xfe, 0x7d]).toString('latin1'));
    writeFileSync(join(themesDir(home), 'bytes.json'), Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
    put('notes.txt', 'not looked at');
    const folder = readPublishedThemes(home);
    expect(folder.themes.map((item) => item.id)).toEqual(['good']);
    expect(folder.refused.map((item) => item.file).sort()).toEqual(['binary.json', 'broken.json', 'bytes.json', 'colour.json', 'css.json', 'empty.json']);
  });

  it('refuses a filename that cannot be an id, and one that names a built-in theme', () => {
    for (const name of ['Nightfall.json', 'night fall.json', 'paper.json', 'system.json', 'dark.json', '.json', '-x.json', `${'a'.repeat(49)}.json`]) put(name, DARK);
    const folder = readPublishedThemes(home);
    expect(folder.themes).toEqual([]);
    expect(folder.refused).toHaveLength(8);
  });

  it('does not read a file over the size limit', () => {
    const padded = JSON.parse(DARK);
    padded.name = 'x'.repeat(10);
    put('big.json', `${JSON.stringify(padded)}${' '.repeat(MAX_THEME_FILE_BYTES)}`);
    expect(readPublishedThemes(home).themes).toEqual([]);
    expect(readSmallFile(join(themesDir(home), 'big.json'), MAX_THEME_FILE_BYTES)).toBeNull();
  });

  it('never follows a link, wherever it points', () => {
    const outside = join(base, 'outside.json');
    writeFileSync(outside, DARK);
    symlinkSync(outside, join(themesDir(home), 'linked.json'));
    symlinkSync(join(base, 'nowhere'), join(themesDir(home), 'dangling.json'));
    const folder = readPublishedThemes(home);
    expect(folder.themes).toEqual([]);
    expect(folder.refused.map((item) => item.file)).toEqual(['dangling.json', 'linked.json']);
  });

  it('does not open a folder, and does not wait on a pipe', () => {
    mkdirSync(join(themesDir(home), 'folder.json'));
    if (posix) execFileSync('mkfifo', [join(themesDir(home), 'pipe.json')]);
    put('good.json', DARK);
    const started = Date.now();
    const folder = readPublishedThemes(home);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(folder.themes.map((item) => item.id)).toEqual(['good']);
  });

  it.skipIf(!posix || process.getuid?.() === 0)('skips a file it is not allowed to read', () => {
    put('locked.json', DARK);
    chmodSync(join(themesDir(home), 'locked.json'), 0o000);
    expect(readPublishedThemes(home).themes).toEqual([]);
  });

  it('looks at a bounded number of files however many there are', () => {
    for (let index = 0; index < MAX_PUBLISHED_THEMES + 8; index++) put(`t${String(index).padStart(3, '0')}.json`, DARK);
    const folder = readPublishedThemes(home);
    expect(folder.themes).toHaveLength(MAX_PUBLISHED_THEMES);
    expect(folder.refused.at(-1)?.errors[0]).toContain(`first ${MAX_PUBLISHED_THEMES}`);
  });

  it('stops listing a folder that has been filled with files', () => {
    for (let index = 0; index < 1100; index++) put(`junk-${index}.txt`, '');
    const folder = readPublishedThemes(home);
    expect(folder.refused.at(-1)?.errors[0]).toContain('more than 1024 entries');
    expect(() => publishTheme(home, 'one-more', THEME_TEMPLATES.dark)).toThrow(/too many files/);
  });

  it('does not read through a themes folder that is a link', () => {
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'nightfall.json'), DARK);
    rmSync(themesDir(home), { recursive: true });
    symlinkSync(elsewhere, themesDir(home));
    const folder = readPublishedThemes(home);
    expect(folder.themes).toEqual([]);
    expect(folder.refused).toEqual([{ file: 'themes', errors: [expect.stringContaining('a link is not followed')] }]);
    expect(readThemesSnapshot(home).themes).toEqual([]);

    // Nor one that is not a folder at all.
    rmSync(themesDir(home));
    writeFileSync(themesDir(home), 'not a folder');
    expect(readPublishedThemes(home).themes).toEqual([]);
    expect(readPublishedThemes(home).refused).toHaveLength(1);
  });

  it('shows a filename as plain text, whatever is in it', () => {
    const escape = String.fromCodePoint(0x1b);
    put(`${escape}[2J${escape}[Hlooks-fine.json`, DARK);
    put(`bell${String.fromCodePoint(0x7)}.json`, '{');
    const folder = readPublishedThemes(home);
    expect(folder.refused.map((item) => item.file).sort()).toEqual(['?[2J?[Hlooks-fine.json', 'bell?.json']);
    expect(JSON.stringify(folder)).not.toContain(escape);
  });

  it('reads the outside choice, and nothing that is not one', () => {
    expect(readThemeSelection(home)).toBeNull();
    writeFileSync(selectionPath(home), JSON.stringify({ theme: 'nightfall', generation: 'g-1' }));
    expect(readThemeSelection(home)).toEqual({ theme: 'nightfall', generation: 'g-1' });
    for (const bad of ['not json', '[]', JSON.stringify({ theme: '../../etc/passwd', generation: 'g' }), JSON.stringify({ theme: 'nightfall', generation: '<script>' }), ' '.repeat(5000)]) {
      writeFileSync(selectionPath(home), bad);
      expect(readThemeSelection(home)).toBeNull();
    }
    rmSync(selectionPath(home));
    symlinkSync(join(base, 'elsewhere.json'), selectionPath(home));
    writeFileSync(join(base, 'elsewhere.json'), JSON.stringify({ theme: 'nightfall', generation: 'g-1' }));
    expect(readThemeSelection(home)).toBeNull();
  });
});

describe('publishing and choosing', () => {
  it('writes the checked theme in its own format and leaves nothing else behind', () => {
    const path = publishTheme(home, 'nightfall', THEME_TEMPLATES.dark);
    expect(path).toBe(themePath(home, 'nightfall'));
    expect(readFileSync(path, 'utf8')).toBe(DARK);
    expect(readdirSync(themesDir(home))).toEqual(['nightfall.json']);
    // Publishing again replaces it.
    publishTheme(home, 'nightfall', THEME_TEMPLATES.light);
    expect(readPublishedThemes(home).themes[0].appearance).toBe('light');
    expect(readdirSync(themesDir(home))).toEqual(['nightfall.json']);
  });

  it('creates the folder when there is none', () => {
    rmSync(home, { recursive: true });
    publishTheme(home, 'nightfall', THEME_TEMPLATES.dark);
    expect(readPublishedThemes(home).themes).toHaveLength(1);
  });

  it.each(['paper', 'system', 'Nightfall', '../escape', 'a/b', '', 'x'.repeat(49)])('refuses to publish under the id %j', (id) => {
    expect(() => publishTheme(home, id, THEME_TEMPLATES.dark)).toThrow(ThemeError);
    expect(readdirSync(themesDir(home))).toEqual([]);
    expect(existsSync(join(base, 'escape.json'))).toBe(false);
  });

  it('replaces a link left at the destination instead of writing through it', () => {
    const outside = join(base, 'outside.json');
    writeFileSync(outside, 'untouched');
    symlinkSync(outside, themePath(home, 'nightfall'));
    publishTheme(home, 'nightfall', THEME_TEMPLATES.dark);
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
    expect(readPublishedThemes(home).themes.map((item) => item.id)).toEqual(['nightfall']);
  });

  it('does not publish through a themes folder that is a link', () => {
    // Found in review: with `themes` linked to another folder, publishing overwrote a file there.
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'victim.json'), 'not a theme, and not ours');
    rmSync(themesDir(home), { recursive: true });
    symlinkSync(elsewhere, themesDir(home));

    expect(() => publishTheme(home, 'victim', THEME_TEMPLATES.dark)).toThrow(/a link is not followed/);
    expect(() => publishTheme(home, 'fresh', THEME_TEMPLATES.dark)).toThrow(ThemeError);
    expect(readFileSync(join(elsewhere, 'victim.json'), 'utf8')).toBe('not a theme, and not ours');
    expect(readdirSync(elsewhere)).toEqual(['victim.json']);

    writeFileSync(join(base, 'palette.json'), DARK);
    const result = theme(['set', 'palette.json', '--id', 'victim']);
    expect(result.code).toBe(1);
    expect(readFileSync(join(elsewhere, 'victim.json'), 'utf8')).toBe('not a theme, and not ours');
    expect(readThemeSelection(home)).toBeNull();

    // A link that points nowhere is refused as well, not created through.
    rmSync(themesDir(home));
    symlinkSync(join(base, 'nowhere'), themesDir(home));
    expect(() => publishTheme(home, 'fresh', THEME_TEMPLATES.dark)).toThrow(ThemeError);
    expect(existsSync(join(base, 'nowhere'))).toBe(false);
  });

  describe('while something else rearranges the folder', () => {
    let outside: string;
    const held = () => join(home, 'held');
    /** What an adversary with the author's folder can do between two of the command's steps. */
    const swap = () => {
      fs.renameSync(themesDir(home), held());
      fs.symlinkSync(outside, themesDir(home));
    };
    const restore = () => {
      fs.unlinkSync(themesDir(home));
      fs.renameSync(held(), themesDir(home));
    };
    const original = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, chdir: process.chdir };

    beforeEach(() => {
      outside = join(base, 'outside');
      mkdirSync(outside);
      writeFileSync(join(outside, 'victim.json'), 'not a theme, and not ours');
    });

    afterEach(() => {
      fs.writeFileSync = original.writeFileSync;
      fs.renameSync = original.renameSync;
      process.chdir = original.chdir;
      syncBuiltinESMExports();
    });

    it('writes into the real folder even when its name leads elsewhere at the instant of every write', () => {
      // Found in review: with the folder swapped for a link exactly while the file was written and while it
      // was renamed into place, and put back after each, the file landed outside and nothing noticed.
      let swaps = 0;
      const during = <T>(work: () => T): T => {
        swap();
        swaps++;
        try {
          return work();
        } finally {
          restore();
        }
      };
      fs.writeFileSync = ((path: fs.PathOrFileDescriptor, ...rest: [any, any?]) =>
        String(path).endsWith('.tmp') ? during(() => original.writeFileSync(path, ...rest)) : original.writeFileSync(path, ...rest)) as typeof fs.writeFileSync;
      fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) =>
        String(from).endsWith('.tmp') ? during(() => original.renameSync(from, to)) : original.renameSync(from, to)) as typeof fs.renameSync;
      syncBuiltinESMExports();

      const before = process.cwd();
      publishTheme(home, 'victim', THEME_TEMPLATES.dark);
      expect(swaps).toBe(2);
      expect(readFileSync(join(outside, 'victim.json'), 'utf8')).toBe('not a theme, and not ours');
      expect(readdirSync(outside)).toEqual(['victim.json']);
      expect(readFileSync(themePath(home, 'victim'), 'utf8')).toBe(DARK);
      expect(readdirSync(themesDir(home))).toEqual(['victim.json']);
      expect(process.cwd()).toBe(before);
    });

    it('refuses when the folder is a link at the instant it is stepped into', () => {
      process.chdir = ((directory: string) => {
        if (directory !== 'themes') return original.chdir(directory);
        swap();
        try {
          return original.chdir(directory);
        } finally {
          restore();
        }
      }) as typeof process.chdir;

      const before = process.cwd();
      expect(() => publishTheme(home, 'victim', THEME_TEMPLATES.dark)).toThrow(/was replaced while it was being opened/);
      expect(readFileSync(join(outside, 'victim.json'), 'utf8')).toBe('not a theme, and not ours');
      expect(readdirSync(outside)).toEqual(['victim.json']);
      expect(readdirSync(themesDir(home))).toEqual([]);
      expect(process.cwd()).toBe(before);
    });

    it('chooses in the real Sakuban folder even when its name leads elsewhere at the instant of the write', () => {
      const realHome = realpathSync(home);
      const aside = join(base, 'home-aside');
      fs.writeFileSync = ((path: fs.PathOrFileDescriptor, ...rest: [any, any?]) => {
        if (!String(path).endsWith('.tmp')) return original.writeFileSync(path, ...rest);
        original.renameSync(home, aside);
        fs.symlinkSync(outside, home);
        try {
          return original.writeFileSync(path, ...rest);
        } finally {
          fs.unlinkSync(home);
          original.renameSync(aside, home);
        }
      }) as typeof fs.writeFileSync;
      syncBuiltinESMExports();

      selectTheme(home, 'ocean');
      expect(readdirSync(outside)).toEqual(['victim.json']);
      expect(realpathSync(home)).toBe(realHome);
      expect(readThemeSelection(home)?.theme).toBe('ocean');
    });

    it('leaves the working directory where it was, whatever happens', () => {
      const before = process.cwd();
      publishTheme(home, 'nightfall', THEME_TEMPLATES.dark);
      selectTheme(home, 'nightfall');
      clearThemeSelection(home);
      expect(() => publishTheme(home, 'paper', THEME_TEMPLATES.dark)).toThrow(ThemeError);
      rmSync(themesDir(home), { recursive: true });
      writeFileSync(themesDir(home), 'not a folder');
      expect(() => publishTheme(home, 'nightfall', THEME_TEMPLATES.dark)).toThrow(ThemeError);
      expect(process.cwd()).toBe(before);
    });
  });

  it('will not add a theme to a full folder, but will replace one in it', () => {
    for (let index = 0; index < MAX_PUBLISHED_THEMES; index++) put(`t${index}.json`, DARK);
    expect(() => publishTheme(home, 'one-more', THEME_TEMPLATES.dark)).toThrow(/Remove one first/);
    expect(() => publishTheme(home, 't3', THEME_TEMPLATES.light)).not.toThrow();
  });

  it('chooses a built-in theme, the system, or a theme that is published and usable', () => {
    expect(selectTheme(home, 'ocean').theme).toBe('ocean');
    expect(selectTheme(home, 'system').theme).toBe('system');
    expect(() => selectTheme(home, 'nightfall')).toThrow(/There is no theme "nightfall"/);
    put('broken.json', '{');
    expect(() => selectTheme(home, 'broken')).toThrow(ThemeError);
    publishTheme(home, 'nightfall', THEME_TEMPLATES.dark);
    expect(selectTheme(home, 'nightfall').theme).toBe('nightfall');
    expect(readThemeSelection(home)?.theme).toBe('nightfall');
  });

  it('marks every choice anew, so the same theme chosen twice is taken up twice', () => {
    const first = selectTheme(home, 'ocean');
    const second = selectTheme(home, 'ocean');
    expect(second.generation).not.toBe(first.generation);
    expect(readThemeSelection(home)).toEqual(second);
  });

  it('forgets the choice', () => {
    expect(clearThemeSelection(home)).toBe(false);
    selectTheme(home, 'ocean');
    expect(clearThemeSelection(home)).toBe(true);
    expect(readThemeSelection(home)).toBeNull();
  });
});

describe('the themes route', () => {
  async function serve(): Promise<string> {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    mkdirSync(themesDir(ws.home), { recursive: true });
    home = ws.home;
    const { app, close } = await createApp(ws.ctx);
    const server: Server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => {
      close();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('tells the page the usable themes and the choice, and nothing about the files it refused', async () => {
    const url = await serve();
    put('nightfall.json', DARK);
    put('secrets.json', JSON.stringify({ aws_secret_access_key: 'hunter2', token: 'abc' }));
    selectTheme(home, 'nightfall');
    const response = await fetch(`${url}/api/themes`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const data = JSON.parse(text);
    expect(Object.keys(data)).toEqual(['themes', 'selection']);
    expect(data.themes).toEqual([{ id: 'nightfall', ...THEME_TEMPLATES.dark }]);
    expect(data.selection.theme).toBe('nightfall');
    expect(text).not.toContain('aws_secret');
    expect(text).not.toContain('hunter2');
  });

  it('reads the folder afresh on every request', async () => {
    const url = await serve();
    const listed = async () => ((await (await fetch(`${url}/api/themes`)).json()) as { themes: unknown[] }).themes;
    expect(await listed()).toEqual([]);
    put('nightfall.json', DARK);
    expect(await listed()).toHaveLength(1);
  });

  it('cannot be used to publish, choose or remove a theme', async () => {
    const url = await serve();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await fetch(`${url}/api/themes`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'x', theme: JSON.parse(DARK), selection: 'x' }) });
      expect(response.status, method).toBe(404);
    }
    expect((await fetch(`${url}/api/themes/nightfall`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: DARK })).status).toBe(404);
    expect(readdirSync(themesDir(home))).toEqual([]);
    expect(existsSync(selectionPath(home))).toBe(false);
  });
});

describe('sakuban theme', () => {
  it('the guide carries two complete themes that the command itself accepts', () => {
    const guide = theme(['guide']);
    expect(guide.code).toBe(0);
    for (const role of ['desk', 'chrome-ink-3', 'accent-ink']) expect(guide.out).toContain(role);
    const examples = [...guide.out.matchAll(/^\{\n[\s\S]*?^\}/gm)].map((match) => match[0]);
    expect(examples).toHaveLength(2);
    examples.forEach((example, index) => {
      writeFileSync(join(base, `example-${index}.json`), example);
      expect(theme(['check', `example-${index}.json`]).code).toBe(0);
    });
  });

  it('checks a file without publishing it', () => {
    writeFileSync(join(base, 'nightfall.json'), DARK);
    const ok = theme(['check', 'nightfall.json']);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('is accepted as "Dark" (dark)');
    expect(ok.out).toContain('Contrast on the surfaces the theme names');
    expect(ok.out).toMatch(/ink\s+\[4\.5\]\s+14\.66/);
    expect(ok.out).toMatch(/all \d+ pairings meet their minimum\. Closest: \S/);
    expect(readdirSync(themesDir(home))).toEqual([]);

    writeFileSync(join(base, 'bad.json'), DARK.replace('"#e8e6e1"', '"#131518"'));
    const refused = theme(['check', 'bad.json']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('ink on page has a contrast of 1.00:1');
    expect(refused.err).toMatch(/ink\s+\[4\.5\]\s+1\.00!/);
    expect(refused.err).toContain('pairings are below their minimum');

    expect(theme(['check', 'missing.json']).code).toBe(1);
    expect(theme(['check']).code).toBe(1);
  });

  it('does not quote a file that is not a theme back to whoever asked', () => {
    writeFileSync(join(base, 'key.json'), 'hunter2-private-key-material');
    writeFileSync(join(base, 'creds.json'), JSON.stringify({ 'ghp_0123456789abcdefghijklmnopqrstuvwxyz': 'hunter2', password: 'hunter2' }));
    for (const name of ['key.json', 'creds.json']) {
      for (const command of ['check', 'set']) {
        const result = theme([command, name]);
        expect(result.code).toBe(1);
        expect(result.out + result.err).not.toContain('hunter2');
        expect(result.out + result.err).not.toContain('ghp_');
      }
    }
  });

  it('publishes a file under its filename and chooses it', () => {
    writeFileSync(join(base, 'Nightfall.json'), DARK);
    const result = theme(['set', 'Nightfall.json']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Published "Dark" as nightfall');
    expect(result.out).toContain('meet their minimum contrast');
    expect(result.out).toContain('To undo: sakuban theme set system');
    expect(readPublishedThemes(home).themes.map((item) => item.id)).toEqual(['nightfall']);
    expect(readThemeSelection(home)?.theme).toBe('nightfall');
  });

  it('publishes under --id when the filename will not do', () => {
    writeFileSync(join(base, 'my theme (2).json'), DARK);
    expect(theme(['set', 'my theme (2).json']).code).toBe(1);
    expect(readdirSync(themesDir(home))).toEqual([]);
    expect(theme(['set', 'my theme (2).json', '--id', 'mine']).code).toBe(0);
    expect(readThemeSelection(home)?.theme).toBe('mine');
    expect(theme(['set', 'my theme (2).json', '--id', 'paper']).code).toBe(1);
    expect(theme(['set', 'my theme (2).json', '--id', '../../x']).code).toBe(1);
  });

  it('a file that is refused is neither published nor chosen', () => {
    writeFileSync(join(base, 'bad.json'), JSON.stringify({ ...JSON.parse(DARK), css: '* { display: none }' }));
    const result = theme(['set', 'bad.json']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('cannot add CSS');
    expect(readdirSync(themesDir(home))).toEqual([]);
    expect(readThemeSelection(home)).toBeNull();
  });

  it('chooses a theme by name, and says what there is when the name is unknown', () => {
    expect(theme(['set', 'ocean']).code).toBe(0);
    expect(readThemeSelection(home)?.theme).toBe('ocean');
    const unknown = theme(['set', 'neon']);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('Available: system, paper, ocean');
    expect(readThemeSelection(home)?.theme).toBe('ocean');
    expect(theme(['set']).code).toBe(1);
    expect(theme(['set', 'ocean', '--id', 'x']).code).toBe(1);
  });

  it('shows the choice, the themes and the files it will not use', () => {
    put('nightfall.json', DARK);
    put('broken.json', '{');
    selectTheme(home, 'nightfall');
    const shown = theme(['show']);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('Chosen here: nightfall');
    expect(shown.out).toMatch(/nightfall\s+dark\s+Dark/);
    expect(shown.out).toContain('broken.json');
    expect(shown.out).toContain('Not valid JSON.');
  });

  it('clears the choice', () => {
    selectTheme(home, 'ocean');
    expect(theme(['clear']).out).toContain('Cleared');
    expect(readThemeSelection(home)).toBeNull();
    expect(theme(['clear']).out).toContain('No theme was chosen here');
  });

  it('refuses what it does not understand before it changes anything', () => {
    // Found in review: `set dark --dry-run` chose dark, and `set file --id` with no value published under the filename.
    writeFileSync(join(base, 'palette.json'), DARK);
    selectTheme(home, 'ocean');
    const before = readThemeSelection(home);
    for (const args of [
      ['set', 'dark', '--dry-run'],
      ['set', '--dry-run', 'dark'],
      ['set', 'palette.json', '--id'],
      ['set', 'palette.json', '--id', '--force'],
      ['set', 'palette.json', '--id', 'one', '--id', 'two'],
      ['set', 'palette.json', 'paper'],
      ['set', 'dark', 'paper'],
      ['set', 'palette.json', '-n'],
      ['clear', 'everything'],
      ['clear', '--all'],
      ['check', 'palette.json', 'other.json'],
      ['check', 'palette.json', '--id', 'x'],
      ['show', '--json'],
      ['guide', 'me'],
    ]) {
      const result = theme(args);
      expect(result.code, args.join(' ')).toBe(1);
      expect(result.out, args.join(' ')).toBe('');
    }
    expect(readdirSync(themesDir(home))).toEqual([]);
    expect(readThemeSelection(home)).toEqual(before);
  });

  it('prints nothing that could steer a terminal', () => {
    const escape = String.fromCodePoint(0x1b);
    put(`${escape}[2J${escape}[Hlooks-fine.json`, DARK);
    const shown = theme(['show']);
    expect(shown.out).toContain('?[2J?[Hlooks-fine.json');
    for (const result of [shown, theme(['set', `${escape}]0;title${String.fromCodePoint(0x7)}`]), theme(['check', `${escape}[31mred.json`]), theme([`${escape}[5mblink`])]) {
      expect(result.out + result.err).not.toContain(escape);
      expect(result.out + result.err).not.toContain(String.fromCodePoint(0x7));
    }
  });

  it('changes nothing from inside a Sakuban run', () => {
    writeFileSync(join(base, 'nightfall.json'), DARK);
    selectTheme(home, 'ocean');
    const before = readThemeSelection(home);
    for (const args of [['set', 'nightfall.json'], ['set', 'paper'], ['clear']]) {
      const result = theme(args, { SAKUBAN_RUN_ID: 'run_1' });
      expect(result.code).toBe(1);
      expect(result.err).toContain('This is a Sakuban run');
    }
    expect(readdirSync(themesDir(home))).toEqual([]);
    expect(readThemeSelection(home)).toEqual(before);
    // Reading is still allowed.
    expect(theme(['show'], { SAKUBAN_RUN_ID: 'run_1' }).code).toBe(0);
    expect(theme(['guide'], { SAKUBAN_RUN_ID: 'run_1' }).code).toBe(0);
  });

  it('explains itself, and refuses a command it does not have', () => {
    expect(theme([]).out).toContain('sakuban theme guide');
    expect(theme(['help']).code).toBe(0);
    const unknown = theme(['delete-everything']);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('There is no "sakuban theme delete-everything"');
  });

  it('runs from the launcher', () => {
    const launcher = join(import.meta.dirname, '../../bin/sakuban.mjs');
    writeFileSync(join(base, 'nightfall.json'), DARK);
    const out = execFileSync(process.execPath, [launcher, 'theme', 'set', 'nightfall.json'], { cwd: base, env: { ...process.env, SAKUBAN_HOME: home, SAKUBAN_RUN_ID: '' }, encoding: 'utf8' });
    expect(out).toContain('Chose nightfall.');
    expect(readThemeSelection(home)?.theme).toBe('nightfall');
  }, 30_000);
});
