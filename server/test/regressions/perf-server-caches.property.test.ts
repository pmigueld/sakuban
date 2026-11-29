// @vitest-environment node
import { readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '../../../src/core/hash.ts';
import { chapterKeyOf, parseChapter } from '../../../src/core/parse.ts';
import type { SpecFileData } from '../../../src/core/types.ts';
import { buildWorkspace, getSection } from '../../../src/core/workspace.ts';
import { readGitState, worktreeStatus } from '../../git.ts';
import { listSpecFiles, readSpecFile, workspaceOf, writeSpecFile } from '../../workspace.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const NAMES = ['01-chapter.md', '02-chapter.md', '03-chapter.md', '04-chapter.md'];

function setup(files: Record<string, string>): TestWorkspace {
  const ws = makeWorkspace({ files });
  cleanups.push(ws.cleanup);
  return ws;
}

function initialFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 0; index < NAMES.length; index++) {
    files[`spec/${NAMES[index]}`] = `# Chapter ${index + 1}\n\n## One <!-- section:id="c${index}-one" -->\n\nBody.\n`;
  }
  return files;
}

interface Edit {
  kind: 'change' | 'add' | 'remove' | 'rename';
  pick: number;
  text: string;
}

const edit = fc.record({
  kind: fc.constantFrom<Edit['kind']>('change', 'add', 'remove', 'rename'),
  pick: fc.nat({ max: 1000 }),
  text: fc.string({ minLength: 1, maxLength: 30 }).filter((text) => !text.includes('\0')),
});

function listed(ws: TestWorkspace): SpecFileData[] {
  return readdirSync(join(ws.root, 'spec'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const content = readFileSync(join(ws.root, 'spec', name), 'utf8');
      return { path: name, content, hash: hashText(content), mtimeMs: 0 };
    });
}

function listingDigest(files: SpecFileData[]): string {
  return JSON.stringify(
    [...files].sort((a, b) => a.path.localeCompare(b.path)).map((file) => [file.path, file.hash, file.content])
  );
}

function digest(workspace: ReturnType<typeof buildWorkspace>): string {
  return JSON.stringify(
    workspace.chapters.map((chapter) => [
      chapter.key,
      chapter.hash,
      chapter.title,
      chapter.sections.map((section) => [section.id, section.ref, section.title, section.body]),
    ])
  );
}

function apply(ws: TestWorkspace, step: Edit, counter: number): void {
  const spec = join(ws.root, 'spec');
  const names = listed(ws).map((file) => file.path);
  const target = names.length > 0 ? names[step.pick % names.length] : null;
  const fresh = `${90 + counter}-${step.kind}.md`;
  if (!target || step.kind === 'add') {
    ws.write(`spec/${fresh}`, `# Added ${counter}\n\n## Body <!-- section:id="add-${counter}" -->\n\n${step.text}\n`);
  } else if (step.kind === 'change') {
    ws.write(`spec/${target}`, `${readFileSync(join(spec, target), 'utf8')}\n${step.text}\n`);
  } else if (step.kind === 'remove') {
    rmSync(join(spec, target));
  } else {
    renameSync(join(spec, target), join(spec, fresh));
  }
}

