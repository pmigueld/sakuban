import { isActive } from '../lib/runs';
import { createActor, fromCallback, fromPromise, waitFor } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import { ApiError, api, subscribeToServer } from '../api/client';
import {
  Chapter,
  HeadingDepthError,
  IncomingListing,
  InsertOptions,
  MergeChoice,
  NavDirection,
  Placement,
  Proposal,
  ProposalDecision,
  Run,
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
  keepsItsSections,
  merge,
  resolveMerge,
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
import { SectionDraft, draftSource, firstChapterSource, openSection, titleText } from '../lib/sectionDraft';
import { Destination, EditSessionActor, SaveOutcome, editSessionMachine, hasUnsavedText } from './editSessionMachine';
import { sessionMachine, type SessionEvent } from './sessionMachine';
import { afterHistoryTurns, clearHistory, pushRedo, pushUndo, recordEdit, takeHistoryTurn, takeRedo, takeUndo } from './history';
import type { HistoryEntry } from './history';
import { EditSession, Layout, MarginTab, View, getState, setFiles, setState } from './store';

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

async function attempt<T>(fallback: string, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    reportError(error, fallback);
    return null;
  }
}

async function changeRun(id: string, change: () => Promise<Run>, fallback: string): Promise<Run | null> {
  const run = await attempt(fallback, change);
  if (run) setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? run : r)) }));
  return run;
}

async function startRun(id: string, start: () => Promise<Run>, fallback: string): Promise<void> {
  const run = await attempt(fallback, start);
  if (run) setState((s) => ({ runs: s.runs.some((r) => r.id === run.id) ? s.runs : [run, ...s.runs], openRunId: run.id }));
}

interface SectionRename {
  content: string;
  refs: Map<string, string>;
}

const pendingRenames = new Map<string, SectionRename>();

function applyFiles(changed: SpecFileData[], removed: string[]): void {
  const state = getState();
  const byPath = new Map(state.files.map((f) => [f.path, f]));
  const renamedRefs = new Map<string, string>();
  let dirty = false;
  for (const path of removed) dirty = byPath.delete(path) || dirty;
  for (const file of changed) {
    if (byPath.get(file.path)?.hash === file.hash) continue;
    byPath.set(file.path, file);
    const rename = pendingRenames.get(file.path);
    if (rename?.content === file.content) {
      for (const [from, to] of rename.refs) renamedRefs.set(from, to);
    }
    dirty = true;
  }
  if (!dirty) return;
  setFiles([...byPath.values()], renamedRefs);
  if (state.selectedRef && renamedRefs.has(state.selectedRef)) writeHash();
  closeOrphanedEditing();
}

const ORPHANED: Record<EditSession['what'], string> = {
  firstCard: 'A chapter appeared in the folder while you were writing the first one, so what you typed was not saved.',
  chapter: 'The chapter you were editing is no longer in the folder, so what you typed was not saved.',
  section: 'The section you were editing is no longer in the file, so what you typed was not saved.',
};

function closeOrphanedEditing(): void {
  const { editSession, editingRef, rawChapterKey, spec } = getState();
  if (!editSession) return;
  const snapshot = editSession.actor.getSnapshot();
  const saving = snapshot.matches('saving');
  const orphaned = {
    firstCard: spec.chapters.length > 0 && !saving,
    chapter: rawChapterKey === null,
    section: editingRef === null,
  }[editSession.what];
  if (!orphaned) return;
  if (hasUnsavedText(snapshot) && !saving) notify('error', ORPHANED[editSession.what]);
  editSession.actor.send({ type: 'CLOSE' });
}

