import { BookOpen, Check, GitBranch, Palette, PanelLeft, PanelRight, Search, WifiOff } from 'lucide-react';
import {
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { openMargin, setLayout, setSwitcherOpen, setView, toggleContents, toggleMargin } from '../../store/actions';
import { useApp } from '../../store/store';
import { isActive } from '../../lib/runs';
import { plural } from '../../lib/format';
import { ACCENT_OPTIONS, MODE_OPTIONS, PALETTE_OPTIONS, THEME_OPTIONS } from '../theme/themeConstants';
import { Button, IconButton } from '../../ui/Button';
import { Segmented, type SegmentedOption } from '../../ui/Segmented';
import { Seal } from './Seal';
import type { Accent, Mode, Palette as PaletteId, Theme } from '../theme/types';

interface AppearanceProps {
  theme: Theme;
  mode: Mode;
  palette: PaletteId;
  accent: Accent;
  onTheme: (theme: Theme) => void;
  onMode: (mode: Mode) => void;
  onPalette: (palette: PaletteId) => void;
  onAccent: (accent: Accent) => void;
}

/** Stays open while the reader tries options, so each change can be seen before the menu is closed. */
function AppearanceMenu({ theme, mode, palette, accent, onTheme, onMode, onPalette, onAccent }: AppearanceProps) {
  return (
    <Menu>
      <MenuTrigger aria-label="Appearance" title="Appearance" data-variant="icon">
        <Palette size={15} />
      </MenuTrigger>
      <MenuContent className="on-page" align="end" sideOffset={4}>
        <MenuRadioGroup name="theme" value={theme} onValueChange={(value) => onTheme(value)}>
          <MenuGroupLabel>Theme</MenuGroupLabel>
          {THEME_OPTIONS.map((option) => (
            <MenuRadioItem key={option.id} value={option.id}>
              <MenuItemIndicator keepMounted>
                <Check size={14} />
              </MenuItemIndicator>
              {option.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {theme === 'modern' && (
          <>
            <MenuSeparator />
            <MenuRadioGroup name="palette" value={palette} onValueChange={(value) => onPalette(value)}>
              <MenuGroupLabel>Colours</MenuGroupLabel>
              {PALETTE_OPTIONS.map((option) => (
                <MenuRadioItem key={option.id} value={option.id}>
                  <MenuItemIndicator keepMounted>
                    <Check size={14} />
                  </MenuItemIndicator>
                  {option.name}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
            <MenuRadioGroup name="mode" value={mode} onValueChange={(value) => onMode(value)}>
              <MenuGroupLabel>Mode</MenuGroupLabel>
              {MODE_OPTIONS.map((option) => (
                <MenuRadioItem key={option.id} value={option.id}>
                  <MenuItemIndicator keepMounted>
                    <Check size={14} />
                  </MenuItemIndicator>
                  {option.name}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </>
        )}
        <MenuSeparator />
        <MenuRadioGroup name="accent" value={accent} onValueChange={(value) => onAccent(value)}>
          <MenuGroupLabel>Accent</MenuGroupLabel>
          {ACCENT_OPTIONS.map((option) => (
            <MenuRadioItem key={option.id} value={option.id}>
              <MenuItemIndicator keepMounted>
                <Check size={14} />
              </MenuItemIndicator>
              <span className="accent-swatch" data-accent={option.id} aria-hidden="true" />
              {option.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

interface TopBarProps extends AppearanceProps {
  readOnly: boolean;
  onToggleReadOnly: () => void;
}

type ViewChoice = 'columns' | 'page' | 'ledger';

const VIEW_OPTIONS: SegmentedOption<ViewChoice>[] = [
  { value: 'columns', label: 'Columns', title: 'The same sections as a tree of cards in columns' },
  { value: 'page', label: 'Document', title: 'One flowing page' },
  { value: 'ledger', label: 'Ledger' },
];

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

  const chooseView = (next: ViewChoice) => {
    if (next === 'ledger') setView('ledger');
    else setLayout(next);
  };

  return (
    <header className="topbar on-chrome">
      <IconButton label="Toggle the contents column" tooltip="Contents ( [ )" pressed={contentsOpen} onClick={toggleContents}>
        <PanelLeft size={15} />
      </IconButton>
      <Seal />
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="font-semibold tracking-tight" title="Just according to keikaku. (Translator’s note: keikaku means plan.)">
          Sakuban
        </span>
        {info && <span className="truncate text-ink-3">{info.name}</span>}
      </div>

      <Segmented<ViewChoice>
        label="View"
        className="ml-3"
        value={view === 'ledger' ? 'ledger' : layout}
        onValueChange={chooseView}
        options={VIEW_OPTIONS}
      />

      <div className="ml-auto flex items-center gap-2">
        {phase === 'ready' && !connected && (
          <span className="ui-chip border-transparent text-warn" title="The connection to the Sakuban server dropped. Reconnecting.">
            <WifiOff size={12} /> Reconnecting
          </span>
        )}
        {active > 0 && (
          <Button variant="chip" title="Open the ledger" onClick={() => setView('ledger')}>
            <span className="ui-dot" data-run="running" />
            {plural(active, 'run')} in progress
          </Button>
        )}
        {git && (
          <Button
            variant="chip"
            className="max-w-[16rem]"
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
          </Button>
        )}
        <Button variant="chip" title="Find a chapter or section" onClick={() => setSwitcherOpen(true)}>
          <Search size={12} />
          <span className="hidden md:inline">Find</span>
          <span className="num text-[10.5px] opacity-70">⌘K</span>
        </Button>
        <IconButton
          label="Reading mode"
          tooltip={readOnly ? 'Reading mode is on: the document cannot be changed' : 'Reading mode'}
          pressed={readOnly}
          onClick={onToggleReadOnly}
        >
          <BookOpen size={15} />
        </IconButton>
        <AppearanceMenu {...appearance} />
        <IconButton
          label="Toggle the margin column"
          tooltip="Margin ( ] )"
          pressed={marginOpen && view === 'document'}
          onClick={() => (view === 'document' ? toggleMargin() : openMargin())}
        >
          <PanelRight size={15} />
        </IconButton>
      </div>
    </header>
  );
}
