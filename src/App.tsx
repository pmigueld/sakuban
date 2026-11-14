import { useEffect } from 'react';
import { ColumnsView } from './features/columns/ColumnsView';
import { CompareView } from './features/compare/CompareView';
import { Contents } from './features/contents/Contents';
import { DocumentView } from './features/document/DocumentView';
import { LedgerView } from './features/ledger/LedgerView';
import { Margin } from './features/margin/Margin';
import { QuickSwitcher } from './features/shell/QuickSwitcher';
import { Toasts } from './features/shell/Toasts';
import { TopBar } from './features/shell/TopBar';
import { useKeyboard } from './features/shell/useKeyboard';
import { usePreferences } from './features/theme';
import { cancelEditing, connect, loadWorkspace } from './store/actions';
import { useApp } from './store/store';

export default function App() {
  const { canvasTheme, activeHighlightStyle, readOnly, setTheme, setActiveHighlightStyle, toggleReadOnly } = usePreferences();
  const phase = useApp((s) => s.phase);
  const error = useApp((s) => s.error);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);

  useEffect(() => {
    void loadWorkspace();
    return connect();
  }, []);

  useEffect(() => {
    document.documentElement.dataset.accent = activeHighlightStyle;
  }, [activeHighlightStyle]);

  useEffect(() => {
    if (readOnly) cancelEditing();
  }, [readOnly]);

  useKeyboard(readOnly);

  return (
    <div className="app">
      <TopBar
        readOnly={readOnly}
        onToggleReadOnly={toggleReadOnly}
        theme={canvasTheme}
        accent={activeHighlightStyle}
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
              <button type="button" className="btn mt-4" onClick={() => void loadWorkspace()}>
                Try again
              </button>
            </div>
          )}
        </div>
      )}
      <QuickSwitcher />
      <Toasts />
    </div>
  );
}