export function handleServerEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'hello':
      break;
    case 'files':
    case 'git':
      if (event.type === 'files') applyFiles(event.changed, event.removed);
      setState({ git: event.git, runsAvailable: event.runs ?? getState().runsAvailable });
      break;
    case 'run':
      setState((s) => {
        const exists = s.runs.some((r) => r.id === event.run.id);
        const liveEvents = { ...s.liveEvents };
        if (!isActive(event.run)) delete liveEvents[event.run.id];
        return { liveEvents, runs: exists ? s.runs.map((r) => (r.id === event.run.id ? event.run : r)) : [event.run, ...s.runs] };
      });
      break;
    case 'run-removed':
      forgetRun(event.id);
      break;
    case 'run-event': {
      const { liveEvents, runs } = getState();
      const run = runs.find((candidate) => candidate.id === event.runId);
      if (run && !isActive(run)) break;
      const existing = liveEvents[event.runId] ?? [];
      if (existing.length && existing[existing.length - 1].seq >= event.event.seq) break;
      existing.push(event.event);
      setState({ liveEvents: { ...liveEvents, [event.runId]: existing } });
      break;
    }
    case 'incoming':
      void loadIncoming();
      break;
    case 'incoming-lost':
      notify(
        'error',
        `A program changed ${event.path} while Sakuban saved, and the queue could not keep it: ${event.reason}${event.rescuedPath ? ` Its text is in ${event.rescuedPath}.` : ''}`
      );
      break;
  }
}

function applyIncoming(listing: IncomingListing): void {
  setState({ incoming: listing.entries, incomingDecisions: listing.decisions });
}

export async function loadIncoming(): Promise<void> {
  try {
    applyIncoming(await api.incoming());
  } catch {}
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
      if (first) clearHistory();
      const files = new Map(snapshot.files.map((f) => [f.path, f]));
      let git = snapshot.git;
      let runsAvailable = snapshot.runs;
      for (const event of replay) {
        if (event.type === 'files') {
          for (const path of event.removed) files.delete(path);
          for (const changed of event.changed) files.set(changed.path, changed);
        }
        if (event.type === 'files' || event.type === 'git') {
          git = event.git;
          runsAvailable = event.runs ?? runsAvailable;
        }
      }
      applyFiles([...files.values()], getState().files.map((f) => f.path).filter((path) => !files.has(path)));
      setState({
        phase: 'ready',
        error: null,
        info: { name: snapshot.name, root: snapshot.root, specDir: snapshot.specDir },
        git,
        runsAvailable,
        runMode: snapshot.runMode,
        ...(first && files.size === 0 ? { contentsOpen: false, marginOpen: false } : {}),
      });
      if (first) restoreFromHash();
      void loadIncoming();
    },
    applyRuns: (_args, { runs, replay }) => {
      setState((s) => ({ runs, runsRead: s.runsRead + 1, runRecord: { status: 'read' } }));
      for (const event of replay) {
        if (event.type === 'run' || event.type === 'run-removed') handleServerEvent(event);
      }
      setState((s) => {
        const known = new Set(s.runs.map((r) => r.id));
        const active = new Set(s.runs.filter(isActive).map((r) => r.id));
        return {
          liveEvents: Object.fromEntries(Object.entries(s.liveEvents).filter(([id]) => active.has(id))),
          openRunId: s.openRunId !== null && known.has(s.openRunId) ? s.openRunId : null,
          compareIds: s.compareIds.every((id) => known.has(id)) ? s.compareIds : s.compareIds.filter((id) => known.has(id)),
        };
      });
    },
    runsUnread: (_args, { error }) =>
      setState({ runRecord: { status: 'unread', reason: error instanceof Error && error.message ? error.message : 'The server did not answer.' } }),
    discoveringAgents: () => setState((s) => (s.agentDiscovery.status === 'ready' ? {} : { agentDiscovery: { status: 'loading' } })),
    noAgents: () => setState({ agentDiscovery: { status: 'empty' } }),
    agentLookupFailed: (_args, { error }) => {
      const reason = error instanceof Error && error.message ? error.message : 'The agent list could not be read.';
      setState((s) => (s.agentDiscovery.status === 'ready' ? {} : { agentDiscovery: { status: 'failed', reason } }));
    },
    applyAgents: (_args, { agents }) => setState({ agentDiscovery: { status: 'ready', agents } }),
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

export function resetSession(): void {
  sessionActor?.stop();
  sessionActor = null;
}

function ask(event: SessionEvent): Promise<void> {
  const actor = session();
  actor.send(event);
  return waitFor(
    actor,
    (snapshot) =>
      snapshot.matches({ workspace: 'idle' }) || snapshot.matches({ workspace: 'failed' }) || snapshot.matches({ workspace: { ready: 'settled' } })
  ).then(
    () => undefined,
    () => undefined
  );
}

export function loadRunsAndAgents(): Promise<void> {
  return ask({ type: 'SYNC_RUNS' });
}

