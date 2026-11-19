import { createActor, fromCallback, fromPromise, waitFor } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import { ApiError, api, subscribeToServer } from '../api/client';
import {
  Chapter,
  InsertOptions,
  NavDirection,
  Placement,
  Proposal,
  ProposalDecision,
  RunScope,
  RunTarget,
  REFUSAL_TEXT,
  Refusal,
  RunVerdict,
  Section,
  SectionStatus,
  ServerEvent,
  SpecFileData,
  WriteFileConflict,
  subtreeSource,
  chapterKeyOf,
  compileContext,
  deleteSection,
  ensureSectionMarker,
  getSection,
  hashText,
  insertSection,
  insertSource,
  moveSection,
  navigate,
  newChapterContent,
  parseChapter,
  parseHeadingLine,
  relocateSection,
  replaceSectionSource,
  sectionInChapter,
  sectionSource,
  setSectionStatus,
  shiftSectionLevel,
  slugify,
  splitRef,
  structuralDamage,
} from '../core';
import { LEGACY_HANDLED_KEY, legacyToMarkdown, pendingLegacy } from '../lib/legacy';
import { columnNeighbor } from '../lib/columns';
import { sessionMachine } from './sessionMachine';
import { clearHistory, pushRedo, pushUndo, recordEdit, takeRedo, takeUndo } from './history';
import type { HistoryEntry } from './history';
import { AppState, Layout, MarginTab, View, getState, setFiles, setState } from './store';

// ───────────────────────────── Notices ─────────────────────────────

let noticeId = 0;

export function notify(kind: 'error' | 'info', text: string): void {
  const id = ++noticeId;
  setState((s) => ({ notices: [...s.notices, { id, kind, text }] }));
  setTimeout(() => dismissNotice(id), kind === 'error' ? 10000 : 4000);
}

export function dismissNotice(id: number): void {
  setState((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
}

function reportError(error: unknown, fallback: string): void {
  notify('error', error instanceof Error && error.message ? error.message : fallback);
}

// ───────────────────────────── Loading and live updates ─────────────────────────────

function applyFiles(changed: SpecFileData[], removed: string[]): void {
  const byPath = new Map(getState().files.map((f) => [f.path, f]));
  let dirty = false;
  for (const path of removed) dirty = byPath.delete(path) || dirty;
  for (const file of changed) {
    // The server echoes our own writes back; identical content needs no re-parse.
    if (byPath.get(file.path)?.hash === file.hash) continue;
    byPath.set(file.path, file);
    dirty = true;
  }
  if (!dirty) return;
  setFiles([...byPath.values()]);

  const { selectedRef, editingRef, spec, rawChapterKey } = getState();
  const patch: Partial<AppState> = {};
  if (editingRef && !spec.sectionByRef.has(editingRef)) patch.editingRef = null;
  if (rawChapterKey && !spec.chapterByKey.has(rawChapterKey)) patch.rawChapterKey = null;
  if (selectedRef && !spec.sectionByRef.has(selectedRef)) patch.selectedRef = null;
  if (Object.keys(patch).length > 0) setState(patch);
}

function handleServerEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'hello':
      break;
    case 'files':
      applyFiles(event.changed, event.removed);
      setState({ git: event.git });
      break;
    case 'git':
      setState({ git: event.git });
      break;
    case 'run':
      setState((s) => {
        const exists = s.runs.some((r) => r.id === event.run.id);
        return { runs: exists ? s.runs.map((r) => (r.id === event.run.id ? event.run : r)) : [event.run, ...s.runs] };
      });
      break;
    case 'run-removed':
      forgetRun(event.id);
      break;
    case 'run-event':
      setState((s) => {
        const existing = s.liveEvents[event.runId] ?? [];
        if (existing.some((e) => e.seq === event.event.seq)) return {};
        return { liveEvents: { ...s.liveEvents, [event.runId]: [...existing, event.event] } };
      });
      break;
  }
}

function forgetRun(id: string): void {
  setState((s) => {
    const { [id]: _dropped, ...liveEvents } = s.liveEvents;
    return {
      runs: s.runs.filter((r) => r.id !== id),
      compareIds: s.compareIds.filter((x) => x !== id),
      openRunId: s.openRunId === id ? null : s.openRunId,
      liveEvents,
    };
  });
}

