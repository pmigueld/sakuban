/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMachine } from '@xstate/react';
import { toast } from 'sonner';
import {
  BookOpen,
  Copy,
  Download,
  FileCode,
  FilePlus2,
  FolderOpen,
  FolderTree,
  ListTree,
  Palette,
  PanelRight,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings,
  Sparkles,
  Undo2,
  Redo2,
  IndentIncrease,
  IndentDecrease,
  Merge,
  Focus,
  Bot,
} from 'lucide-react';
import { usePanelRef } from 'react-resizable-panels';
import { workspaceMachine } from './machines/workspaceMachine';
import { CanvasTheme, THEME_OPTIONS, usePreferences } from './features/theme';
import { CanvasCommand, MillerCanvas } from './features/outliner';
import { InspectorPanel, InspectorTab } from './features/inspector';
import { AgentStudio } from './features/studio/AgentStudio';
import { useStudio } from './features/studio/useStudio';
import { useStudioDemo } from './dev/useStudioDemo';
import { MarkdownImportModal } from './features/markdown-sync';
import { DecomposeModal } from './features/agentic';
import { AppSidebar, SidebarView } from './features/shell/AppSidebar';
import { ExplorerPanel } from './features/shell/ExplorerPanel';
import { OutlinePanel } from './features/shell/OutlinePanel';
import { SearchPanel } from './features/shell/SearchPanel';
import { TopBar } from './features/shell/TopBar';
import { StatusBar } from './features/shell/StatusBar';
import { CommandPalette, PaletteAction } from './features/shell/CommandPalette';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { useWorkspace, WorkspaceApi } from './features/workspace/useWorkspace';
import { treeToMarkdown } from './lib/markdownEngine';
import { compileCardContextSlice } from './lib/contextCompiler';
import { parseQuery } from './lib/search';
import { downloadMarkdown, BrowserBackend } from './lib/storageAdapter';
import { Session, openSession } from './lib/session';
import { SyncResult } from './lib/documentSync';
import { newSpecMarkdown } from './lib/templates';
import {
  TauriFileBackend,
  baseName,
  isDesktop,
  pickExistingSpecFile,
  pickNewSpecFile,
  rememberSpecFile,
  removeRecentSpecFiles,
} from './lib/desktop';
import { BrowserFileBackend, pickNewSpecFileHandle, pickSpecFileHandle, rememberHandle, supportsFileAccess } from './lib/browserFile';
import { AgentDecompositionResult, CardNode, DocumentMode, DocumentState, DOC_ROOT_ID } from './types';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { usePromptDialogs } from '@/components/app/usePromptDialogs';

function slugFileName(title: string) {
  return `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'spec'}.md`;
}

function showWarnings(session: Session) {
  if (session.warnings.length === 0) return;
  toast.warning(`Loaded with ${session.warnings.length} warning${session.warnings.length === 1 ? '' : 's'}`, {
    description: session.warnings
      .slice(0, 4)
      .map((w) => (w.line ? `Line ${w.line}: ${w.message}` : w.message))
      .join('\n'),
  });
}