export function loadWorkspace(): Promise<void> {
  return ask({ type: 'LOAD' });
}

export function connect(): () => void {
  const actor = session();
  actor.send({ type: 'CONNECT' });
  return () => actor.send({ type: 'DISCONNECT' });
}

function writeHash(): void {
  const { selectedRef } = getState();
  const hash = selectedRef ? `#/s/${selectedRef}` : '#/';
  if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
}

function restoreFromHash(): void {
  let hash = window.location.hash;
  try {
    hash = decodeURIComponent(hash);
  } catch {}
  if (hash.startsWith('#/s/')) {
    const ref = hash.slice(4);
    if (getState().spec.sectionByRef.has(ref)) select(ref, { scroll: true });
  } else if (hash.startsWith('#/ledger')) {
    writeHash();
  }
}

export function select(ref: string | null, options: { scroll?: boolean } = {}): void {
  const { editSession, editingRef } = getState();
  const leaving =
    editSession !== null && { firstCard: ref !== null, chapter: false, section: editingRef !== ref }[editSession.what];
  if (leaving) {
    editSession.actor.send({ type: 'LEAVE', destination: { to: 'section', ref, scroll: options.scroll ?? false } });
    return;
  }
  selectNow(ref, options);
}

function selectNow(ref: string | null, options: { scroll?: boolean } = {}): void {
  setState((s) => ({
    selectedRef: ref,
    view: 'document',
    scrollNonce: options.scroll ? s.scrollNonce + 1 : s.scrollNonce,
    openRunId: ref === s.selectedRef ? s.openRunId : null,
    compareIds: ref === s.selectedRef ? s.compareIds : [],
    editingRef: s.editSession ? s.editingRef : null,
  }));
  writeHash();
}

export function move(direction: NavDirection): void {
  const { spec, selectedRef } = getState();
  const next = navigate(spec, selectedRef, direction);
  if (next) select(next, { scroll: true });
}

export function setView(view: View): void {
  const session = getState().editSession;
  if (view !== 'document' && session) {
    session.actor.send({ type: 'LEAVE', destination: { to: 'view', view } });
    return;
  }
  showView(view);
}

function showView(view: View): void {
  setState({ view });
  writeHash();
}

export function setLayout(layout: Layout): void {
  const session = getState().editSession;
  if (session?.what === 'chapter' && layout !== 'page') {
    session.actor.send({ type: 'LEAVE', destination: { to: 'layout', layout } });
    return;
  }
  showLayout(layout);
}

function showLayout(layout: Layout): void {
  setState((s) => ({ view: 'document', layout, scrollNonce: s.scrollNonce + 1 }));
  try {
    localStorage.setItem('sakuban_layout', layout);
  } catch {}
  writeHash();
}

export function moveInColumn(direction: 'up' | 'down'): void {
  const { spec, selectedRef } = getState();
  const next = columnNeighbor(spec, selectedRef, direction);
  if (next) select(next, { scroll: true });
}

function persistFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {}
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

export function setShortcutSheetOpen(open: boolean): void {
  setState({ shortcutSheetOpen: open });
}

type EditResult = string | SectionRename | null;
type Edit = (chapter: Chapter) => EditResult;

type Recording = { seq: number; selectedBefore: string | null };

type Refuse = (reason: string) => void;

const sayRefusal: Refuse = (reason) => notify('error', reason);

let editsAsked = 0;

async function writeChapterEdit(key: string, edit: Edit, stale: string, recording: Recording | null, refuse: Refuse): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const chapter = getState().spec.chapterByKey.get(key);
    if (!chapter) return false;
    const result = edit(chapter);
    if (result === null) {
      refuse(stale);
      return false;
    }
    const rename = typeof result === 'string' ? null : result;
    const content = typeof result === 'string' ? result : result.content;
    if (content === chapter.content) return true;

    if (rename) pendingRenames.set(chapter.path, rename);
    else applyFiles([{ path: chapter.path, content, hash: hashText(content), mtimeMs: Date.now() }], []);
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
      if (!rename) applyFiles([{ path: chapter.path, content: chapter.content, hash: chapter.hash, mtimeMs: Date.now() }], []);
      refuse(error instanceof Error && error.message ? error.message : 'The chapter could not be saved');
      return false;
    } finally {
      if (rename) pendingRenames.delete(chapter.path);
    }
  }
  refuse('The chapter kept changing on disk while saving. Nothing was overwritten; try again in a moment.');
  return false;
}