/** The machine behind this section, wired to the store and to the api client. */
const sessionLogic = sessionMachine.provide({
  actors: {
    stream: fromCallback(({ sendBack }) =>
      subscribeToServer(
        (event) => sendBack({ type: 'SERVER_EVENT', event }),
        (up) => sendBack({ type: up ? 'STREAM_UP' : 'STREAM_DOWN' })
      )
    ),
    fetchSnapshot: fromPromise(() => api.workspace()),
    fetchRuns: fromPromise(() => api.runs()),
    fetchAgents: fromPromise(() => api.agents()),
  },
  actions: {
    applyEvent: (_args, { event }) => handleServerEvent(event),
    applySnapshot: (_args, { snapshot, replay, first }) => {
      // The answer is a picture of the moment it was asked for. What the stream has sent since is
      // laid over it first, so that the store changes once, to the newest state. Applying the
      // answer and then the events would take away a chapter that arrived meanwhile and put it
      // back, and in between close the editor and drop the selection the author has in it.
      // Opening a workspace forgets what was edited in the one before: its undo would write into files
      // of a different workspace. A later snapshot of the same workspace keeps the history.
      if (first) clearHistory();
      const files = new Map(snapshot.files.map((f) => [f.path, f]));
      let git = snapshot.git;
      for (const event of replay) {
        if (event.type === 'files') {
          for (const path of event.removed) files.delete(path);
          for (const changed of event.changed) files.set(changed.path, changed);
          git = event.git;
        } else if (event.type === 'git') {
          git = event.git;
        }
      }
      // A chapter the store has and the newest state does not is gone from the workspace.
      applyFiles([...files.values()], getState().files.map((f) => f.path).filter((path) => !files.has(path)));
      setState({
        phase: 'ready',
        error: null,
        info: { name: snapshot.name, root: snapshot.root, specDir: snapshot.specDir },
        git,
        runsAvailable: snapshot.runs,
        runMode: snapshot.runMode,
      });
      if (first) restoreFromHash();
    },
    applyRuns: (_args, { runs, replay }) => {
      setState({ runs });
      for (const event of replay) {
        if (event.type === 'run' || event.type === 'run-removed' || event.type === 'run-event') handleServerEvent(event);
      }
      // Only now is the list complete: a run started while it was on its way is back in it, and
      // must not have been closed or dropped from a comparison in between.
      setState((s) => {
        const known = new Set(s.runs.map((r) => r.id));
        return {
          openRunId: s.openRunId !== null && known.has(s.openRunId) ? s.openRunId : null,
          compareIds: s.compareIds.every((id) => known.has(id)) ? s.compareIds : s.compareIds.filter((id) => known.has(id)),
        };
      });
    },
    applyAgents: (_args, { agents }) => setState({ agents }),
    showOpening: () => setState({ phase: 'loading', error: null }),
    showFailed: (_args, { error }) =>
      setState({ phase: 'error', error: error instanceof Error ? error.message : 'Could not load the workspace' }),
    showConnected: (_args, { connected }) => setState({ connected }),
  },
});

type SessionActor = ActorRefFrom<typeof sessionLogic>;

let sessionActor: SessionActor | null = null;

function session(): SessionActor {
  sessionActor ??= createActor(sessionLogic).start();
  return sessionActor;
}

/** Test helper: forget the running session, as if the page had just been opened. */
export function resetSession(): void {
  sessionActor?.stop();
  sessionActor = null;
}

/**
 * Resolves once nothing is being read: the workspace is open, has failed to open, or was never
 * asked for. Waiting is all the caller does, so a rejection (the session was stopped) is swallowed.
 */
function whenSettled(actor: SessionActor): Promise<void> {
  return waitFor(
    actor,
    (snapshot) =>
      snapshot.matches({ workspace: 'idle' }) || snapshot.matches({ workspace: 'failed' }) || snapshot.matches({ workspace: { ready: 'settled' } })
  ).then(
    () => undefined,
    () => undefined
  );
}

/** Re-reads the runs and agents, leaving the rest of the page alone. */
function loadRunsAndAgents(): Promise<void> {
  const actor = session();
  actor.send({ type: 'SYNC_RUNS' });
  return whenSettled(actor);
}

/** Opens the workspace, or re-reads the snapshot when it is already open. Resolves when there is something to look at. */
export function loadWorkspace(): Promise<void> {
  const actor = session();
  actor.send({ type: 'LOAD' });
  return whenSettled(actor);
}

/** Opens the live stream. After a reconnect the workspace is read again: anything may have changed while it was down. */
export function connect(): () => void {
  const actor = session();
  actor.send({ type: 'CONNECT' });
  return () => actor.send({ type: 'DISCONNECT' });
}

// ───────────────────────────── Selection and navigation ─────────────────────────────

function writeHash(): void {
  const { view, selectedRef } = getState();
  const hash = view === 'ledger' ? '#/ledger' : selectedRef ? `#/s/${selectedRef}` : '#/';
  if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
}

export function restoreFromHash(): void {
  let hash = window.location.hash;
  try {
    hash = decodeURIComponent(hash);
  } catch {
    // A malformed escape: use the hash as written.
  }
  if (hash.startsWith('#/ledger')) {
    setState({ view: 'ledger' });
  } else if (hash.startsWith('#/s/')) {
    const ref = hash.slice(4);
    if (getState().spec.sectionByRef.has(ref)) select(ref, { scroll: true });
  }
}

export function select(ref: string | null, options: { scroll?: boolean } = {}): void {
  setState((s) => ({
    selectedRef: ref,
    view: 'document',
    scrollNonce: options.scroll ? s.scrollNonce + 1 : s.scrollNonce,
    openRunId: ref === s.selectedRef ? s.openRunId : null,
    compareIds: ref === s.selectedRef ? s.compareIds : [],
    editingRef: s.editingRef && s.editingRef !== ref ? null : s.editingRef,
  }));
  writeHash();
}

export function move(direction: NavDirection): void {
  const { spec, selectedRef } = getState();
  const next = navigate(spec, selectedRef, direction);
  if (next) select(next, { scroll: true });
}

export function setView(view: View): void {
  setState({ view });
  writeHash();
}

