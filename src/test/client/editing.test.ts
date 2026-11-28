import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Run, RunTarget, SpecFileData, WriteFileRequest } from '../../core';
import { compileContext, hashText } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), startRuns: vi.fn() } };
});

import { api } from '../../api/client';
import {
  createChapter,
  openFirstCard,
  openRawChapter,
  openRun,
  removeSection,
  renameChapter,
  select,
  setLayout,
  setView,
  settleEditing,
  startEditing,
  startRuns,
} from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ENGINE = [
  '# Engine <!-- section:id="engine" -->',
  '',
  'Intro.',
  '',
  '## Runs <!-- section:id="runs" -->',
  '',
  'A run.',
  '',
  '## Agents <!-- section:id="agents" -->',
  '',
  'CLIs.',
].join('\n');

const RUNS = '01-engine#runs';
const AGENTS = '01-engine#agents';
const TARGETS: RunTarget[] = [{ agentId: 'claude', model: 'model-a' }];

const runOf = (id: string, sectionRef: string) => ({ id, sectionRef, status: 'succeeded', createdAt: '2026-11-27T00:00:00.000Z' }) as Run;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const editor = () => getState().editSession!.actor;
const written = () => vi.mocked(api.writeFile).mock.calls.map(([body]) => body as WriteFileRequest);
const type = (body: string) => editor().send({ type: 'BODY', value: body });

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-engine.md', ENGINE)]);
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.writeFile).mockImplementation(async (body) => ({
    file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 },
  }));
  vi.mocked(api.startRuns).mockReset();
  vi.mocked(api.startRuns).mockResolvedValue({ runs: [] });
});

describe('editing a section', () => {
  it('opens it as a title and a body, and selects it', () => {
    startEditing(RUNS);
    const { editSession, editingRef, selectedRef } = getState();
    expect(editingRef).toBe(RUNS);
    expect(selectedRef).toBe(RUNS);
    expect(editSession).toMatchObject({ what: 'section' });
    expect(editor().getSnapshot().context).toMatchObject({ title: 'Runs', body: 'A run.' });
  });

  it('keeps the editor that is open when asked to edit the same section again', () => {
    startEditing(RUNS);
    const first = editor();
    type('Half a sentence');
    startEditing(RUNS);
    expect(editor()).toBe(first);
    expect(editor().getSnapshot().context.body).toBe('Half a sentence');
  });

  it('opens nothing for a section that is not there', () => {
    startEditing('01-engine#nowhere');
    expect(getState().editSession).toBeNull();
    expect(getState().editingRef).toBeNull();
  });

  it('saves the title and the body into the file, keeping the marker, and closes', async () => {
    startEditing(RUNS);
    editor().send({ type: 'TITLE', value: 'Runs and branches' });
    type('A run has a branch.');
    editor().send({ type: 'SAVE' });
    await settle();

    expect(written()).toHaveLength(1);
    expect(written()[0].content).toContain('## Runs and branches <!-- section:id="runs" -->\n\nA run has a branch.\n\n## Agents');
    expect(getState().editSession).toBeNull();
    expect(getState().editingRef).toBeNull();
    expect(getState().selectedRef).toBe(RUNS);
  });
});