const chapterQueues = new Map<string, Promise<unknown>>();

function editChapter(key: string, edit: Edit, stale: string, options: { history?: boolean; refuse?: Refuse } = {}): Promise<boolean> {
  const refuse = options.refuse ?? sayRefusal;
  const recording: Recording | null = options.history === false ? null : { seq: ++editsAsked, selectedBefore: getState().selectedRef };
  const queued = () => queueChapterEdit(key, edit, stale, recording, refuse);
  return recording ? afterHistoryTurns(queued) : queued();
}

function queueChapterEdit(key: string, edit: Edit, stale: string, recording: Recording | null, refuse: Refuse): Promise<boolean> {
  const previous = chapterQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => writeChapterEdit(key, edit, stale, recording, refuse));
  const tail = next.catch(() => undefined);
  chapterQueues.set(key, tail);
  void tail.then(() => {
    if (chapterQueues.get(key) === tail) chapterQueues.delete(key);
  });
  return next;
}

function onSection(ref: string, apply: (chapter: Chapter, section: Section) => EditResult): [key: string, edit: Edit] | null {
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

function depart(destination: Destination | null): void {
  if (!destination) return;
  if (destination.to === 'section') selectNow(destination.ref, { scroll: destination.scroll });
  else if (destination.to === 'edit') startEditing(destination.ref);
  else if (destination.to === 'chapter') openRawChapter(destination.key);
  else if (destination.to === 'view') showView(destination.view);
  else if (destination.to === 'layout') showLayout(destination.layout);
  else if (destination.to === 'run') showRun(destination.id);
}

type Opening =
  | { what: 'section'; ref: string }
  | { what: 'firstCard' }
  | { what: 'chapter'; key: string; baseHash: string };

function openEditing(opening: Opening, draft: SectionDraft, save: (draft: SectionDraft) => Promise<SaveOutcome>): void {
  const logic = editSessionMachine.provide({
    actors: { save: fromPromise<SaveOutcome, SectionDraft>(({ input }) => save(input)) },
    actions: {
      ended: () =>
        setState((s) => (s.editSession?.actor === actor ? { editSession: null, editingRef: null, rawChapterKey: null } : {})),
      depart: (_args, { destination }) => depart(destination),
    },
  });
  const actor: EditSessionActor = createActor(
    opening.what === 'chapter' ? logic.provide({ guards: { untitled: () => false } }) : logic,
    { input: draft }
  );
  if (opening.what === 'section') {
    setState({ editSession: { what: 'section', actor }, editingRef: opening.ref, selectedRef: opening.ref, rawChapterKey: null });
    writeHash();
  } else if (opening.what === 'chapter') {
    setState({ editSession: { what: 'chapter', baseHash: opening.baseHash, actor }, editingRef: null, rawChapterKey: opening.key });
  } else {
    setState({ editSession: { what: 'firstCard', actor }, editingRef: null });
  }
  actor.start();
}

export function startEditing(ref: string): void {
  const { editSession, editingRef, spec } = getState();
  if (editSession) {
    if (editSession.what !== 'section' || editingRef !== ref) editSession.actor.send({ type: 'LEAVE', destination: { to: 'edit', ref } });
    return;
  }
  const section = spec.sectionByRef.get(ref);
  const chapter = section && spec.chapterByKey.get(section.chapterKey);
  if (!section || !chapter) return;
  const base = sectionSource(chapter, section);
  const opened = openSection(base);
  openEditing({ what: 'section', ref }, opened.draft, (draft) =>
    saveSectionSource(getState().editingRef ?? ref, base, draftSource(opened, draft))
  );
}

export function openFirstCard(): void {
  const { editSession, spec } = getState();
  if (editSession || spec.chapters.length > 0) return;
  openEditing({ what: 'firstCard' }, { title: '', body: '' }, (draft) => writeChapter(draft.title, firstChapterSource(draft)));
}

export function settleEditing(): Promise<boolean> {
  const session = getState().editSession;
  if (!session) return Promise.resolve(true);
  session.actor.send({ type: 'LEAVE', destination: { to: 'rest' } });
  return waitFor(session.actor, (snapshot) => !snapshot.matches('saving')).then((snapshot) => snapshot.matches('closed'));
}

const CHANGED_MEANWHILE = 'This section changed on disk while you were editing. Copy what you wrote, discard, and edit again.';

export async function saveSectionSource(ref: string, baseSource: string, source: string): Promise<SaveOutcome> {
  const firstLine = source.split(/\r?\n/).find((line) => line.trim() !== '');
  if (firstLine === undefined) return { saved: false, reason: 'A section needs its heading. To remove the section, use Delete.' };
  if (!parseHeadingLine(firstLine)) return { saved: false, reason: 'A section needs a heading on its first line.' };

  let swallowed: string[] = [];
  const target = onSection(ref, (chapter, section) => {
    if (sectionSource(chapter, section) !== baseSource) return null;
    const content = replaceSectionSource(chapter, section, source);
    const next = parseChapter({ path: chapter.path, content });
    swallowed = structuralDamage(chapter, next, section.id);
    if (swallowed.length > 0) return chapter.content;

    const index = chapter.sections.indexOf(section);
    const renamed = next.sections[index];
    if (!renamed || renamed.ref === ref) return content;
    const refs = new Map([[ref, renamed.ref]]);
    const added = next.sections.length - chapter.sections.length;
    for (let i = index + 1; i < chapter.sections.length; i++) {
      const from = chapter.sections[i].ref;
      const to = next.sections[i + added].ref;
      if (from !== to) refs.set(from, to);
    }
    return { content, refs };
  });
  if (!target) return { saved: false, reason: GONE };

  let reason: string | null = null;
  const ok = await editChapter(target[0], target[1], CHANGED_MEANWHILE, {
    refuse: (said) => {
      reason = said;
    },
  });
  if (swallowed.length > 0) {
    const names = swallowed.slice(0, 3).join(', ') + (swallowed.length > 3 ? ` and ${swallowed.length - 3} more` : '');
    return { saved: false, reason: `This edit would swallow the sections after it (${names}). Check for a code fence or comment that is not closed.` };
  }
  return ok ? { saved: true } : { saved: false, reason };
}

export async function setStatus(ref: string, status: SectionStatus | null): Promise<void> {
  const target = onSection(ref, (chapter, section) => setSectionStatus(chapter, section, status));
  if (target) await editChapter(target[0], target[1], GONE);
}

export async function ensureMarker(ref: string): Promise<boolean> {
  const target = onSection(ref, ensureSectionMarker);
  return target ? editChapter(target[0], target[1], GONE) : false;
}

export function addSection(ref: string, asChild: boolean): Promise<void> {
  return insertAndEdit(ref, (section) => ({ after: section, asChild }));
}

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
  if (!target) return;
  try {
    if (!(await editChapter(target[0], target[1], GONE))) return;
  } catch (error) {
    if (!(error instanceof HeadingDepthError)) throw error;
    notify('info', error.message);
    return;
  }
  const created = getState().spec.chapterByKey.get(target[0])?.sections.find((s) => s.headingLine === headingLine);
  if (created) {
    select(created.ref, { scroll: true });
    startEditing(created.ref);
  }
}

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
  let swallows = false;
  const target = onSection(ref, (c, s) => {
    const moved = moveSection(c, s, direction) ?? c.content;
    swallows = !keepsItsSections(c, moved);
    return swallows ? c.content : moved;
  });
  if (!target || !(await editChapter(target[0], target[1], GONE))) return;
  if (swallows) notify('info', REFUSAL_TEXT.unsafe);
  else setState((s) => ({ scrollNonce: s.scrollNonce + 1 }));
}