/** Shows the specification as a flowing page or as columns of cards. The selection carries over. */
export function setLayout(layout: Layout): void {
  setState((s) => ({ view: 'document', layout, editingRef: null, rawChapterKey: null, scrollNonce: s.scrollNonce + 1 }));
  try {
    localStorage.setItem('sakuban_layout', layout);
  } catch {
    // The choice simply will not be remembered.
  }
  writeHash();
}

/** Up and down within a column of cards: the previous or next section at the same depth. */
export function moveInColumn(direction: 'up' | 'down'): void {
  const { spec, selectedRef } = getState();
  const next = columnNeighbor(spec, selectedRef, direction);
  if (next) select(next, { scroll: true });
}

function persistFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage may be unavailable; the preference just will not persist.
  }
}

export function openMargin(tab?: MarginTab): void {
  setState((s) => ({ marginOpen: true, marginTab: tab ?? s.marginTab, view: 'document' }));
  persistFlag('sakuban_margin_open', true);
}

export function setMarginTab(tab: MarginTab): void {
  setState({ marginTab: tab, openRunId: null });
}

export function toggleContents(): void {
  const next = !getState().contentsOpen;
  setState({ contentsOpen: next });
  persistFlag('sakuban_contents_open', next);
}

export function toggleMargin(): void {
  const next = !getState().marginOpen;
  setState({ marginOpen: next });
  persistFlag('sakuban_margin_open', next);
}

export function setScope(scope: RunScope): void {
  setState({ scope });
}

export function toggleContextHighlight(): void {
  setState((s) => ({ contextHighlight: !s.contextHighlight }));
}

export function toggleCompare(runId: string): void {
  setState((s) => ({
    compareIds: s.compareIds.includes(runId) ? s.compareIds.filter((id) => id !== runId) : [...s.compareIds, runId],
  }));
}

export function setSwitcherOpen(open: boolean): void {
  setState({ switcherOpen: open });
}

// ───────────────────────────── Editing ─────────────────────────────

/** Produces new content for a chapter, or null when the edit no longer applies to it. */
type Edit = (chapter: Chapter) => string | null;

/** Set for an edit the author made, so it can be undone: the selection it was asked for. */
type Recording = { seq: number; selectedBefore: string | null };

/** Counts edits as they are asked for, so history keeps the order the author made them in. */
let editsAsked = 0;

/**
 * Applies an edit to a chapter and writes it. The local copy changes first so the document responds
 * at once. If the file changed on disk in the meantime, the edit is tried again on the newer text;
 * when it no longer applies (`edit` returns null) nothing is overwritten and the author is told.
 * An edit that lands is recorded for undo, unless it is `recording: null`.
 */
async function writeChapterEdit(key: string, edit: Edit, stale: string, recording: Recording | null): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const chapter = getState().spec.chapterByKey.get(key);
    if (!chapter) return false;
    const content = edit(chapter);
    if (content === null) {
      notify('error', stale);
      return false;
    }
    if (content === chapter.content) return true;

    applyFiles([{ path: chapter.path, content, hash: hashText(content), mtimeMs: Date.now() }], []);
    try {
      const { file } = await api.writeFile({ path: chapter.path, content, baseHash: chapter.hash });
      applyFiles([file], []);
      if (recording) {
        recordEdit({ seq: recording.seq, key, path: chapter.path, before: chapter.content, after: file.content, selectedBefore: recording.selectedBefore, selectedAfter: null });
      }
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const conflict = error.body as WriteFileConflict;
        if (conflict?.file) applyFiles([conflict.file], []);
        else applyFiles([], [chapter.path]);
        continue;
      }
      applyFiles([{ path: chapter.path, content: chapter.content, hash: chapter.hash, mtimeMs: Date.now() }], []);
      reportError(error, 'The chapter could not be saved');
      return false;
    }
  }
  notify('error', 'The chapter kept changing on disk while saving. Nothing was overwritten; try again in a moment.');
  return false;
}

/** The last edit queued per chapter, so a newer one can wait for it to settle. */
const chapterQueues = new Map<string, Promise<unknown>>();

/**
 * Applies an edit to a chapter and writes it, one edit at a time per chapter. Two edits started close
 * together (Alt+Down held down, a status change right after a save) would otherwise both be in
 * flight, the second based on text the server does not have yet: the server would refuse it, and the
 * author would be told the file kept changing when nobody else had touched it. Taking turns, each
 * edit is applied to the text the one before it left.
 *
 * The selection is read now, when the edit is asked for, so that undo can return to it. An edit
 * that lands is recorded for undo unless `history` is false (undo and redo themselves).
 */
function editChapter(key: string, edit: Edit, stale: string, options: { history?: boolean } = {}): Promise<boolean> {
  const recording: Recording | null = options.history === false ? null : { seq: ++editsAsked, selectedBefore: getState().selectedRef };
  // An undo or redo asked for earlier goes first. Overtaken by this edit, it would find the chapter
  // changed, refuse, and drop an entry that was still good. The edit waits for exactly the undos
  // asked before it, and is let into its chapter's queue as the last of them finishes, before
  // anyone awaiting that undo carries on: an edit asked after that queues behind this one. Undo and
  // redo write with history off, so their own writes are not held up here.
  if (recording && historyDone < historyAsked) {
    const waitFor = historyAsked;
    return new Promise((resolve, reject) => {
      waitingEdits.push({ waitFor, admit: () => queueChapterEdit(key, edit, stale, recording).then(resolve, reject) });
    });
  }
  return queueChapterEdit(key, edit, stale, recording);
}