describe('a workspace kept between requests', () => {
  it('matches a fresh build after any sequence of chapter changes', () => {
    const ws = setup(initialFiles());
    let counter = 0;
    fc.assert(
      fc.property(fc.array(edit, { minLength: 1, maxLength: 6 }), (edits) => {
        for (const step of edits) {
          counter += 1;
          apply(ws, step, counter);
          const files = listed(ws);
          expect(digest(workspaceOf(ws.ctx, files))).toBe(digest(buildWorkspace(files)));
        }
      }),
      { numRuns: 12 }
    );
  });

  it('lists the same files from its stat cache as a fresh read after any sequence of changes', async () => {
    const ws = setup(initialFiles());
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(edit, { minLength: 1, maxLength: 5 }), async (edits) => {
        for (const step of edits) {
          counter += 1;
          apply(ws, step, counter);
          const cached = await listSpecFiles(ws.ctx);
          expect(listingDigest(cached)).toBe(listingDigest(listed(ws)));
        }
      }),
      { numRuns: 8 }
    );
  }, 30_000);

  it('sees a file rewritten with the same size inside the mtime tick its content was read', async () => {
    const ws = setup({ 'spec/01-a.md': '# A\n\nAAAA\n' });
    const path = join(ws.root, 'spec', '01-a.md');
    while (Date.now() % 1000 > 200) await new Promise((resolve) => setTimeout(resolve, 20));
    const fixed = new Date();
    utimesSync(path, fixed, fixed);
    await listSpecFiles(ws.ctx);
    const before = statSync(path);
    writeFileSync(path, '# A\n\nBBBB\n');
    utimesSync(path, before.atime, before.mtime);
    const after = await listSpecFiles(ws.ctx);
    expect(after.find((file) => file.path === '01-a.md')?.content).toBe('# A\n\nBBBB\n');
  }, 30_000);

  it('sees a file replaced by another of the same size and an older mtime, and refuses a write based on the text it replaced', async () => {
    const ws = setup({ 'spec/01-a.md': '# A\n\nAAAA\n' });
    const path = join(ws.root, 'spec', '01-a.md');
    const old = new Date(Date.now() - 60_000);
    utimesSync(path, old, old);
    const first = await readSpecFile(ws.ctx, '01-a.md');
    expect(first?.content).toBe('# A\n\nAAAA\n');
    const replacement = join(ws.root, 'spec', '.replacement');
    writeFileSync(replacement, '# A\n\nBBBB\n');
    utimesSync(replacement, old, old);
    renameSync(replacement, path);
    expect(statSync(path).mtimeMs).toBe(old.getTime());
    expect((await readSpecFile(ws.ctx, '01-a.md'))?.content).toBe('# A\n\nBBBB\n');
    await expect(writeSpecFile(ws.ctx, '01-a.md', '# A\n\nCCCC\n', first!.hash)).rejects.toMatchObject({ status: 409 });
    expect(readFileSync(path, 'utf8')).toBe('# A\n\nBBBB\n');
  });

  it('names a chapter replaced by another of the same size and mtime as modified', async () => {
    const ws = setup({ 'spec/01-a.md': '# A\n\nAAAA\n' });
    const path = join(ws.root, 'spec', '01-a.md');
    const old = new Date(Date.now() - 10_000);
    utimesSync(path, old, old);
    ws.git('update-index', '-q', '--refresh');
    const before = statSync(path);
    const replacement = join(ws.root, 'spec', '.replacement');
    writeFileSync(replacement, '# A\n\nBBBB\n');
    utimesSync(replacement, before.atime, before.mtime);
    renameSync(replacement, path);
    expect(statSync(path).size).toBe(before.size);
    expect(Math.floor(statSync(path).mtimeMs / 1000)).toBe(Math.floor(before.mtimeMs / 1000));
    const now = await worktreeStatus(ws.ctx);
    expect(now.git?.dirtySpecFiles).toEqual(['01-a.md']);
    const whole = await readGitState(ws.ctx, now.repo);
    expect(whole?.dirtySpecFiles).toEqual(['01-a.md']);
  });

  it('names the same dirty chapters from one status call as from the whole repository read', async () => {
    const ws = setup(initialFiles());
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(edit, { minLength: 1, maxLength: 4 }), async (edits) => {
        for (const step of edits) {
          counter += 1;
          apply(ws, step, counter);
          const now = await worktreeStatus(ws.ctx);
          const whole = await readGitState(ws.ctx, now.repo);
          expect(now.git).toEqual(whole);
        }
      }),
      { numRuns: 6 }
    );
  }, 30_000);

  it('names the same section as a whole workspace for the chapter history shortcut', async () => {
    const ws = setup(initialFiles());
    const whole = buildWorkspace(await listSpecFiles(ws.ctx));
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...NAMES, 'missing.md', '../outside.md'), fc.string({ minLength: 1, maxLength: 20 }), async (name, id) => {
        const file = await readSpecFile(ws.ctx, name).catch(() => null);
        const parsed = file ? parseChapter(file) : null;
        const shortcut = parsed?.sections.find((candidate) => candidate.id === id) ?? null;
        const full = getSection(whole, `${chapterKeyOf(name)}#${id}`) ?? null;
        expect(shortcut?.ref ?? null).toBe(full?.ref ?? null);
      }),
      { numRuns: 15 }
    );
  });
});