export async function shiftLevel(ref: string, delta: 1 | -1): Promise<void> {
  const section = getSection(getState().spec, ref);
  const chapter = section && getState().spec.chapterByKey.get(section.chapterKey);
  if (!section || !chapter) return;
  if (shiftSectionLevel(chapter, section, delta) === null) {
    notify('info', delta === 1 ? 'A subsection is already at the deepest heading level.' : 'This is already a top-level heading.');
    return;
  }
  let swallows = false;
  const target = onSection(ref, (c, s) => {
    const shifted = shiftSectionLevel(c, s, delta) ?? c.content;
    swallows = !keepsItsSections(c, shifted);
    return swallows ? c.content : shifted;
  });
  if (target && (await editChapter(target[0], target[1], GONE)) && swallows) notify('info', REFUSAL_TEXT.unsafe);
}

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
  const { editSession, rawChapterKey, spec } = getState();
  if (editSession) {
    const open = editSession.what === 'chapter';
    if (key === null && open) editSession.actor.send({ type: 'LEAVE', destination: { to: 'rest' } });
    else if (key !== null && !(open && rawChapterKey === key)) editSession.actor.send({ type: 'LEAVE', destination: { to: 'chapter', key } });
    return;
  }
  const chapter = key === null ? undefined : spec.chapterByKey.get(key);
  if (!chapter) return;
  if (getState().layout !== 'page') showLayout('page');
  const first = chapter.sections[0];
  if (first && !getState().selectedRef?.startsWith(`${chapter.key}#`)) selectNow(first.ref, { scroll: true });
  const baseHash = chapter.hash;
  openEditing({ what: 'chapter', key: chapter.key, baseHash }, { title: '', body: chapter.content }, (draft) =>
    saveRawChapter(chapter.key, baseHash, draft.body)
  );
}