export default function App({ initialSession }: { initialSession: Session }) {
  const [session, setSession] = useState(initialSession);
  const reportError = useCallback((message: string) => toast.error(message), []);
  const workspace = useWorkspace(reportError);
  const desktop = isDesktop();

  useEffect(() => showWarnings(initialSession), [initialSession]);

  const currentPath = session.sync.backend.kind === 'file' ? session.sync.backend.label : null;

  const { refreshRecent } = workspace;
  const switchTo = useCallback(async (backend: TauriFileBackend, seed?: DocumentState) => {
    try {
      // Seeding writes the current document into a brand-new file.
      if (seed) await backend.withLock(() => backend.write(treeToMarkdown(seed)));
      else if ((await backend.read()) === null) {
        // Never recreate a file that was moved or deleted (e.g. a stale recent entry).
        removeRecentSpecFiles(backend.path);
        toast.error(`${baseName(backend.path)} no longer exists`, { description: backend.path });
        refreshRecent();
        return;
      }
      const next = await openSession(backend);
      rememberSpecFile(backend.path);
      refreshRecent();
      setSession(next);
      showWarnings(next);
    } catch (e) {
      toast.error('Could not open spec file', { description: e instanceof Error ? e.message : String(e) });
    }
  }, [refreshRecent]);

  const openFile = useCallback(
    (path: string) => {
      if (path !== currentPath) switchTo(new TauriFileBackend(path));
    },
    [currentPath, switchTo]
  );

  // Web build in a Chromium browser: open and save real files through the File System Access API.
  const switchToHandle = useCallback(async (backend: BrowserFileBackend | null, seed?: DocumentState) => {
    if (!backend) return;
    try {
      if (!(await backend.ensurePermission())) return;
      if (seed) await backend.write(treeToMarkdown(seed));
      const next = await openSession(backend);
      await rememberHandle(backend.handle);
      setSession(next);
      showWarnings(next);
    } catch (e) {
      toast.error('Could not open spec file', { description: e instanceof Error ? e.message : String(e) });
    }
  }, []);
  const webFileActions: FileActions | null =
    !desktop && supportsFileAccess()
      ? {
          openFile: () => {},
          openFileDialog: async () => switchToHandle(await pickSpecFileHandle()),
          saveAs: async (doc) => switchToHandle(await pickNewSpecFileHandle(slugFileName(doc.title)), doc),
          newFile: async () => {
            const backend = await pickNewSpecFileHandle('SPEC.md');
            if (!backend) return;
            await backend.write(newSpecMarkdown(backend.handle.name.replace(/\.(md|markdown)$/i, '')));
            await switchToHandle(backend);
          },
          followCurrentPath: () => {},
        }
      : null;

  const fileActions: FileActions | null = desktop
    ? {
        openFile,
        openFileDialog: async () => {
          const path = await pickExistingSpecFile();
          if (path) openFile(path);
        },
        saveAs: async (doc) => {
          const path = await pickNewSpecFile(slugFileName(doc.title));
          if (path) await switchTo(new TauriFileBackend(path), doc);
        },
        newFile: async () => {
          const path = await pickNewSpecFile('SPEC.md');
          if (!path) return;
          const backend = new TauriFileBackend(path);
          if ((await backend.read()) !== null) {
            toast.error(`${baseName(path)} already exists`, { description: 'Open it instead, or choose another name.' });
            return;
          }
          await backend.withLock(() => backend.write(newSpecMarkdown(baseName(path).replace(/\.(md|markdown)$/i, ''))));
          await switchTo(backend);
        },
        followCurrentPath: async (path) => {
          if (path) {
            await switchTo(new TauriFileBackend(path));
          } else {
            rememberSpecFile(null);
            setSession(await openSession(new BrowserBackend()));
            toast.info('The open spec was moved to the Trash', { description: 'Showing the browser-storage spec instead.' });
          }
        },
      }
    : null;

  return (
    <TooltipProvider delayDuration={400}>
      <Workspace key={session.id} session={session} workspace={workspace} currentPath={currentPath} fileActions={fileActions ?? webFileActions} />
      <Toaster position="bottom-right" richColors closeButton />
    </TooltipProvider>
  );
}

interface FileActions {
  openFile: (path: string) => void;
  openFileDialog: () => void;
  saveAs: (doc: DocumentState) => void;
  newFile: () => void;
  followCurrentPath: (path: string | null) => void;
}

interface WorkspaceProps {
  session: Session;
  workspace: WorkspaceApi;
  currentPath: string | null;
  fileActions: FileActions | null;
}

const SIDEBAR_VIEW_KEY = 'sakuban_sidebar_view';
const INSPECTOR_KEY = 'sakuban_inspector_open';

