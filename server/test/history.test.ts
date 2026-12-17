import fc from 'fast-check';
import { buildWorkspace } from '../../src/core/workspace.ts';
import { sectionVersions } from '../../src/features/margin/sectionVersions.ts';
import { afterEach, describe, expect, it } from 'bun:test';
import { chapterHistory, checkpoint, sectionHistory } from '../history.ts';
import { INTRO, makeWorkspace, type TestWorkspace } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

function commitAll(ws: TestWorkspace, message: string) {
  ws.git('add', '-A');
  ws.git('commit', '-q', '-m', message);
}

describe('section history', () => {
  it('finds the versions of a chapter whose file name is not plain ASCII', async () => {
    const ws = setup({ files: { 'spec/01-ñandú.md': INTRO } });
    ws.write('spec/01-ñandú.md', INTRO.replace('Build a feature.', 'Build a feature, v2.'));
    commitAll(ws, 'Goals v2');
    const versions = await sectionHistory(ws.ctx, '01-ñandú#goals');
    expect(versions.map((v) => v.commit?.subject ?? 'working copy')).toEqual(['Goals v2', 'Initial']);
  });

  it('finds the versions of a chapter whose file name ends in capitals, whatever the disk makes of case', async () => {
    const ws = setup({ files: { 'spec/01-intro.MD': INTRO } });
    ws.write('spec/01-intro.MD', INTRO.replace('Build a feature.', 'Build a feature, v2.'));
    commitAll(ws, 'Goals v2');
    const versions = await sectionHistory(ws.ctx, '01-intro#goals');
    expect(versions.map((v) => v.commit?.subject ?? 'working copy')).toEqual(['Goals v2', 'Initial']);
  });

  it('lists the versions of one section across a chapter rename, working copy first', async () => {
    const ws = setup();
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build a feature, v2.'));
    commitAll(ws, 'Goals v2');
    ws.write('spec/01-intro.md', ws.read('spec/01-intro.md').replace('Nothing else.', 'Nothing else at all.'));
    commitAll(ws, 'Non-goals edit');
    ws.git('mv', 'spec/01-intro.md', 'spec/01-introduction.md');
    commitAll(ws, 'Rename chapter');
    ws.write('spec/01-introduction.md', ws.read('spec/01-introduction.md').replace('Build a feature, v2.', 'Build a feature, v3.'));
    commitAll(ws, 'Goals v3');
    ws.write('spec/01-introduction.md', ws.read('spec/01-introduction.md').replace('Build a feature, v3.', 'Build a feature, draft.'));

    const versions = await sectionHistory(ws.ctx, '01-introduction#goals');
    expect(versions.map((v) => v.commit?.subject ?? 'working copy')).toEqual(['working copy', 'Goals v3', 'Goals v2', 'Initial']);
    expect(versions[0].source).toContain('Build a feature, draft.');
    expect(versions[1].source).toBe('## Goals\n\nBuild a feature, v3. See [[02-other#detail]].');
    expect(versions[3].source).toContain('Build a feature. See');
    expect(versions[1].commit!.author).toBe('Test Author');

    const commits = await chapterHistory(ws.ctx, '01-introduction.md');
    expect(commits.map((c) => c.subject)).toEqual(['Goals v3', 'Rename chapter', 'Non-goals edit', 'Goals v2', 'Initial']);
  });

  it('has no working-copy entry when nothing is uncommitted', async () => {
    const ws = setup();
    const versions = await sectionHistory(ws.ctx, '01-intro#goals');
    expect(versions).toHaveLength(1);
    expect(versions[0].commit!.subject).toBe('Initial');
    await expect(sectionHistory(ws.ctx, '01-intro#missing')).rejects.toMatchObject({ status: 404 });
    await expect(chapterHistory(ws.ctx, '../outside.md')).rejects.toMatchObject({ status: 400 });
  });
});

describe('checkpoint', () => {
  it('commits the specification only, including an untracked chapter', async () => {
    const ws = setup();
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build it.'));
    ws.write('spec/03-new.md', '# New\n\nUntracked chapter.\n');
    ws.write('src/app.txt', 'staged code\n');
    ws.git('add', 'src/app.txt');
    ws.write('src/other.txt', 'untracked code\n');

    const { commit, git } = await checkpoint(ws.ctx, 'Checkpoint the spec');
    expect(commit.subject).toBe('Checkpoint the spec');
    expect(ws.git('show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['spec/01-intro.md', 'spec/03-new.md']);
    expect(git!.dirtySpecFiles).toEqual([]);
    expect(ws.git('status', '--porcelain')).toBe('M  src/app.txt\n?? src/other.txt');

    await expect(checkpoint(ws.ctx, 'Again')).rejects.toMatchObject({ status: 409 });
    await expect(checkpoint(ws.ctx, '   ')).rejects.toMatchObject({ status: 400 });
  });

  it('records a deleted chapter', async () => {
    const ws = setup();
    ws.git('rm', '-q', '--cached', 'spec/02-other.md');
    ws.git('commit', '-q', '-m', 'untrack');
    ws.git('add', 'spec/02-other.md');
    ws.git('commit', '-q', '-m', 'track again');
    ws.write('spec/02-other.md', '');
    ws.git('rm', '-q', '-f', 'spec/02-other.md');
    ws.git('reset', '-q');
    await checkpoint(ws.ctx, 'Remove chapter');
    expect(ws.git('show', '--name-status', '--format=', 'HEAD')).toBe('D\tspec/02-other.md');
  });
});

it('builds the same working version as the server for generated chapters and section refs', async () => {
  const ws = setup({ noCommit: true });
  const line = fc.oneof(fc.string(), fc.constantFrom('# A', '## B', '### C', '## Named <!-- section:id="named" -->', '', '~~~'));
  await fc.assert(fc.asyncProperty(fc.array(line), fc.constantFrom('\n', '\r\n'), fc.nat(), async (lines, ending, index) => {
    const content = ['# Start', ...lines].join(ending);
    const path = 'one.md';
    ws.write('spec/' + path, content);
    const spec = buildWorkspace([{ path, content, hash: '', mtimeMs: 0 }]);
    const section = spec.sections[index % spec.sections.length];
    expect(sectionVersions([], spec.chapters[0], section)).toEqual(await sectionHistory(ws.ctx, section.ref));
  }), { numRuns: 30 });
});
