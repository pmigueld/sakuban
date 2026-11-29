// @vitest-environment node
import { readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '../../../src/core/hash.ts';
import { chapterKeyOf, parseChapter } from '../../../src/core/parse.ts';
import type { SpecFileData } from '../../../src/core/types.ts';
import { buildWorkspace, getSection } from '../../../src/core/workspace.ts';
import { listSpecFiles, readSpecFile, workspaceOf } from '../../workspace.ts';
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
