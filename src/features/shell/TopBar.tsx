import { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, GitBranch, Palette, PanelLeft, PanelRight, Search, WifiOff } from 'lucide-react';
import { openMargin, setLayout, setSwitcherOpen, setView, toggleContents, toggleMargin } from '../../store/actions';
import { useApp } from '../../store/store';
import { isActive } from '../../lib/runs';
import { plural } from '../../lib/format';
import { THEME_OPTIONS } from '../theme/themeConstants';
import { Seal } from './Seal';
import { textOnAccent, type PublishedTheme } from '../../core/theme';
import type { ActiveHighlightStyle, CanvasTheme } from '../theme/types';

/** The first is the accent the theme comes with: blue for the built-in themes, its own for a published one. */
const ACCENTS: Array<{ id: ActiveHighlightStyle; name: string; swatch: string }> = [
  { id: 'blue', name: 'Blue', swatch: '#2563eb' },
  { id: 'emerald', name: 'Emerald', swatch: '#0f8a5f' },
  { id: 'violet', name: 'Violet', swatch: '#7048e8' },
  { id: 'amber', name: 'Amber', swatch: '#b8640a' },
];

interface AppearanceProps {
  theme: CanvasTheme;
  accent: ActiveHighlightStyle;
  /** Themes published outside the page, listed after the built-in ones. */
  published: PublishedTheme[];
  /** The accent of the published theme being worn, or null when the theme is a built-in one. */
  themeAccent: string | null;
  onTheme: (theme: CanvasTheme) => void;
  onAccent: (accent: ActiveHighlightStyle) => void;
}