function queueChapterEdit(key: string, edit: Edit, stale: string, recording: Recording | null): Promise<boolean> {
  const previous = chapterQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => writeChapterEdit(key, edit, stale, recording));
  const tail = next.catch(() => undefined);
  chapterQueues.set(key, tail);
  void tail.then(() => {
    if (chapterQueues.get(key) === tail) chapterQueues.delete(key);
  });
  return next;
}

/** An edit that targets one section, found again by id on whatever version of the chapter it is applied to. */
function onSection(ref: string, apply: (chapter: Chapter, section: Section) => string | null): [key: string, edit: Edit] | null {
  const { chapterKey, sectionId } = splitRef(ref);
  if (!sectionId) return null;
  return [
    chapterKey,
    (chapter) => {
      const section = sectionInChapter(chapter, sectionId);
      return section ? apply(chapter, section) : null;
    },
  ];
}

const GONE = 'That section no longer exists in the file on disk, so the change was not applied.';

export function startEditing(ref: string): void {
  setState({ editingRef: ref, selectedRef: ref, rawChapterKey: null });
}

export function cancelEditing(): void {
  setState({ editingRef: null });
}

/**
 * Saves an edited section. `baseSource` is the text the editor started from: if the section has
 * since changed on disk the save is refused rather than overwriting the newer text.
 * Returns false when the edit did not land, so the editor can stay open with the draft.
 */
export async function saveSectionSource(ref: string, baseSource: string, source: string): Promise<boolean> {
  const firstLine = source.split(/\r?\n/).find((line) => line.trim() !== '');
  if (firstLine === undefined) {
    notify('error', 'A section needs its heading. To remove the section, use Delete.');
    return false;
  }
  if (!parseHeadingLine(firstLine)) {
    notify('error', 'Keep the heading on the first line (for example "## Title"). To remove the section, use Delete.');
    return false;
  }

  // Sections this edit would swallow, e.g. through a code fence that is not closed. It is looked
  // for where the edit is applied, on the text actually being written: edits take turns, and one
  // ahead of this may have added a section after it since the save was asked for.
  let swallowed: string[] = [];
  const target = onSection(ref, (chapter, section) => {
    if (sectionSource(chapter, section) !== baseSource) return null;
    const content = replaceSectionSource(chapter, section, source);
    swallowed = structuralDamage(chapter, parseChapter({ path: chapter.path, content }), section.id);
    // A refused edit hands the chapter back unchanged, which the write counts as done.
    return swallowed.length > 0 ? chapter.content : content;
  });
  if (!target) return false;

  const ok = await editChapter(target[0], target[1], 'This section changed on disk while you were editing. Your draft is still in the editor; copy it, cancel, and edit again.');
  if (swallowed.length > 0) {
    const names = swallowed.slice(0, 3).join(', ') + (swallowed.length > 3 ? ` and ${swallowed.length - 3} more` : '');
    notify('error', `This edit would swallow the sections after it (${names}). Check for a code fence or comment that is not closed.`);
    return false;
  }
  if (ok && getState().editingRef === ref) setState({ editingRef: null });
  return ok;
}

export async function setStatus(ref: string, status: SectionStatus | null): Promise<void> {
  const target = onSection(ref, (chapter, section) => setSectionStatus(chapter, section, status));
  if (target) await editChapter(target[0], target[1], GONE);
}

/** Makes a section's id explicit, so links and runs that point at it survive a rename. */
export async function ensureMarker(ref: string): Promise<boolean> {
  const target = onSection(ref, ensureSectionMarker);
  return target ? editChapter(target[0], target[1], GONE) : false;
}

/** Adds a section after the given one (or as its last subsection) and opens it for editing. */
export function addSection(ref: string, asChild: boolean): Promise<void> {
  return insertAndEdit(ref, (section) => ({ after: section, asChild }));
}

/** Adds a section in front of the given one, at its level, and opens it for editing. */
export function addSectionAbove(ref: string): Promise<void> {
  return insertAndEdit(ref, (section) => ({ after: null, before: section }));
}

async function insertAndEdit(ref: string, place: (section: Section) => InsertOptions): Promise<void> {
  let headingLine = -1;
  const target = onSection(ref, (chapter, section) => {
    const result = insertSection(chapter, place(section));
    headingLine = result.headingLine;
    return result.content;
  });
  if (!target || !(await editChapter(target[0], target[1], GONE))) return;
  const created = getState().spec.chapterByKey.get(target[0])?.sections.find((s) => s.headingLine === headingLine);
  if (created) {
    select(created.ref, { scroll: true });
    startEditing(created.ref);
  }
}

/** Adds the first section to a chapter that has none, and opens it for editing. */
export async function addFirstSection(key: string): Promise<void> {
  let headingLine = -1;
  const ok = await editChapter(
    key,
    (chapter) => {
      const result = insertSection(chapter, { after: null, level: 1 });
      headingLine = result.headingLine;
      return result.content;
    },
    GONE
  );
  const created = ok && getState().spec.chapterByKey.get(key)?.sections.find((s) => s.headingLine === headingLine);
  if (created) {
    select(created.ref, { scroll: true });
    startEditing(created.ref);
  }
}