const CHAPTER_CHANGED_MEANWHILE = 'This chapter changed on disk while you were editing. Copy what you wrote, discard, and edit again.';

async function saveRawChapter(key: string, baseHash: string, content: string): Promise<SaveOutcome> {
  let reason: string | null = null;
  const ok = await editChapter(key, (chapter) => (chapter.hash === baseHash || chapter.content === content ? content : null), CHAPTER_CHANGED_MEANWHILE, {
    refuse: (said) => {
      reason = said;
    },
  });
  return ok ? { saved: true } : { saved: false, reason };
}

const STALE_UNDO = 'That chapter has changed since, so the edit was not undone. Nothing was overwritten.';
const STALE_REDO = 'That chapter has changed since, so the edit was not redone. Nothing was overwritten.';

async function settleChapterEdits(): Promise<void> {
  await Promise.all([...chapterQueues.values()].map((tail) => tail.catch(() => undefined)));
}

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

function revealSection(ref: string | null): void {
  if (ref && getState().spec.sectionByRef.has(ref)) select(ref);
  setState((s) => ({ scrollNonce: s.scrollNonce + 1 }));
}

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

async function writeChapter(title: string, content?: string): Promise<SaveOutcome> {
  const clean = titleText(title);
  if (!clean) return { saved: false, reason: null };
  const path = suggestChapterPath(clean);
  try {
    const { file } = await api.writeFile({ path, content: content ?? newChapterContent(clean), baseHash: null });
    applyFiles([file], []);
    const first = getState().spec.chapterByKey.get(chapterKeyOf(path))?.sections[0];
    if (first && getState().editSession?.what === 'firstCard') selectNow(first.ref, { scroll: true });
    else if (first) select(first.ref, { scroll: true });
    return { saved: true };
  } catch (error) {
    return { saved: false, reason: error instanceof Error && error.message ? error.message : 'The chapter could not be created' };
  }
}

export async function createChapter(title: string, content?: string): Promise<boolean> {
  const outcome = await writeChapter(title, content);
  if (!outcome.saved && outcome.reason) notify('error', outcome.reason);
  return outcome.saved;
}

export async function importLegacy(): Promise<boolean> {
  const doc = pendingLegacy(localStorage);
  if (!doc) return false;
  if (!(await createChapter(doc.title, legacyToMarkdown(doc)))) return false;
  dismissLegacy();
  return true;
}

export function dismissLegacy(): void {
  try {
    localStorage.setItem(LEGACY_HANDLED_KEY, new Date().toISOString());
  } catch {}
}

export async function renameChapter(key: string, newPath: string): Promise<void> {
  if (getState().editSession && !(await settleEditing())) return;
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
    if (selectedRef?.startsWith(`${key}#`)) {
      const moved = `${chapterKeyOf(file.path)}${selectedRef.slice(key.length)}`;
      if (getState().spec.sectionByRef.has(moved)) select(moved);
    }
    void loadRunsAndAgents();
  } catch (error) {
    reportError(error, 'The chapter could not be renamed');
  }
}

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
  if (chapter && (await attempt('The chapter could not be deleted', () => api.deleteFile(chapter.path, chapter.hash)))) {
    applyFiles([], [chapter.path]);
  }
}

