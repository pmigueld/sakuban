// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { workspaceFor } from '../context.ts';
import { makeWorkspace } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

/** A folder tree outside any repository. Paths are relative; a value is the file's content. */
function tree(files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), 'sakuban-tree-'));
  cleanups.push(() => rmSync(base, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
  return base;
}

describe('the workspace a folder belongs to', () => {
  it('is the folder itself for a project', () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    expect(workspaceFor(ws.root)).toBe(ws.root);
    expect(workspaceFor(join(ws.root, 'src'))).toBe(join(ws.root, 'src'));
  });

  it('is the project when the folder is its specification folder', () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    expect(workspaceFor(join(ws.root, 'spec'))).toBe(ws.root);
    expect(workspaceFor(`${join(ws.root, 'spec')}/`)).toBe(ws.root);
  });

  it('follows a project that names its specification folder, up to the repository and no further', () => {
    const ws = makeWorkspace({ files: { 'docs/design/01-intro.md': '# Intro\n', 'sakuban.config.json': JSON.stringify({ specDir: 'docs/design' }) } });
    cleanups.push(ws.cleanup);
    expect(workspaceFor(join(ws.root, 'docs', 'design'))).toBe(ws.root);

    // The same layout with the settings one folder above the repository: that is not this project.
    const outer = makeWorkspace({ files: { 'inner/docs/design/01-intro.md': '# Intro\n', 'sakuban.config.json': JSON.stringify({ specDir: 'inner/docs/design' }) } });
    cleanups.push(outer.cleanup);
    mkdirSync(join(outer.root, 'inner', '.git'));
    const chosen = join(outer.root, 'inner', 'docs', 'design');
    expect(workspaceFor(chosen)).toBe(chosen);
  });

  it('prefers the project that names the folder over a folder that merely sits above it', () => {
    const ws = makeWorkspace({ files: { 'docs/spec/01-intro.md': '# Intro\n', 'sakuban.config.json': JSON.stringify({ specDir: 'docs/spec' }) } });
    cleanups.push(ws.cleanup);
    expect(workspaceFor(join(ws.root, 'docs', 'spec'))).toBe(ws.root);
  });

  it('is a package of its own when the specification folder sits inside one', () => {
    const ws = makeWorkspace({ files: { 'packages/app/spec/01-intro.md': '# Intro\n', 'spec/01-root.md': '# Root\n' } });
    cleanups.push(ws.cleanup);
    expect(workspaceFor(join(ws.root, 'packages', 'app', 'spec'))).toBe(join(ws.root, 'packages', 'app'));
  });

  it('works without a repository, asking only the folder directly above', () => {
    const base = tree({
      'project/spec/01-intro.md': '# Intro\n',
      'far/sakuban.config.json': JSON.stringify({ specDir: 'a/b' }),
      'far/a/b/01-intro.md': '# Intro\n',
    });
    expect(workspaceFor(join(base, 'project', 'spec'))).toBe(join(base, 'project'));
    expect(workspaceFor(join(base, 'far', 'a', 'b'))).toBe(join(base, 'far', 'a', 'b'));
  });

  it('leaves a folder alone when it is not plainly a specification folder', () => {
    const base = tree({
      // Named like one, but with a specification folder of its own: a project called "spec".
      'one/spec/spec/01-intro.md': '# Intro\n',
      'one/spec/README.md': '# A project\n',
      // Named like one, but empty of markdown: a new project.
      'two/spec/main.ts': 'export {};\n',
      // Markdown, but nothing above calls it the specification.
      'three/notes/01-intro.md': '# Intro\n',
      // The folder above keeps its specification somewhere else.
      'four/sakuban.config.json': JSON.stringify({ specDir: 'design' }),
      'four/spec/01-intro.md': '# Intro\n',
      // Its own settings are broken: opening it has to say so.
      'five/spec/sakuban.config.json': '{ nope',
      'five/spec/01-intro.md': '# Intro\n',
    });
    for (const folder of ['one/spec', 'two/spec', 'three/notes', 'four/spec', 'five/spec']) {
      expect(workspaceFor(join(base, folder)), folder).toBe(join(base, folder));
    }
  });

  it('leaves the root of a repository alone, whatever it is called', () => {
    const base = tree({ 'spec/README.md': '# A project named spec\n' });
    mkdirSync(join(base, 'spec', '.git'));
    expect(workspaceFor(join(base, 'spec'))).toBe(join(base, 'spec'));
  });

  it('finds chapters kept one folder down', () => {
    const base = tree({ 'project/spec/part-one/01-intro.md': '# Intro\n' });
    expect(workspaceFor(join(base, 'project', 'spec'))).toBe(join(base, 'project'));
  });
});