function Workspace({ session, workspace, currentPath, fileActions }: WorkspaceProps) {
  const { sync } = session;
  const [saveError, setSaveError] = useState(false);
  const sendRef = useRef<(event: { type: 'EXTERNAL_DOCUMENT_CHANGED'; doc: DocumentState; base: DocumentState }) => void>(
    () => {}
  );

  const applySyncResult = useCallback((sent: DocumentState, result: SyncResult | null) => {
    if (!result) return;
    if (result.externalChange) sendRef.current({ type: 'EXTERNAL_DOCUMENT_CHANGED', doc: result.doc, base: sent });
    if (result.conflicts.length) {
      toast.warning('Merged concurrent edits', {
        description: `Your version was kept for: ${result.conflicts.join('; ')}`,
      });
    }
  }, []);

  const machine = useMemo(
    () =>
      workspaceMachine.provide({
        actions: {
          persistToStorage: ({ context }) => {
            const sent = context.doc;
            sync
              .save(sent)
              .then((result) => {
                setSaveError(false);
                applySyncResult(sent, result);
              })
              .catch((e) => {
                setSaveError(true);
                toast.error('Save failed', { description: e instanceof Error ? e.message : String(e) });
              });
          },
        },
      }),
    [sync, applySyncResult]
  );

  const [state, send, actor] = useMachine(machine, { input: { doc: session.doc } });
  sendRef.current = send;
  const { doc, activeCardId, editingDraft, past, future, focusBranch } = state.context;
  const docRef = useRef(doc);
  docRef.current = doc;

  // The studio reads the live document from the actor (not React state) so a spec change it
  // makes is visible to its next step immediately.
  const getDoc = useCallback(() => actor.getSnapshot().context.doc, [actor]);
  const applyDoc = useCallback(
    (next: DocumentState, label: string, focusId?: string) => send({ type: 'APPLY_DOCUMENT', doc: next, label, activeCardId: focusId }),
    [send]
  );
  const realStudio = useStudio({
    specPath: currentPath,
    getDoc,
    applyDoc,
    onError: useCallback((message: string) => toast.error(message), []),
  });
  const studio = useStudioDemo(doc.cards[activeCardId]) ?? realStudio;

  // Persist a brand-new document (sample) so the backend has a file to share with agents.
  useEffect(() => {
    if (session.isNew) sync.save(session.doc).catch(() => setSaveError(true));
  }, [session, sync]);

  // Pull in edits made by agents or other windows.
  useEffect(
    () =>
      sync.subscribe(() => {
        const sent = docRef.current;
        sync
          .refresh(sent)
          .then((result) => applySyncResult(sent, result))
          .catch((e) => console.warn('Could not reload spec:', e));
      }),
    [sync, applySyncResult]
  );

  const prefs = usePreferences();
  const { canvasTheme, readOnly, setTheme, setActiveHighlightStyle, activeHighlightStyle, toggleReadOnly } = prefs;

  const [sidebarView, setSidebarViewState] = useState<SidebarView>(
    () => (localStorage.getItem(SIDEBAR_VIEW_KEY) as SidebarView) || (fileActions ? 'files' : 'outline')
  );
  const setSidebarView = (view: SidebarView) => {
    setSidebarViewState(view);
    localStorage.setItem(SIDEBAR_VIEW_KEY, view);
  };
  const [inspectorOpen, setInspectorOpenState] = useState(() => localStorage.getItem(INSPECTOR_KEY) !== 'false');
  const setInspectorOpen = (open: boolean) => {
    setInspectorOpenState(open);
    localStorage.setItem(INSPECTOR_KEY, String(open));
  };
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('card');
  const inspectorPanel = usePanelRef();
  // The agent studio needs room for transcripts and diffs: widen the inspector when it opens.
  useEffect(() => {
    if (inspectorTab !== 'agent' || !inspectorOpen) return;
    const panel = inspectorPanel.current;
    if (panel && panel.getSize().asPercentage < 42) panel.resize('42%');
  }, [inspectorTab, inspectorOpen, inspectorPanel]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocus, setSearchFocus] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [decomposeTarget, setDecomposeTarget] = useState<CardNode | null>(null);
  const { confirm, dialogs } = usePromptDialogs();

  const isEditing = state.matches({ interaction: 'editingCard' });
  const isSaving = state.matches({ documentSync: 'saving' });
  const isDirty = state.matches({ documentSync: 'dirty' });
  const saveStatus = saveError ? 'error' : isSaving ? 'saving' : isDirty ? 'dirty' : 'clean';

  const selectCard = useCallback((cardId: string) => {
    if (isEditing) send({ type: 'COMMIT_DRAFT' });
    send({ type: 'SELECT_CARD', cardId });
  }, [isEditing, send]);

  const handleToggleReadOnly = useCallback(() => {
    if (!readOnly && isEditing) send({ type: 'COMMIT_DRAFT' });
    toggleReadOnly();
  }, [readOnly, isEditing, send, toggleReadOnly]);

  const exportMarkdown = useCallback(() => downloadMarkdown(slugFileName(doc.title), treeToMarkdown(doc)), [doc]);

  const resetToSample = async () => {
    const ok = await confirm({
      title: 'Replace this spec with the sample?',
      description: 'The current content is replaced by Sakuban’s own living spec. Use Save as first if you want to keep it.',
      confirmLabel: 'Replace',
      destructive: true,
    });
    if (ok) send({ type: 'RESET_TO_SAMPLE' });
  };

  const copyActiveSlice = async () => {
    const slice = compileCardContextSlice(activeCardId, doc.cards, { preamble: doc.preamble });
    if (!slice) return toast.info('Select a card first');
    await navigator.clipboard.writeText(slice.markdownSlice);
    toast.success('Context slice copied', { description: `${slice.tokenEstimate} tokens for “${slice.targetCard.title}”` });
  };

  const showSearch = (query?: string) => {
    if (query !== undefined) setSearchQuery(query);
    setSidebarView('search');
    setSearchFocus((n) => n + 1);
  };

  const searchTerms = useMemo(
    () => (sidebarView === 'search' ? parseQuery(searchQuery).terms : undefined),
    [sidebarView, searchQuery]
  );

  // Live status for running sessions, stored status for the rest.
  const agentSessions = useMemo(() => {
    const out: Record<string, { status: string; branch: string }> = {};
    for (const [id, s] of Object.entries(studio.summaries)) out[id] = { status: studio.isRunning(id) ? 'working' : s.status, branch: s.branch };
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studio.summaries, studio.isRunning]);

  const openAgent = (cardId: string) => {
    selectCard(cardId);
    setInspectorTab('agent');
    setInspectorOpen(true);
  };

  const runCanvasCommand = (command: CanvasCommand) => {
    switch (command) {
      case 'undo':
        if (!past.length) return toast.info('Nothing to undo');
        send({ type: 'UNDO' });
        return toast(`Undid: ${past[past.length - 1].label}`, { duration: 1800 });
      case 'redo':
        if (!future.length) return toast.info('Nothing to redo');
        send({ type: 'REDO' });
        return toast(`Redid: ${future[future.length - 1].label}`, { duration: 1800 });
      case 'indent':
        return send({ type: 'INDENT_CARD' });
      case 'outdent':
        return send({ type: 'OUTDENT_CARD' });
      case 'move-up':
        return send({ type: 'MOVE_CARD_ORDER', cardId: activeCardId, direction: 'up' });
      case 'move-down':
        return send({ type: 'MOVE_CARD_ORDER', cardId: activeCardId, direction: 'down' });
      case 'merge-up':
        return send({ type: 'MERGE_WITH_PREVIOUS' });
      case 'focus-branch':
        return send({ type: 'TOGGLE_FOCUS_BRANCH' });
      case 'search':
        return setPaletteOpen(true);
    }
  };

  const actions: PaletteAction[] = [
    ...(past.length
      ? [{ id: 'undo', group: 'Edit', label: `Undo ${past[past.length - 1].label.toLowerCase()}`, icon: <Undo2 />, shortcut: '⌘Z', run: () => runCanvasCommand('undo') }]
      : []),
    ...(future.length
      ? [{ id: 'redo', group: 'Edit', label: `Redo ${future[future.length - 1].label.toLowerCase()}`, icon: <Redo2 />, shortcut: '⌘⇧Z', run: () => runCanvasCommand('redo') }]
      : []),
    { id: 'new-card', group: 'Cards', label: 'New root card', icon: <Plus />, run: () => send({ type: 'CREATE_CHILD', parentCardId: DOC_ROOT_ID }) },
    ...(activeCardId !== DOC_ROOT_ID
      ? [
          { id: 'new-child', group: 'Cards', label: 'New child of selected card', icon: <Plus />, shortcut: '⌘→', run: () => send({ type: 'CREATE_CHILD', parentCardId: activeCardId }) },
          { id: 'new-sibling', group: 'Cards', label: 'New sibling below selected card', icon: <Plus />, shortcut: '⌘↵', run: () => send({ type: 'CREATE_SIBLING', belowCardId: activeCardId }) },
          { id: 'decompose', group: 'Cards', label: 'Decompose selected card…', icon: <Sparkles />, run: () => doc.cards[activeCardId] && setDecomposeTarget(doc.cards[activeCardId]) },
          { id: 'indent', group: 'Cards', label: 'Indent under the card above', icon: <IndentIncrease />, shortcut: '⌥→', run: () => runCanvasCommand('indent') },
          { id: 'outdent', group: 'Cards', label: 'Outdent out of the parent card', icon: <IndentDecrease />, shortcut: '⌥←', run: () => runCanvasCommand('outdent') },
          { id: 'merge', group: 'Cards', label: 'Merge into the card above', icon: <Merge />, shortcut: '⌘⇧M', run: () => runCanvasCommand('merge-up') },
          { id: 'agent', group: 'Cards', label: 'Open selected card in the agent studio', icon: <Bot />, keywords: 'worktree branch claude implement', run: () => openAgent(activeCardId) },
          { id: 'copy-slice', group: 'Cards', label: 'Copy context slice of selected card', icon: <Copy />, keywords: 'agent prompt', run: copyActiveSlice },
        ]
      : []),
    ...(fileActions
      ? [
          ...(workspace.available ? [{ id: 'open-folder', group: 'Files', label: 'Open folder…', icon: <FolderOpen />, run: workspace.openFolder }] : []),
          { id: 'open-file', group: 'Files', label: 'Open spec file…', icon: <FolderOpen />, shortcut: '⌘O', run: fileActions.openFileDialog },
          { id: 'new-file', group: 'Files', label: 'New spec file…', icon: <FilePlus2 />, run: fileActions.newFile },
          { id: 'save-as', group: 'Files', label: 'Save as…', icon: <Save />, shortcut: '⌘⇧S', run: () => fileActions.saveAs(doc) },
          ...workspace.recent
            .filter((p) => p !== currentPath)
            .slice(0, 5)
            .map((p) => ({ id: `recent:${p}`, group: 'Files', label: `Open recent: ${baseName(p)}`, keywords: p, icon: <FileCode />, run: () => fileActions.openFile(p) })),
        ]
      : []),
    { id: 'raw', group: 'Document', label: 'Edit raw Markdown…', icon: <FileCode />, run: () => setRawOpen(true) },
    { id: 'export', group: 'Document', label: 'Download .md', icon: <Download />, run: exportMarkdown },
    { id: 'mode', group: 'Document', label: doc.mode === 'agentic' ? 'Switch to plain mode' : 'Switch to agentic mode', icon: <Sparkles />, run: () => send({ type: 'SET_DOCUMENT_MODE', mode: doc.mode === 'agentic' ? 'plain' : 'agentic' }) },
    { id: 'reset', group: 'Document', label: 'Replace with sample spec…', icon: <RotateCcw />, run: resetToSample },
    { id: 'files', group: 'View', label: 'Show files', icon: <FolderTree />, shortcut: '⌘⇧E', run: () => setSidebarView('files') },
    { id: 'outline', group: 'View', label: 'Show outline', icon: <ListTree />, shortcut: '⌘⇧O', run: () => setSidebarView('outline') },
    { id: 'search', group: 'View', label: 'Search in sidebar', icon: <Search />, shortcut: '⌘⇧F', run: () => showSearch() },
    { id: 'inspector', group: 'View', label: inspectorOpen ? 'Hide inspector' : 'Show inspector', icon: <PanelRight />, shortcut: '⌘I', run: () => setInspectorOpen(!inspectorOpen) },
    { id: 'focus-branch', group: 'View', label: focusBranch ? 'Show the whole tree' : 'Focus on this branch', icon: <Focus />, shortcut: 'Z', run: () => runCanvasCommand('focus-branch') },
    { id: 'reading', group: 'View', label: readOnly ? 'Leave reading mode' : 'Reading mode', icon: <BookOpen />, run: handleToggleReadOnly },
    ...THEME_OPTIONS.map((t) => ({ id: `theme:${t.id}`, group: 'Theme', label: `Theme: ${t.name}`, keywords: 'appearance color dark light', icon: <Palette />, run: () => setTheme(t.id as CanvasTheme) })),
    { id: 'settings', group: 'App', label: 'Settings', icon: <Settings />, shortcut: '⌘,', run: () => setSettingsOpen(true) },
  ];

  // Global shortcuts (the sidebar handles ⌘B itself).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (key === 'k' && !e.shiftKey) run(() => setPaletteOpen((o) => !o));
      else if (key === 'f' && e.shiftKey) run(() => showSearch());
      else if (key === 'e' && e.shiftKey) run(() => setSidebarView('files'));
      else if (key === 'o' && e.shiftKey) run(() => setSidebarView('outline'));
      else if (key === 'i' && !e.shiftKey) run(() => setInspectorOpen(!inspectorOpen));
      else if (key === ',') run(() => setSettingsOpen(true));
      else if (key === 'o' && !e.shiftKey && fileActions) run(fileActions.openFileDialog);
      else if (key === 's' && e.shiftKey && fileActions) run(() => fileActions.saveAs(docRef.current));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const storageLabel = currentPath ?? sync.backend.label;

  return (
    <SidebarProvider className="h-svh min-h-0" style={{ '--sidebar-width': '17.5rem' } as React.CSSProperties}>
      {dialogs}
      <AppSidebar
        view={sidebarView}
        onViewChange={setSidebarView}
        onOpenSettings={() => setSettingsOpen(true)}
        files={
          <ExplorerPanel
            workspace={workspace}
            currentPath={currentPath}
            onOpenFile={(p) => fileActions?.openFile(p)}
            onCurrentPathChanged={(p) => fileActions?.followCurrentPath(p)}
            onImportMarkdown={() => setRawOpen(true)}
            onExportMarkdown={exportMarkdown}
            storageLabel={sync.backend.label}
            onOpenFileDialog={workspace.available ? undefined : fileActions?.openFileDialog}
            onNewFile={workspace.available ? undefined : fileActions?.newFile}
          />
        }
        outline={<OutlinePanel doc={doc} activeCardId={activeCardId} onSelectCard={selectCard} />}
        search={
          <SearchPanel
            doc={doc}
            query={searchQuery}
            onQueryChange={setSearchQuery}
            activeCardId={activeCardId}
            onSelectCard={selectCard}
            focusToken={searchFocus}
          />
        }
      />
      <SidebarInset className="flex min-h-0 min-w-0 flex-col overflow-hidden">
        <TopBar
          documentTitle={doc.title}
          cards={doc.cards}
          activeCardId={activeCardId}
          onSelectCard={selectCard}
          readOnly={readOnly}
          onToggleReadOnly={handleToggleReadOnly}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenRawMarkdown={() => setRawOpen(true)}
          onExportMarkdown={exportMarkdown}
          onResetSample={resetToSample}
          onOpenSpecFile={fileActions?.openFileDialog}
          onSaveSpecFileAs={fileActions ? () => fileActions.saveAs(doc) : undefined}
          onNewSpecFile={fileActions?.newFile}
        />

        <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
          <ResizablePanel id="canvas" minSize="40" className="flex min-w-0">
            <MillerCanvas
              documentTitle={doc.title}
              documentBrief={doc.preamble}
              cards={doc.cards}
              activeCardId={activeCardId}
              editingCardId={isEditing && !readOnly ? editingDraft?.id || activeCardId : null}
              draftState={editingDraft}
              documentMode={doc.mode}
              readOnly={readOnly}
              searchTerms={searchTerms}
              onSelectCard={selectCard}
              onStartEditing={(cardId?: string) => send({ type: 'START_EDITING', cardId })}
              onCommitEditing={() => send({ type: 'COMMIT_DRAFT' })}
              onCancelEditing={() => send({ type: 'CANCEL_DRAFT' })}
              onUpdateDraft={(updates) => send({ type: 'UPDATE_DRAFT', ...updates })}
              onAddChild={(parentCardId: string) => send({ type: 'CREATE_CHILD', parentCardId })}
              onAddSibling={(belowCardId: string) => send({ type: 'CREATE_SIBLING', belowCardId })}
              onDeleteCard={(cardId: string) => send({ type: 'DELETE_CARD', cardId })}
              onMoveCardOrder={(cardId: string, direction: 'up' | 'down') => send({ type: 'MOVE_CARD_ORDER', cardId, direction })}
              onFollowLink={(cardId: string) => send({ type: 'FOLLOW_LINK', cardId })}
              onOpenDecompose={(card: CardNode) => setDecomposeTarget(card)}
              onReleaseClaim={(cardId: string) => send({ type: 'RELEASE_CLAIM', cardId })}
              onOpenInspectSlice={() => {
                setInspectorTab('slice');
                setInspectorOpen(true);
              }}
              onNavUp={() => send({ type: 'NAV_UP' })}
              onNavDown={() => send({ type: 'NAV_DOWN' })}
              onNavLeft={() => send({ type: 'NAV_LEFT' })}
              onNavRight={() => send({ type: 'NAV_RIGHT' })}
              onCommand={runCanvasCommand}
              onSplitCard={(offset) => send({ type: 'SPLIT_CARD', offset })}
              focusBranch={focusBranch}
              agentSessions={agentSessions}
              onOpenAgent={openAgent}
            />
          </ResizablePanel>
          {inspectorOpen && (
            <>
              <ResizableHandle />
              <ResizablePanel id="inspector" panelRef={inspectorPanel} defaultSize="30" minSize={300} maxSize="60" className="min-w-0 border-l">
                <InspectorPanel
                  doc={doc}
                  activeCardId={activeCardId}
                  tab={inspectorTab}
                  onTabChange={setInspectorTab}
                  onClose={() => setInspectorOpen(false)}
                  onSelectCard={selectCard}
                  onUpdateStatus={(cardId, status) => send({ type: 'UPDATE_CARD_STATUS', cardId, status })}
                  onUpdateRole={(cardId, role) => send({ type: 'UPDATE_CARD_ROLE', cardId, role })}
                  onReleaseClaim={(cardId) => send({ type: 'RELEASE_CLAIM', cardId })}
                  readOnly={readOnly}
                  agent={
                    doc.cards[activeCardId] ? (
                      <AgentStudio
                        card={doc.cards[activeCardId]}
                        doc={doc}
                        studio={studio}
                        onSelectCard={selectCard}
                        onOpenSettings={() => setSettingsOpen(true)}
                        confirm={confirm}
                        notify={(message, kind) => (kind === 'error' ? toast.error(message) : toast.success(message))}
                      />
                    ) : (
                      <p className="p-6 text-center text-[13px] text-muted-foreground">Select a card to hand it to an agent.</p>
                    )
                  }
                  agentBadge={
                    Object.values(studio.summaries).some((s) => s.status === 'working' || s.status === 'review') ? (
                      <span className="size-1.5 rounded-full bg-primary" aria-label="Sessions waiting for review" />
                    ) : null
                  }
                />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>

        <StatusBar
          doc={doc}
          activeCardId={activeCardId}
          saveStatus={saveStatus}
          storageLabel={storageLabel}
          warningCount={session.warnings.length}
          onShowWarnings={() => showWarnings(session)}
          mode={doc.mode}
          onModeChange={(mode: DocumentMode) => send({ type: 'SET_DOCUMENT_MODE', mode })}
          theme={canvasTheme}
          onThemeChange={setTheme}
          onSelectCard={selectCard}
          focusBranch={focusBranch}
          onExitFocus={() => send({ type: 'TOGGLE_FOCUS_BRANCH' })}
        />
      </SidebarInset>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        doc={doc}
        actions={actions}
        onSelectCard={selectCard}
        onSearchAll={(q) => showSearch(q)}
        onOpenAgent={openAgent}
      />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        theme={canvasTheme}
        onThemeChange={setTheme}
        highlight={activeHighlightStyle}
        onHighlightChange={setActiveHighlightStyle}
        mode={doc.mode}
        onModeChange={(mode) => send({ type: 'SET_DOCUMENT_MODE', mode })}
        readOnly={readOnly}
        onReadOnlyChange={handleToggleReadOnly}
      />
      <MarkdownImportModal
        isOpen={rawOpen}
        onClose={() => setRawOpen(false)}
        currentDoc={doc}
        onApplyMarkdown={(newDoc: DocumentState) => send({ type: 'LOAD_DOCUMENT', doc: newDoc })}
      />
      {decomposeTarget && (
        <DecomposeModal
          isOpen
          onClose={() => setDecomposeTarget(null)}
          targetCard={decomposeTarget}
          allCards={doc.cards}
          preamble={doc.preamble}
          onApplySubCards={(subCards: AgentDecompositionResult[], providerName: string) =>
            send({ type: 'DECOMPOSE_APPLY', parentId: decomposeTarget.id, subCards, source: providerName })
          }
        />
      )}
    </SidebarProvider>
  );
}