export async function removeSection(ref: string): Promise<void> {
  const { spec } = getState();
  const section = getSection(spec, ref);
  if (!section) return;
  const fallback = navigate(spec, ref, 'prev') ?? (section.parentId ? `${section.chapterKey}#${section.parentId}` : null);
  const target = onSection(ref, deleteSection);
  if (target && (await editChapter(target[0], target[1], GONE))) {
    select(fallback && getState().spec.sectionByRef.has(fallback) ? fallback : null);
  }
}

export async function reorderSection(ref: string, direction: 'up' | 'down'): Promise<void> {
  const section = getSection(getState().spec, ref);
  const chapter = section && getState().spec.chapterByKey.get(section.chapterKey);
  if (!section || !chapter || moveSection(chapter, section, direction) === null) return;
  const target = onSection(ref, (c, s) => moveSection(c, s, direction) ?? c.content);
  if (target && (await editChapter(target[0], target[1], GONE))) setState((s) => ({ scrollNonce: s.scrollNonce + 1 }));
}

export async function shiftLevel(ref: string, delta: 1 | -1): Promise<void> {
  const section = getSection(getState().spec, ref);
  const chapter = section && getState().spec.chapterByKey.get(section.chapterKey);
  if (!section || !chapter) return;
  if (shiftSectionLevel(chapter, section, delta) === null) {
    notify('info', delta === 1 ? 'A subsection is already at the deepest heading level.' : 'This is already a top-level heading.');
    return;
  }
  const target = onSection(ref, (c, s) => shiftSectionLevel(c, s, delta) ?? c.content);
  if (target) await editChapter(target[0], target[1], GONE);
}

/**
 * Moves a section, with its subsections, in front of another section of the same chapter, after it,
 * or into it as its last subsection. Both are found again by id on the text the move is applied to,
 * so a chapter that changed on disk in the meantime is moved as it now is, or not at all. The moved
 * section stays selected. Returns whether the chapter changed.
 */
export async function dropSection(ref: string, targetRef: string, placement: Placement): Promise<boolean> {
  const from = splitRef(ref);
  const to = splitRef(targetRef);
  if (!from.sectionId || !to.sectionId || from.chapterKey !== to.chapterKey) return false;

  let headingLine = -1;
  let refusal: Refusal | null = null;
  const ok = await editChapter(
    from.chapterKey,
    (chapter) => {
      const section = sectionInChapter(chapter, from.sectionId!);
      const target = sectionInChapter(chapter, to.sectionId!);
      if (!section || !target) return null;
      const result = relocateSection(chapter, section, target, placement);
      if ('refused' in result) {
        refusal = result.refused;
        return chapter.content;
      }
      refusal = null;
      headingLine = result.headingLine;
      return result.content;
    },
    GONE
  );
  if (refusal && refusal !== 'same-place') notify('info', REFUSAL_TEXT[refusal]);
  if (!ok || headingLine < 0) return false;

  const landed = getState().spec.chapterByKey.get(from.chapterKey)?.sections.find((s) => s.headingLine === headingLine);
  if (landed) select(landed.ref);
  setState((s) => ({ scrollNonce: s.scrollNonce + 1 }));
  return true;
}

export function openRawChapter(key: string | null): void {
  setState({ rawChapterKey: key, editingRef: null });
}

/** Saves a chapter edited as raw text. Refused if the file changed on disk since the editor opened. */
export async function saveRawChapter(key: string, baseHash: string, content: string): Promise<boolean> {
  const ok = await editChapter(
    key,
    (chapter) => (chapter.hash === baseHash || chapter.content === content ? content : null),
    'This chapter changed on disk while you were editing. Your text is still in the editor; copy it, cancel, and edit again.'
  );
  if (ok && getState().rawChapterKey === key) setState({ rawChapterKey: null });
  return ok;
}

// ───────────────────────────── Undo and redo ─────────────────────────────

const STALE_UNDO = 'That chapter has changed since, so the edit was not undone. Nothing was overwritten.';
const STALE_REDO = 'That chapter has changed since, so the edit was not redone. Nothing was overwritten.';

/** Undo and redo take turns, so a held Cmd+Z undoes one edit after another, never two at once. */
let historyTurns: Promise<unknown> = Promise.resolve();
/** Undos and redos asked for, and finished. While some are unfinished, a new edit waits for them. */
let historyAsked = 0;
let historyDone = 0;
/** Edits asked for while an undo or redo was unfinished, in the order they were asked, each with how many it waits for. */
const waitingEdits: Array<{ waitFor: number; admit: () => void }> = [];

function takeHistoryTurn(step: () => Promise<boolean>): Promise<boolean> {
  historyAsked += 1;
  const next = historyTurns.then(step).finally(() => {
    historyDone += 1;
    // Synchronously, before `next` settles and its callers resume.
    while (waitingEdits.length > 0 && waitingEdits[0].waitFor <= historyDone) waitingEdits.shift()!.admit();
  });
  historyTurns = next.catch(() => undefined);
  return next;
}

/** Waits until every chapter edit asked for so far has landed, so that undo sees all of them. */
async function settleChapterEdits(): Promise<void> {
  await Promise.all([...chapterQueues.values()].map((tail) => tail.catch(() => undefined)));
}

/**
 * Writes `to` over a chapter whose text is `from`, and nothing else. A chapter that has changed since
 * (or is gone) is left alone and the author is told: that entry can never apply again. A write that
 * failed for another reason (the server unreachable) has been reported already and changed nothing,
 * so the entry is still good. Undo and redo are not recorded themselves.
 */