describe('leaving the editor', () => {
  it('goes at once to another section when nothing was typed', () => {
    startEditing(RUNS);
    select(AGENTS);
    expect(getState()).toMatchObject({ selectedRef: AGENTS, editingRef: null, editSession: null });
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('saves what was typed before it goes to another section', async () => {
    startEditing(RUNS);
    type('A longer run.');
    select(AGENTS, { scroll: true });

    expect(getState().selectedRef).toBe(RUNS);
    await settle();
    expect(written()[0].content).toContain('A longer run.');
    expect(getState()).toMatchObject({ selectedRef: AGENTS, editingRef: null, editSession: null });
    expect(getState().spec.sectionByRef.get(RUNS)?.body).toBe('A longer run.');
  });

  it('stays, with the text and the reason, when the save is refused, and shows the reason in the editor only', async () => {
    vi.mocked(api.writeFile).mockRejectedValue(new Error('The disk is full'));
    startEditing(RUNS);
    type('Text the disk will not take.');
    select(AGENTS);
    await settle();

    const snapshot = editor().getSnapshot();
    expect(snapshot.matches({ editing: 'refused' })).toBe(true);
    expect(snapshot.context).toMatchObject({ body: 'Text the disk will not take.', refusal: 'The disk is full' });
    expect(getState()).toMatchObject({ selectedRef: RUNS, editingRef: RUNS });
    expect(getState().notices).toEqual([]);
    expect(getState().spec.sectionByRef.get(RUNS)?.body).toBe('A run.');
  });

  it('is refused with the reason when the section changed on disk meanwhile', async () => {
    startEditing(RUNS);
    type('My version.');
    setFiles([file('01-engine.md', ENGINE.replace('A run.', 'Their version.'))]);
    editor().send({ type: 'SAVE' });
    await settle();

    expect(editor().getSnapshot().context.refusal).toMatch(/changed on disk while you were editing/);
    expect(editor().getSnapshot().context.body).toBe('My version.');
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('saves the open section and then opens the one asked for', async () => {
    startEditing(RUNS);
    type('A longer run.');
    startEditing(AGENTS);
    await settle();

    expect(written()[0].content).toContain('A longer run.');
    expect(getState()).toMatchObject({ selectedRef: AGENTS, editingRef: AGENTS });
    expect(editor().getSnapshot().context).toMatchObject({ title: 'Agents', body: 'CLIs.' });
  });

  it('keeps the editor and its text when the layout changes', () => {
    startEditing(RUNS);
    const open = editor();
    type('Half a sentence');
    setLayout('page');
    setLayout('columns');

    expect(editor()).toBe(open);
    expect(getState().editingRef).toBe(RUNS);
    expect(editor().getSnapshot().context.body).toBe('Half a sentence');
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('saves the section before its chapter is renamed, and renames nothing when it cannot', async () => {
    vi.spyOn(api, 'runs').mockResolvedValue([]);
    vi.spyOn(api, 'agents').mockResolvedValue([]);
    const renamed = vi
      .spyOn(api, 'renameFile')
      .mockImplementation(async (_from, to) => ({ file: file(to, getState().files[0].content), rewritten: [], skipped: [] }));

    startEditing(RUNS);
    type('A longer run.');
    await renameChapter('01-engine', '02-motor.md');

    expect(written()[0].content).toContain('A longer run.');
    expect(renamed).toHaveBeenCalledWith('01-engine.md', '02-motor.md');
    expect(getState().editSession).toBeNull();
    expect(getState().spec.sectionByRef.get('02-motor#runs')?.body).toBe('A longer run.');

    renamed.mockClear();
    vi.mocked(api.writeFile).mockRejectedValue(new Error('The disk is full'));
    startEditing('02-motor#runs');
    type('Text that cannot be saved.');
    await renameChapter('02-motor', '03-drive.md');

    expect(renamed).not.toHaveBeenCalled();
    expect(getState().editingRef).toBe('02-motor#runs');
    expect(editor().getSnapshot().context.body).toBe('Text that cannot be saved.');
  });

  it('saves the section before the chapter’s raw text is opened', async () => {
    startEditing(RUNS);
    type('A longer run.');
    openRawChapter('01-engine');

    expect(getState().rawChapterKey).toBeNull();
    await settle();
    expect(written()[0].content).toContain('A longer run.');
    expect(getState()).toMatchObject({ rawChapterKey: '01-engine', editingRef: null, editSession: { what: 'chapter' } });
  });

  it('saves before the ledger or a comparison replaces the document, and stays if it cannot', async () => {
    startEditing(RUNS);
    type('A longer run.');
    setView('ledger');
    expect(getState().view).toBe('document');
    await settle();
    expect(written()[0].content).toContain('A longer run.');
    expect(getState()).toMatchObject({ view: 'ledger', editingRef: null, editSession: null });

    setView('document');
    vi.mocked(api.writeFile).mockRejectedValue(new Error('The disk is full'));
    startEditing(RUNS);
    type('More.');
    setView('compare');
    await settle();
    expect(getState()).toMatchObject({ view: 'document', editingRef: RUNS });
    expect(editor().getSnapshot().context.refusal).toBe('The disk is full');
  });

  it('saves before a run elsewhere is opened, so the selection never leaves the editor behind', async () => {
    setState({ runs: [runOf('run-agents', AGENTS), runOf('run-runs', RUNS)] });
    startEditing(RUNS);
    type('A longer run.');

    openRun('run-runs');
    expect(getState()).toMatchObject({ openRunId: 'run-runs', selectedRef: RUNS, editingRef: RUNS });
    expect(api.writeFile).not.toHaveBeenCalled();

    openRun('run-agents');
    expect(getState()).toMatchObject({ selectedRef: RUNS, editingRef: RUNS });
    await settle();
    expect(written()[0].content).toContain('A longer run.');
    expect(getState()).toMatchObject({ openRunId: 'run-agents', selectedRef: AGENTS, editingRef: null, editSession: null });
  });

  it('puts the address on the section whose editor opens after another was saved', async () => {
    startEditing(RUNS);
    type('A longer run.');
    startEditing(AGENTS);
    await settle();
    expect(window.location.hash).toBe(`#/s/${AGENTS}`);
  });

  it('settles: saves and closes, and says whether the editor is closed', async () => {
    expect(await settleEditing()).toBe(true);

    startEditing(RUNS);
    type('A longer run.');
    expect(await settleEditing()).toBe(true);
    expect(getState().editSession).toBeNull();
    expect(getState().selectedRef).toBe(RUNS);

    vi.mocked(api.writeFile).mockRejectedValue(new Error('The disk is full'));
    startEditing(RUNS);
    type('More.');
    expect(await settleEditing()).toBe(false);
    expect(getState().editingRef).toBe(RUNS);
  });

  it('closes, and says the text was not kept, when its section goes from the file', async () => {
    startEditing(RUNS);
    type('Text for a section about to go.');
    await removeSection(RUNS);

    expect(getState().editSession).toBeNull();
    expect(getState().editingRef).toBeNull();
    expect(getState().notices.map((notice) => notice.text)).toEqual(['The section you were editing is no longer in the file, so what you typed was not saved.']);
  });
});

describe('a new section', () => {
  const NEW = '01-engine#new-section';

  beforeEach(() => {
    setFiles([file('01-engine.md', `${ENGINE}\n\n## New section`)]);
  });

  it('takes its id from its first title, and the selection follows it as the editor closes', async () => {
    startEditing(NEW);
    editor().send({ type: 'TITLE', value: 'Saving a link' });
    type('Paste it.');
    editor().send({ type: 'SAVE' });
    await settle();

    expect(written()[0].content.endsWith('## Saving a link\n\nPaste it.')).toBe(true);
    expect(getState()).toMatchObject({ selectedRef: '01-engine#saving-a-link', editingRef: null, editSession: null });
  });

  it('is run under its new address when a run is started before it was ever saved', async () => {
    startEditing(NEW);
    editor().send({ type: 'TITLE', value: 'Saving a link' });
    expect(await startRuns(NEW, 'slice', TARGETS)).toBe(true);

    expect(vi.mocked(api.startRuns).mock.calls[0][0]).toMatchObject({ sectionRef: '01-engine#saving-a-link' });
  });
});

describe('starting a run while a section is open', () => {
  it('saves the text first, and runs the text that was saved', async () => {
    startEditing(RUNS);
    type('A run, rewritten just now.');
    expect(await startRuns(RUNS, 'slice', TARGETS)).toBe(true);

    const [order] = vi.mocked(api.writeFile).mock.invocationCallOrder;
    const [start] = vi.mocked(api.startRuns).mock.invocationCallOrder;
    expect(order).toBeLessThan(start);
    expect(getState().spec.sectionByRef.get(RUNS)?.body).toBe('A run, rewritten just now.');
    expect(vi.mocked(api.startRuns).mock.calls[0][0]).toMatchObject({
      sectionRef: RUNS,
      expectedRevision: compileContext(getState().spec, RUNS, 'slice')!.revision,
    });
    expect(getState().editSession).toBeNull();
  });

  it('starts nothing when the text cannot be saved, and says so', async () => {
    vi.mocked(api.writeFile).mockRejectedValue(new Error('The disk is full'));
    startEditing(RUNS);
    type('Text the disk will not take.');
    expect(await startRuns(RUNS, 'slice', TARGETS)).toBe(false);

    expect(api.startRuns).not.toHaveBeenCalled();
    expect(getState().editingRef).toBe(RUNS);
    expect(getState().notices.map((notice) => notice.text)).toEqual(['The text being edited could not be saved, so no run was started. The editor says why.']);
  });
});

describe('the first card of an empty workspace', () => {
  beforeEach(() => {
    setFiles([]);
  });

  it('opens with nothing in it, and only where there are no chapters', () => {
    openFirstCard();
    expect(getState().editSession).toMatchObject({ what: 'firstCard' });
    expect(getState().editingRef).toBeNull();
    expect(editor().getSnapshot().context).toMatchObject({ title: '', body: '' });

    const open = editor();
    openFirstCard();
    expect(editor()).toBe(open);

    resetState({ phase: 'ready' });
    setFiles([file('01-engine.md', ENGINE)]);
    openFirstCard();
    expect(getState().editSession).toBeNull();
  });

  it('becomes the first chapter, named from its title, and its section is selected', async () => {
    openFirstCard();
    editor().send({ type: 'TITLE', value: 'Bookmark shelf' });
    type('A small web app for saving links.');
    editor().send({ type: 'SAVE' });
    await settle();

    expect(written()).toEqual([{ path: '00-bookmark-shelf.md', content: '# Bookmark shelf\n\nA small web app for saving links.\n', baseHash: null }]);
    expect(getState()).toMatchObject({ selectedRef: '00-bookmark-shelf#bookmark-shelf', editingRef: null, editSession: null });
    expect(getState().notices).toEqual([]);
  });

  it('is saved and then gives way to the ledger when the author goes there, with its section selected', async () => {
    openFirstCard();
    editor().send({ type: 'TITLE', value: 'Bookmark shelf' });
    setView('ledger');
    await settle();

    expect(written()).toHaveLength(1);
    expect(getState()).toMatchObject({ view: 'ledger', selectedRef: '00-bookmark-shelf#bookmark-shelf', editingRef: null, editSession: null });
  });

  it('asks for a title when the title holds nothing but a comment', () => {
    openFirstCard();
    editor().send({ type: 'TITLE', value: '<!-- section:id="x" -->' });
    editor().send({ type: 'SAVE' });

    expect(editor().getSnapshot().matches({ editing: 'untitled' })).toBe(true);
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('keeps what was typed when the file cannot be created', async () => {
    vi.mocked(api.writeFile).mockRejectedValue(new Error('The folder is read-only'));
    openFirstCard();
    editor().send({ type: 'TITLE', value: 'Bookmark shelf' });
    editor().send({ type: 'SAVE' });
    await settle();

    expect(editor().getSnapshot().context).toMatchObject({ title: 'Bookmark shelf', refusal: 'The folder is read-only' });
    expect(getState().spec.chapters).toHaveLength(0);
  });

  it('is left alone when nothing is selected', () => {
    openFirstCard();
    const open = editor();
    select(null);
    expect(getState().editSession?.actor).toBe(open);
  });

  it('gives way, saying so, to a chapter that appears in the folder while text is unsaved', async () => {
    openFirstCard();
    editor().send({ type: 'TITLE', value: 'Bookmark shelf' });
    await createChapter('Written elsewhere');

    expect(getState().editSession).toBeNull();
    expect(getState().selectedRef).toBe('00-written-elsewhere#written-elsewhere');
    expect(getState().notices.map((notice) => notice.text)).toEqual([
      'A chapter appeared in the folder while you were writing the first one, so what you typed was not saved.',
    ]);
  });
});
