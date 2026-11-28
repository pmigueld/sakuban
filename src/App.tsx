import { useEffect, useState } from 'react';
import { ColumnsView } from './features/columns/ColumnsView';
import { WaitingCard } from './features/columns/WaitingCard';
import { CompareView } from './features/compare/CompareView';
import { Contents } from './features/contents/Contents';
import { DocumentView } from './features/document/DocumentView';
import { LedgerView } from './features/ledger/LedgerView';
import { Margin } from './features/margin/Margin';
import { QuickSwitcher } from './features/shell/QuickSwitcher';
import { Toasts } from './features/shell/Toasts';
import { TopBar } from './features/shell/TopBar';
import { Welcome } from './features/shell/Welcome';
import { desktop, isDesktop, type DesktopState } from './desktop/bridge';
import { useKeyboard } from './features/shell/useKeyboard';
import { usePreferences } from './features/theme';
import { connect, loadWorkspace, notify, settleEditing } from './store/actions';
import { hasUnsavedText } from './store/editSessionMachine';
import { getState, useApp } from './store/store';
import { Button } from './ui/Button';
import { ConfirmHost } from './ui/confirm';

export default function App() {
  const { theme, mode, palette, accent, readOnly, setTheme, setMode, setPalette, setAccent, setReadOnly } = usePreferences();
  const phase = useApp((s) => s.phase);
  const error = useApp((s) => s.error);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  const spec = useApp((s) => s.spec);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);

  const inDesktop = isDesktop();
  const [desk, setDesk] = useState<DesktopState | null>(null);

  useEffect(() => {
    if (!inDesktop) {
      void loadWorkspace();
      return connect();
    }
    let gone = false;
    let disconnect: (() => void) | null = null;
    desktop
      .state()
      .catch((error: unknown): DesktopState => ({ workspace: null, recent: [], session: 0, note: null, error: typeof error === 'string' ? error : 'The desktop app did not answer' }))
      .then((state) => {
        if (gone) return;
        setDesk(state);
        if (state.note) notify('info', state.note);
        if (state.workspace) {
          void loadWorkspace();
          disconnect = connect();
        }
      });
    return () => {
      gone = true;
      disconnect?.();
    };
  }, [inDesktop]);

  useEffect(() => {
    const keepUnsavedText = (event: BeforeUnloadEvent) => {
      const session = getState().editSession;
      if (session && hasUnsavedText(session.actor.getSnapshot())) event.preventDefault();
    };
    window.addEventListener('beforeunload', keepUnsavedText);
    return () => window.removeEventListener('beforeunload', keepUnsavedText);
  }, []);

  const toggleReading = () => {
    if (readOnly) setReadOnly(false);
    else
      void settleEditing().then((closed) => {
        if (closed) setReadOnly(true);
      });
  };

  useKeyboard(readOnly);

  if (inDesktop && desk && !desk.workspace) {
    return (
      <div className="app-state h-dvh overflow-hidden">
        <Welcome state={desk} />
        <Toasts />
        <ConfirmHost />
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar
        readOnly={readOnly}
        onToggleReadOnly={toggleReading}
        theme={theme}
        mode={mode}
        palette={palette}
        accent={accent}
        onTheme={setTheme}
        onMode={setMode}
        onPalette={setPalette}
        onAccent={setAccent}
      />
      {phase === 'ready' ? (
        <div className="main">
          {contentsOpen && <Contents readOnly={readOnly} />}
          {view === 'ledger' ? (
            <LedgerView readOnly={readOnly} />
          ) : view === 'compare' ? (
            <CompareView readOnly={readOnly} />
          ) : (
            <>
              {spec.chapters.length === 0 ? (
                <WaitingCard readOnly={readOnly} />
              ) : layout === 'columns' ? (
                <ColumnsView readOnly={readOnly} />
              ) : (
                <DocumentView readOnly={readOnly} />
              )}
              {marginOpen && <Margin readOnly={readOnly} />}
            </>
          )}
        </div>
      ) : (
        <div className="app-state grid place-items-center px-6 text-center">
          {phase === 'loading' ? (
            <p className="text-[13.5px]">Opening the workspace…</p>
          ) : (
            <div className="app-note max-w-md">
              <p className="welcome-title text-xl font-semibold text-ink">The workspace could not be opened</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">{error}</p>
              <div className="mt-4 flex justify-center gap-2">
                <Button onClick={() => void loadWorkspace()}>Try again</Button>
                {inDesktop && <Button onClick={() => void desktop.openFolder().catch(() => undefined)}>Open another folder…</Button>}
              </div>
            </div>
          )}
        </div>
      )}
      <QuickSwitcher />
      <Toasts />
      <ConfirmHost />
    </div>
  );
}