export async function startRuns(sectionRef: string, scope: RunScope, targets: RunTarget[]): Promise<boolean> {
  const editing = getState().editingRef === sectionRef;
  if (!(await settleEditing())) {
    notify('error', 'The text being edited could not be saved, so no run was started. The editor says why.');
    return false;
  }
  const ref = editing ? (getState().selectedRef ?? sectionRef) : sectionRef;
  if (!getState().spec.sectionByRef.has(ref) || targets.length === 0) return false;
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

export function continueRun(id: string): Promise<void> {
  return startRun(id, () => api.continueRun(id).then((r) => r.run), 'The run could not be continued');
}

export function resumeRun(id: string): Promise<void> {
  return startRun(id, () => api.resumeRun(id).then((r) => r.run), 'The run could not be resumed');
}

export async function bringOutAgain(id: string): Promise<boolean> {
  const run = await changeRun(id, () => api.bringOutRun(id), 'The work could not be brought out');
  return run !== null && run.endReason !== 'bring-out-failed';
}

export async function setVerdict(id: string, verdict: RunVerdict | null): Promise<void> {
  await changeRun(id, () => api.setVerdict(id, verdict), 'The verdict could not be saved');
}

export async function applyRunCode(id: string): Promise<boolean> {
  const applied = await attempt('The run’s code could not be applied', () => api.applyRun(id));
  if (!applied) return false;
  setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? applied.run : r)) }));
  notify('info', `${applied.files} changed file${applied.files === 1 ? '' : 's'} applied to ${applied.branch ?? 'your checkout'} and staged. Review them with git before you commit.`);
  return true;
}

const PROPOSAL_STALE = 'The text this proposal applies to has changed, so it was not applied. The proposal now shows the difference from the new text.';
const PROPOSAL_OVERLAPS = 'Your text and the proposed text change the same lines. Choose what to keep for each overlapping part, then accept again.';
const PROPOSAL_REMOVES_EDITS = 'You changed this text after the change was proposed, so accepting would remove those changes too. Accept only if you mean to lose them.';

export type ProposalApplyOutcome = 'applied' | 'refused' | 'stale';

export interface ProposalApplyOptions {
  choices?: MergeChoice[];
  consentToRemoveEdits?: boolean;
}

function keepsSections(before: Chapter, after: Chapter): boolean {
  let kept = 0;
  for (const section of after.sections) {
    const wanted = before.sections[kept];
    if (wanted && section.id === wanted.id && section.level === wanted.level) kept++;
  }
  return kept === before.sections.length;
}

export async function applyProposalOutcome(proposal: Proposal, options: ProposalApplyOptions = {}): Promise<ProposalApplyOutcome> {
  const key = chapterKeyOf(proposal.path);
  const ref = `${key}#${proposal.sectionId ?? ''}`;
  let stale = false;
  let refused = false;
  const refuse = (reason: string) => {
    if (reason === PROPOSAL_STALE) stale = true;
    else refused = true;
    notify('error', reason);
  };
  const swallows = () => {
    refused = true;
    notify('error', 'Accepting this would swallow or change other sections, usually because of a code fence that is not closed. Edit it in by hand instead.');
  };
  const stop = (reason: string): ProposalApplyOutcome => {
    notify('error', reason);
    return 'refused';
  };
  let ok = false;
  try {
    if (proposal.kind === 'change') {
      const target = onSection(ref, (chapter, section) => {
        const current = sectionSource(chapter, section);
        if (current !== proposal.current) return null;
        let next = proposal.proposed;
        if (proposal.edited) {
          const merged = merge(proposal.base, current, proposal.proposed);
          if (merged.clean) {
            next = merged.text;
          } else {
            const choices = options.choices;
            if (!choices || choices.length !== merged.conflicts.length) {
              refused = true;
              notify('error', PROPOSAL_OVERLAPS);
              return chapter.content;
            }
            next = resolveMerge(proposal.base, current, proposal.proposed, choices);
          }
        }
        const content = replaceSectionSource(chapter, section, next);
        if (structuralDamage(chapter, parseChapter({ path: chapter.path, content }), section.id).length > 0) {
          swallows();
          return chapter.content;
        }
        return content;
      });
      ok = target ? await editChapter(target[0], target[1], PROPOSAL_STALE, { refuse }) : false;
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
        PROPOSAL_STALE,
        { refuse }
      );
    } else if (proposal.kind === 'remove') {
      if (proposal.edited && !options.consentToRemoveEdits) return stop(PROPOSAL_REMOVES_EDITS);
      const target = onSection(ref, (chapter, section) => (subtreeSource(chapter, section) === proposal.current ? deleteSection(chapter, section) : null));
      ok = target ? await editChapter(target[0], target[1], PROPOSAL_STALE, { refuse }) : false;
    } else if (proposal.kind === 'new-chapter') {
      const { file } = await api.writeFile({ path: proposal.path, content: proposal.insert ?? proposal.proposed, baseHash: null });
      applyFiles([file], []);
      ok = true;
    } else {
      if (proposal.edited && !options.consentToRemoveEdits) return stop(PROPOSAL_REMOVES_EDITS);
      const chapter = getState().spec.chapterByKey.get(key);
      if (chapter && chapter.content === proposal.current) {
        await api.deleteFile(chapter.path, chapter.hash);
        applyFiles([], [chapter.path]);
        ok = true;
      } else {
        notify('error', PROPOSAL_STALE);
        stale = true;
      }
    }
  } catch (error) {
    reportError(error, 'The proposal could not be applied');
    return 'refused';
  }
  if (refused) return 'refused';
  if (!ok) return stale ? 'stale' : 'refused';
  return 'applied';
}