async function moveEntry(entry: HistoryEntry, from: string, to: string, stale: string): Promise<'done' | 'stale' | 'failed'> {
  if (!getState().spec.chapterByKey.has(entry.key)) {
    notify('error', stale);
    return 'stale';
  }
  let refused = false;
  const ok = await editChapter(
    entry.key,
    (chapter) => {
      if (chapter.content === from) return to;
      refused = true;
      return null;
    },
    stale,
    { history: false }
  );
  if (ok) return 'done';
  if (refused || !getState().spec.chapterByKey.has(entry.key)) return 'stale';
  return 'failed';
}

/** Brings the document back to a section, if it still exists, and scrolls to it. */
function revealSection(ref: string | null): void {
  if (ref && getState().spec.sectionByRef.has(ref)) select(ref);
  setState((s) => ({ scrollNonce: s.scrollNonce + 1 }));
}

/**
 * Undoes the latest edit to a chapter and selects the section that was selected when it was made.
 * An edit that cannot be undone (the chapter changed since) is dropped and the author is told; nothing
 * is overwritten. Returns whether the edit was undone.
 */
export function undo(): Promise<boolean> {
  return takeHistoryTurn(async () => {
    await settleChapterEdits();
    const entry = takeUndo();
    if (!entry) return false;
    const selectedAfter = entry.selectedAfter;
    entry.selectedAfter = getState().selectedRef;
    const outcome = await moveEntry(entry, entry.after, entry.before, STALE_UNDO);
    if (outcome === 'failed') {
      entry.selectedAfter = selectedAfter;
      pushUndo(entry);
    }
    if (outcome !== 'done') return false;
    pushRedo(entry);
    revealSection(entry.selectedBefore);
    return true;
  });
}

/**
 * Re-applies the latest undone edit and returns to the section the reader was on when they undid it.
 * Mirrors undo: the chapter must still hold the text the edit left it at, or the redo is dropped.
 */
export function redo(): Promise<boolean> {
  return takeHistoryTurn(async () => {
    await settleChapterEdits();
    const entry = takeRedo();
    if (!entry) return false;
    const outcome = await moveEntry(entry, entry.before, entry.after, STALE_REDO);
    if (outcome === 'failed') pushRedo(entry);
    if (outcome !== 'done') return false;
    pushUndo(entry);
    revealSection(entry.selectedAfter);
    return true;
  });
}

// ───────────────────────────── Chapters ─────────────────────────────

/** `03-run-engine.md` for the next free number, matching how the existing chapters are numbered. */
export function suggestChapterPath(title: string): string {
  const { spec } = getState();
  const numbers = spec.chapters
    .filter((c) => !c.key.includes('/'))
    .map((c) => /^(\d+)/.exec(c.key))
    .filter((m): m is RegExpExecArray => m !== null);
  const numbered = numbers.length > 0 || spec.chapters.length === 0;
  const width = numbers.length > 0 ? Math.max(...numbers.map((m) => m[1].length)) : 2;
  const next = numbers.length > 0 ? Math.max(...numbers.map((m) => Number(m[1]))) + 1 : 0;
  return `${numbered ? `${String(next).padStart(width, '0')}-` : ''}${slugify(title)}.md`;
}

/** Creates a chapter file. `content` defaults to a single heading carrying the title. */
export async function createChapter(title: string, content?: string): Promise<boolean> {
  const clean = title.trim();
  if (!clean) return false;
  const path = suggestChapterPath(clean);
  try {
    const { file } = await api.writeFile({ path, content: content ?? newChapterContent(clean), baseHash: null });
    applyFiles([file], []);
    const first = getState().spec.chapterByKey.get(chapterKeyOf(path))?.sections[0];
    if (first) select(first.ref, { scroll: true });
    return true;
  } catch (error) {
    reportError(error, 'The chapter could not be created');
    return false;
  }
}

/** Brings the document left in this browser by the first version of Sakuban into the workspace as a chapter. */
export async function importLegacy(): Promise<boolean> {
  const doc = pendingLegacy(localStorage);
  if (!doc) return false;
  if (!(await createChapter(doc.title, legacyToMarkdown(doc)))) return false;
  dismissLegacy();
  return true;
}

/** Stops offering the old document. It stays in the browser's storage untouched. */
export function dismissLegacy(): void {
  try {
    localStorage.setItem(LEGACY_HANDLED_KEY, new Date().toISOString());
  } catch {
    // Storage unavailable: nothing to remember.
  }
}

export async function renameChapter(key: string, newPath: string): Promise<void> {
  const chapter = getState().spec.chapterByKey.get(key);
  if (!chapter) return;
  let target = newPath.trim();
  if (!target) return;
  if (!/\.md$/i.test(target)) target += '.md';
  if (target === chapter.path) return;
  const { selectedRef } = getState();
  try {
    const { file, rewritten, skipped } = await api.renameFile(chapter.path, target);
    applyFiles([file, ...rewritten], [chapter.path]);
    if (skipped.length > 0) {
      notify('error', `Links to the old name were left in ${skipped.join(', ')}, which changed on disk meanwhile. Update them by hand.`);
    }
    // Follow the selection to the chapter's new key, and pick up the refs the server rewrote in run records.
    if (selectedRef?.startsWith(`${key}#`)) {
      const moved = `${chapterKeyOf(file.path)}${selectedRef.slice(key.length)}`;
      if (getState().spec.sectionByRef.has(moved)) select(moved);
    }
    void loadRunsAndAgents();
  } catch (error) {
    reportError(error, 'The chapter could not be renamed');
  }
}

