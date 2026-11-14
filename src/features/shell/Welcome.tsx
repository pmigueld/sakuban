import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { desktop, type DesktopState } from '../../desktop/bridge';
import { Seal } from './Seal';

/**
 * What the desktop app shows when no folder is open. Opening one is the shell's work: it shows the
 * system's folder chooser, starts Sakuban for the folder and loads this page again.
 */
export function Welcome({ state }: { state: DesktopState }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const open = (action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    action()
      .catch((error: unknown) => setFailure(typeof error === 'string' ? error : 'That folder could not be opened'))
      .finally(() => setBusy(false));
  };
  const problem = failure ?? state.error;

  return (
    <div className="grid h-full place-items-center overflow-auto px-6 py-10">
      <div className="w-full max-w-md text-center">
        <Seal className="mx-auto !h-14 !w-14" />
        <h1 className="mt-5 font-serif text-2xl font-semibold text-ink">Sakuban</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">
          Open a project folder. Its specification is the markdown in its <code>spec/</code> folder; Sakuban offers to start
          one if there is none.
        </p>
        <button type="button" className="btn btn-primary mt-5" disabled={busy} onClick={() => open(desktop.openFolder)}>
          <FolderOpen size={15} /> Open a folder…
        </button>
        {problem && (
          <p role="alert" className="mt-4 text-[13px] leading-relaxed text-warn">
            {problem}
          </p>
        )}
        {state.recent.length > 0 && (
          <div className="mt-8 text-left">
            <div className="label px-1.5 pb-1 !text-ink-3">Recent</div>
            {state.recent.map((folder, index) => (
              <button
                key={folder.path}
                type="button"
                className="menu-item"
                disabled={busy}
                title={folder.path}
                onClick={() => open(() => desktop.openRecent(index))}
              >
                <span className="font-medium text-ink">{folder.name}</span>
                {/* Cut from the left, where a path says least. The inner element keeps the path itself left to right. */}
                <span className="min-w-0 flex-1 truncate text-right text-[11.5px] text-ink-3" dir="rtl">
                  <bdi>{folder.path}</bdi>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
