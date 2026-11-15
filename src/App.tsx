import { useEffect, useState } from 'react';
import { ColumnsView } from './features/columns/ColumnsView';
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
import { usePreferences, usePublishedThemes } from './features/theme';
import { cancelEditing, connect, loadWorkspace, notify } from './store/actions';
import { useApp } from './store/store';

export default function App() {
  const { canvasTheme, effectiveTheme, activeHighlightStyle, readOnly, published, takenUp, loadThemes, setTheme, setActiveHighlightStyle, toggleReadOnly } =
    usePreferences();
  const connected = useApp((s) => s.connected);
  const phase = useApp((s) => s.phase);
  const error = useApp((s) => s.error);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);

  // In the desktop app the shell decides what is open; a browser page always has its server's workspace.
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

  usePublishedThemes(connected, loadThemes);

  // A look that changed without the reader touching the menu is always announced, with the way back.
  useEffect(() => {
    if (!takenUp) return;
    const said = {
      chosen: `The theme was set to "${takenUp.name}" from outside Sakuban. Appearance, in the header, changes it back.`,
      changed: `The colours of "${takenUp.name}", the theme in use, were changed from outside Sakuban. Appearance, in the header, picks another.`,
      removed: `"${takenUp.name}", the theme in use, is no longer published. Sakuban is following the system theme.`,
    };
    notify('info', said[takenUp.reason]);
  }, [takenUp]);

  useEffect(() => {
    if (readOnly) cancelEditing();
  }, [readOnly]);

  useKeyboard(readOnly);

  if (inDesktop && desk && !desk.workspace) {
    return (
      <div className="h-dvh overflow-hidden bg-page">
        <Welcome state={desk} />
        <Toasts />
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar
        readOnly={readOnly}
        onToggleReadOnly={toggleReadOnly}
        theme={canvasTheme}
        accent={activeHighlightStyle}
        published={published}
        themeAccent={typeof effectiveTheme === 'string' ? null : effectiveTheme.colors.accent}
        onTheme={setTheme}
        onAccent={setActiveHighlightStyle}
      />
      {phase === 'ready' ? (
        <div className="main">
          {contentsOpen && <Contents readOnly={readOnly} />}
          {view === 'ledger' ? (
            <LedgerView />
          ) : view === 'compare' ? (
            <CompareView />
          ) : (
            <>
              {layout === 'columns' ? <ColumnsView readOnly={readOnly} /> : <DocumentView readOnly={readOnly} />}
              {marginOpen && <Margin readOnly={readOnly} />}
            </>
          )}
        </div>
      ) : (
        <div className="grid place-items-center bg-page px-6 text-center">
          {phase === 'loading' ? (
            <p className="text-[13.5px] text-ink-3">Opening the workspace…</p>
          ) : (
            <div className="max-w-md">
              <p className="font-serif text-xl font-semibold text-ink">The workspace could not be opened</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">{error}</p>
              <div className="mt-4 flex justify-center gap-2">
                <button type="button" className="btn" onClick={() => void loadWorkspace()}>
                  Try again
                </button>
                {inDesktop && (
                  <button type="button" className="btn" onClick={() => void desktop.openFolder().catch(() => undefined)}>
                    Open another folder…
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      <QuickSwitcher />
      <Toasts />
    </div>
  );
}