/**
 * Puts a question about removing text from a chapter, and takes yes for an answer only if the
 * chapter is still the text the reader was asked about. The question stays open as long as the
 * reader likes, and an editor, an agent or git may write the file meanwhile: a yes must not reach
 * text nobody was shown.
 */
export async function askAboutChapter(key: string, ask: () => Promise<boolean>): Promise<boolean> {
  const shown = getState().spec.chapterByKey.get(key);
  if (!(await ask())) return false;
  if (!shown) return true;
  if (getState().spec.chapterByKey.get(key)?.hash === shown.hash) return true;
  notify('info', `${shown.path} changed while the question was open, so nothing was removed. Look at it again, and ask again if you still mean it.`);
  return false;
}

export async function deleteChapter(key: string): Promise<void> {
  const chapter = getState().spec.chapterByKey.get(key);
  if (!chapter) return;
  try {
    await api.deleteFile(chapter.path, chapter.hash);
    applyFiles([], [chapter.path]);
  } catch (error) {
    reportError(error, 'The chapter could not be deleted');
  }
}

// ───────────────────────────── Runs ─────────────────────────────

export async function startRuns(ref: string, scope: RunScope, targets: RunTarget[]): Promise<boolean> {
  if (!getState().spec.sectionByRef.has(ref) || targets.length === 0) return false;
  // Make the id explicit first, so the run keeps pointing here after a later rename.
  if (!(await ensureMarker(ref))) return false;
  const expectedRevision = compileContext(getState().spec, ref, scope)?.revision ?? null;
  try {
    const { runs } = await api.startRuns({ sectionRef: ref, scope, targets, expectedRevision });
    setState((s) => {
      const known = new Set(s.runs.map((r) => r.id));
      return { runs: [...runs.filter((r) => !known.has(r.id)), ...s.runs] };
    });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      notify('error', 'The specification changed on disk just as the run was starting, so nothing was started. Check the text and run again.');
      void loadWorkspace();
    } else {
      reportError(error, 'The run could not be started');
    }
    return false;
  }
}

/** Carries a finished run on, in its own worktree and session, with only what changed in the specification as input. */
export async function continueRun(id: string): Promise<void> {
  try {
    const { run } = await api.continueRun(id);
    setState((s) => ({ runs: s.runs.some((r) => r.id === run.id) ? s.runs : [run, ...s.runs], openRunId: run.id }));
  } catch (error) {
    reportError(error, 'The run could not be continued');
  }
}

export async function resumeRun(id: string): Promise<void> {
  try {
    const { run } = await api.resumeRun(id);
    setState((s) => ({ runs: s.runs.some((r) => r.id === run.id) ? s.runs : [run, ...s.runs], openRunId: run.id }));
  } catch (error) {
    reportError(error, 'The run could not be resumed');
  }
}

/**
 * Brings an ended isolated run's work out again, after an earlier attempt failed. Answers whether it
 * came out; either way the answer is the run's new state, with its agent's ending or the reason.
 */
export async function bringOutAgain(id: string): Promise<boolean> {
  try {
    const run = await api.bringOutRun(id);
    setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? run : r)) }));
    return run.endReason !== 'bring-out-failed';
  } catch (error) {
    reportError(error, 'The work could not be brought out');
    return false;
  }
}

export async function setVerdict(id: string, verdict: RunVerdict | null): Promise<void> {
  try {
    const run = await api.setVerdict(id, verdict);
    setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? run : r)) }));
  } catch (error) {
    reportError(error, 'The verdict could not be saved');
  }
}

/** Applies a run's code to the author's checkout and stages it. Nothing is changed unless all of it applies. */
export async function applyRunCode(id: string): Promise<boolean> {
  try {
    const { run, files, branch } = await api.applyRun(id);
    setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? run : r)) }));
    notify('info', `${files} changed file${files === 1 ? '' : 's'} applied to ${branch ?? 'your checkout'} and staged. Review them with git before you commit.`);
    return true;
  } catch (error) {
    reportError(error, 'The run’s code could not be applied');
    return false;
  }
}

const PROPOSAL_STALE = 'The text this proposal applies to has changed, so it was not applied. The proposal now shows the difference from the new text.';

/** True when every section of `before` is still in `after`, in order and at its level. */
function keepsSections(before: Chapter, after: Chapter): boolean {
  let kept = 0;
  for (const section of after.sections) {
    const wanted = before.sections[kept];
    if (wanted && section.id === wanted.id && section.level === wanted.level) kept++;
  }
  return kept === before.sections.length;
}

/**
 * Writes one proposal into the author's document, whoever proposed it. The author's text is replaced
 * only while it is still what the proposal was shown against; a document that already matches is
 * left as it is and counts as done.
 */