export async function applyProposal(proposal: Proposal, options: ProposalApplyOptions = {}): Promise<boolean> {
  return (await applyProposalOutcome(proposal, options)) === 'applied';
}

export async function acceptProposal(runId: string, proposal: Proposal, options?: ProposalApplyOptions): Promise<ProposalApplyOutcome> {
  const outcome = await applyProposalOutcome(proposal, options);
  if (outcome === 'applied') await decideProposal(runId, proposal.key, 'accepted');
  return outcome;
}

export async function acceptIncoming(entryId: string, proposal: Proposal, options?: ProposalApplyOptions): Promise<ProposalApplyOutcome> {
  const outcome = await applyProposalOutcome(proposal, options);
  if (outcome === 'applied') await decideIncoming(entryId, proposal.key, 'accepted');
  return outcome;
}

export async function decideIncoming(entryId: string, key: string, decision: ProposalDecision | null): Promise<boolean> {
  const listing = await attempt('The decision could not be saved', () => api.decideIncoming(entryId, key, decision));
  if (!listing) return false;
  applyIncoming(listing);
  return true;
}

export async function decideProposal(runId: string, key: string, decision: ProposalDecision | null): Promise<boolean> {
  return (await changeRun(runId, () => api.decideProposal(runId, key, decision), 'The decision could not be saved')) !== null;
}

export async function cancelRun(id: string): Promise<void> {
  await attempt('The run could not be cancelled', () => api.cancelRun(id));
}

export async function removeRunWorktree(id: string): Promise<void> {
  await changeRun(id, () => api.removeWorktree(id), 'The worktree could not be removed');
}

export async function deleteRun(id: string): Promise<void> {
  if (await attempt('The run could not be deleted', () => api.deleteRun(id))) forgetRun(id);
}

export function openRun(id: string | null): void {
  if (id === null) {
    setState({ openRunId: null });
    return;
  }
  const { runs, editSession, editingRef, selectedRef, spec } = getState();
  const run = runs.find((r) => r.id === id);
  if (!run) return;
  const elsewhere = editSession?.what === 'chapter' ? run.sectionRef !== selectedRef && spec.sectionByRef.has(run.sectionRef) : run.sectionRef !== editingRef;
  if (editSession && elsewhere) {
    editSession.actor.send({ type: 'LEAVE', destination: { to: 'run', id } });
    return;
  }
  showRun(id);
}

function showRun(id: string): void {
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
  const before = getState();
  const made = await attempt('The checkpoint could not be made', () => api.checkpoint(message));
  if (!made) return false;
  const current = getState();
  if (current.git === before.git && current.runsAvailable === before.runsAvailable) {
    setState({ git: made.git, runsAvailable: made.runs ?? current.runsAvailable });
  }
  return true;
}