function AppearanceMenu({ theme, accent, published, themeAccent, onTheme, onAccent }: AppearanceProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button type="button" className="icon-btn" title="Appearance" aria-label="Appearance" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Palette size={15} />
      </button>
      {open && (
        <div className="popover right-0 top-full mt-1 max-h-[80vh] w-64 overflow-y-auto p-2">
          <div className="label px-1.5 pb-1 !text-ink-3">Theme</div>
          {THEME_OPTIONS.map((option) => (
            <button key={option.id} type="button" className="menu-item" onClick={() => onTheme(option.id)}>
              <span className="flex gap-0.5">
                {option.swatches.slice(0, 3).map((color) => (
                  <span key={color} className="h-3.5 w-2.5 first:rounded-l-sm last:rounded-r-sm" style={{ background: color }} />
                ))}
              </span>
              <span className="flex-1">{option.name}</span>
              {theme === option.id && <Check size={14} className="text-accent-ink" />}
            </button>
          ))}
          {published.length > 0 && (
            <div className="label px-1.5 pb-1 pt-2.5 !text-ink-3" title="Themes written to the themes folder with `sakuban theme set`">
              Published
            </div>
          )}
          {published.map((option) => (
            <button key={option.id} type="button" className="menu-item" onClick={() => onTheme(option.id)}>
              <span className="flex gap-0.5">
                {[option.colors.page, option.colors.chrome, option.colors.accent].map((color, index) => (
                  <span key={index} className="h-3.5 w-2.5 first:rounded-l-sm last:rounded-r-sm" style={{ background: color }} />
                ))}
              </span>
              <span className="min-w-0 flex-1 truncate">{option.name}</span>
              {theme === option.id && <Check size={14} className="text-accent-ink" />}
            </button>
          ))}
          <div className="label px-1.5 pb-1.5 pt-2.5 !text-ink-3">Accent</div>
          <div className="flex gap-2 px-1.5 pb-1">
            {ACCENTS.map((option) => {
              const own = option.id === 'blue' && themeAccent !== null;
              const name = own ? 'The theme’s own' : option.name;
              return (
                <button
                  key={option.id}
                  type="button"
                  title={name}
                  aria-label={`${name} accent`}
                  aria-pressed={accent === option.id}
                  className="grid h-6 w-6 place-items-center rounded-full"
                  style={own ? { background: themeAccent, color: textOnAccent(themeAccent) } : { background: option.swatch, color: '#fff' }}
                  onClick={() => onAccent(option.id)}
                >
                  {accent === option.id && <Check size={13} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface TopBarProps extends AppearanceProps {
  readOnly: boolean;
  onToggleReadOnly: () => void;
}

/** The thin header: where you are, what git and the agents are doing, and the few global switches. */
export function TopBar({ readOnly, onToggleReadOnly, ...appearance }: TopBarProps) {
  const info = useApp((s) => s.info);
  const git = useApp((s) => s.git);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  const runs = useApp((s) => s.runs);
  const connected = useApp((s) => s.connected);
  const phase = useApp((s) => s.phase);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);
  const active = runs.filter(isActive).length;
  const dirty = git?.dirtySpecFiles.length ?? 0;

  return (
    <header className="topbar on-chrome">
      <button
        type="button"
        className="icon-btn"
        title="Contents ( [ )"
        aria-label="Toggle the contents column"
        aria-pressed={contentsOpen}
        onClick={toggleContents}
      >
        <PanelLeft size={15} />
      </button>
      <Seal />
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="font-semibold tracking-tight" title="Just according to keikaku. (Translator’s note: keikaku means plan.)">
          Sakuban
        </span>
        {info && <span className="truncate text-chrome-ink-3">{info.name}</span>}
      </div>

      <div className="seg ml-3" role="group" aria-label="View">
        <button type="button" aria-pressed={view !== 'ledger' && layout === 'page'} title="One flowing page" onClick={() => setLayout('page')}>
          Document
        </button>
        <button
          type="button"
          aria-pressed={view !== 'ledger' && layout === 'columns'}
          title="The same sections as a tree of cards in columns"
          onClick={() => setLayout('columns')}
        >
          Columns
        </button>
        <button type="button" aria-pressed={view === 'ledger'} onClick={() => setView('ledger')}>
          Ledger
        </button>
      </div>

      <div className="ml-auto flex items-center gap-2">
        {phase === 'ready' && !connected && (
          <span className="chip !border-transparent text-warn" title="The connection to the Sakuban server dropped. Reconnecting.">
            <WifiOff size={12} /> Reconnecting
          </span>
        )}
        {active > 0 && (
          <button type="button" className="chip" title="Open the ledger" onClick={() => setView('ledger')}>
            <span className="dot" data-run="running" />
            {plural(active, 'run')} in progress
          </button>
        )}
        {git && (
          <button
            type="button"
            className="chip max-w-[16rem]"
            title={
              dirty > 0
                ? `${plural(dirty, 'chapter')} with uncommitted changes. Open History to make a checkpoint.`
                : `On ${git.branch ?? 'a detached commit'}. The specification matches the last commit.`
            }
            onClick={() => openMargin('history')}
          >
            <GitBranch size={12} />
            <span className="truncate">{git.branch ?? git.head?.slice(0, 7) ?? 'no commits'}</span>
            {dirty > 0 && <span className="num text-warn">+{dirty}</span>}
          </button>
        )}
        <button type="button" className="chip" title="Find a chapter or section" onClick={() => setSwitcherOpen(true)}>
          <Search size={12} />
          <span className="hidden md:inline">Find</span>
          <span className="num text-[10.5px] opacity-70">⌘K</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          title={readOnly ? 'Reading mode is on: the document cannot be changed' : 'Reading mode'}
          aria-label="Reading mode"
          aria-pressed={readOnly}
          onClick={onToggleReadOnly}
        >
          <BookOpen size={15} />
        </button>
        <AppearanceMenu {...appearance} />
        <button
          type="button"
          className="icon-btn"
          title="Margin ( ] )"
          aria-label="Toggle the margin column"
          aria-pressed={marginOpen && view === 'document'}
          onClick={() => (view === 'document' ? toggleMargin() : openMargin())}
        >
          <PanelRight size={15} />
        </button>
      </div>
    </header>
  );
}