export async function applyProposal(proposal: Proposal): Promise<boolean> {
  const key = chapterKeyOf(proposal.path);
  const ref = `${key}#${proposal.sectionId ?? ''}`;
  // An edit that is refused hands the chapter back unchanged, which the write below counts as done.
  let refused = false;
  const swallows = () => {
    refused = true;
    notify('error', 'Accepting this would swallow or change other sections, usually because of a code fence that is not closed. Edit it in by hand instead.');
  };
  let ok = false;
  try {
    if (proposal.kind === 'change') {
      const target = onSection(ref, (chapter, section) => {
        if (sectionSource(chapter, section) !== proposal.current) return null;
        const content = replaceSectionSource(chapter, section, proposal.proposed);
        if (structuralDamage(chapter, parseChapter({ path: chapter.path, content }), section.id).length > 0) {
          swallows();
          return chapter.content;
        }
        return content;
      });
      ok = target ? await editChapter(target[0], target[1], PROPOSAL_STALE) : false;
    } else if (proposal.kind === 'add') {
      ok = await editChapter(
        key,
        (chapter) => {
          const before = proposal.beforeId ? (sectionInChapter(chapter, proposal.beforeId) ?? null) : null;
          const content = insertSource(chapter, before, proposal.insert ?? proposal.proposed);
          if (!keepsSections(chapter, parseChapter({ path: chapter.path, content }))) {
            swallows();
            return chapter.content;
          }
          return content;
        },
        PROPOSAL_STALE
      );
    } else if (proposal.kind === 'remove') {
      // The removal is checked against the text the author saw, as a change is: the chapter may have moved on while the write waited
      // in its queue or after a conflict, and what it now holds must not be deleted.
      const target = onSection(ref, (chapter, section) => (subtreeSource(chapter, section) === proposal.current ? deleteSection(chapter, section) : null));
      ok = target ? await editChapter(target[0], target[1], PROPOSAL_STALE) : false;
    } else if (proposal.kind === 'new-chapter') {
      const { file } = await api.writeFile({ path: proposal.path, content: proposal.insert ?? proposal.proposed, baseHash: null });
      applyFiles([file], []);
      ok = true;
    } else {
      const chapter = getState().spec.chapterByKey.get(key);
      if (chapter && chapter.content === proposal.current) {
        await api.deleteFile(chapter.path, chapter.hash);
        applyFiles([], [chapter.path]);
        ok = true;
      } else {
        notify('error', PROPOSAL_STALE);
      }
    }
  } catch (error) {
    reportError(error, 'The proposal could not be applied');
    return false;
  }
  if (!ok || refused) return false;
  return true;
}

/** Writes one proposal of a run into the specification and records it as accepted on the run. */
export async function acceptProposal(runId: string, proposal: Proposal): Promise<boolean> {
  if (!(await applyProposal(proposal))) return false;
  await decideProposal(runId, proposal.key, 'accepted');
  return true;
}

/** Writes one proposal of a branch into the specification and records it as accepted for that branch. */
export async function acceptBranchProposal(branch: string, proposal: Proposal): Promise<boolean> {
  if (!(await applyProposal(proposal))) return false;
  return decideBranchProposal(branch, proposal.key, 'accepted');
}

/** Records what the author decided about a branch's proposal; null forgets the decision. */
export async function decideBranchProposal(branch: string, key: string, decision: ProposalDecision | null): Promise<boolean> {
  try {
    await api.decideBranchProposal(branch, key, decision);
    return true;
  } catch (error) {
    reportError(error, 'The decision could not be saved');
    return false;
  }
}

/** Records what the author decided about a run's proposal; null forgets the decision. */
export async function decideProposal(runId: string, key: string, decision: ProposalDecision | null): Promise<void> {
  try {
    const run = await api.decideProposal(runId, key, decision);
    setState((s) => ({ runs: s.runs.map((r) => (r.id === runId ? run : r)) }));
  } catch (error) {
    reportError(error, 'The decision could not be saved');
  }
}

export async function cancelRun(id: string): Promise<void> {
  try {
    await api.cancelRun(id);
  } catch (error) {
    reportError(error, 'The run could not be cancelled');
  }
}

export async function removeRunWorktree(id: string): Promise<void> {
  try {
    const run = await api.removeWorktree(id);
    setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? run : r)) }));
  } catch (error) {
    reportError(error, 'The worktree could not be removed');
  }
}

export async function deleteRun(id: string): Promise<void> {
  try {
    await api.deleteRun(id);
    forgetRun(id);
  } catch (error) {
    reportError(error, 'The run could not be deleted');
  }
}

export function openRun(id: string | null): void {
  if (id === null) {
    setState({ openRunId: null });
    return;
  }
  const { runs, spec } = getState();
  const run = runs.find((r) => r.id === id);
  if (!run) return;
  const exists = spec.sectionByRef.has(run.sectionRef);
  setState((s) => ({
    view: 'document',
    selectedRef: exists ? run.sectionRef : s.selectedRef,
    scrollNonce: exists && s.selectedRef !== run.sectionRef ? s.scrollNonce + 1 : s.scrollNonce,
    compareIds: exists && s.selectedRef !== run.sectionRef ? [] : s.compareIds,
    marginOpen: true,
    marginTab: 'runs',
    openRunId: id,
  }));
  writeHash();
}

export async function checkpoint(message: string): Promise<boolean> {
  try {
    const { git } = await api.checkpoint(message);
    setState({ git });
    return true;
  } catch (error) {
    reportError(error, 'The checkpoint could not be made');
    return false;
  }
}
