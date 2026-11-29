import { Fragment } from 'react';
import { BookOpen, Check, GitBranch, Keyboard, Palette, PanelLeft, PanelRight, Search, WifiOff } from 'lucide-react';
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
import { openMargin, openRun, select, setLayout, setShortcutSheetOpen, setSwitcherOpen, toggleContents, toggleMargin } from '../../store/actions';
import { getState, useApp } from '../../store/store';
import type { Run, SpecWorkspace } from '../../core';
import { isActive, runLabel } from '../../lib/runs';
import { plural } from '../../lib/format';
import { ACCENT_OPTIONS, MODE_OPTIONS, PALETTE_OPTIONS, type Palette as PaletteId } from '../theme/appearance';
import type { Accent, Mode } from '../theme/types';
import { Button, IconButton } from '../../ui/Button';
import { Menu as OptionsMenu, type MenuItem } from '../../ui/Menu';
import { Segmented, type SegmentedOption } from '../../ui/Segmented';
import { Seal } from './Seal';

interface AppearanceProps {
  mode: Mode;
  palette: PaletteId;
  accent: Accent;
  onMode: (mode: Mode) => void;
  onPalette: (palette: PaletteId) => void;
  onAccent: (accent: Accent) => void;
}

export function AppearanceMenu({ mode, palette, accent, onMode, onPalette, onAccent }: AppearanceProps) {
  const groups: Array<{
    name: string;
    label: string;
    value: string;
    onChange: (value: any) => void;
    options: ReadonlyArray<{ id: string; name: string }>;
  }> = [
    { name: 'palette', label: 'Colours', value: palette, onChange: (value: string) => onPalette(value as PaletteId), options: PALETTE_OPTIONS },
    { name: 'mode', label: 'Mode', value: mode, onChange: (value: string) => onMode(value as Mode), options: MODE_OPTIONS },
    { name: 'accent', label: 'Accent', value: accent, onChange: (value: string) => onAccent(value as Accent), options: ACCENT_OPTIONS },
  ];

  return (
    <Menu>
      <MenuTrigger aria-label="Appearance" title="Appearance" data-variant="icon">
        <Palette size={15} />
      </MenuTrigger>
      <MenuContent className="on-page" align="end" sideOffset={4}>
        {groups.map((group, index) => (
          <Fragment key={group.name}>
            {index > 0 && <MenuSeparator />}
            <MenuRadioGroup name={group.name} value={group.value} onValueChange={group.onChange}>
              <MenuGroupLabel>{group.label}</MenuGroupLabel>
              {group.options.map((option) => (
                <MenuRadioItem key={option.id} value={option.id}>
                  <MenuItemIndicator keepMounted>
                    <Check size={14} />
                  </MenuItemIndicator>
                  {group.name === 'accent' && <span className="accent-swatch" data-accent={option.id} aria-hidden="true" />}
                  {option.name}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </Fragment>
        ))}
      </MenuContent>
    </Menu>
  );
}

interface TopBarProps extends AppearanceProps {
  readOnly: boolean;
  onToggleReadOnly: () => void;
}

type ViewChoice = 'columns' | 'page';

const VIEW_OPTIONS: SegmentedOption<ViewChoice>[] = [
  { value: 'columns', label: 'Columns', title: 'The same sections as a tree of cards in columns' },
  { value: 'page', label: 'Document', title: 'One flowing page' },
];

function openActiveRun(run: Run): void {
  if (getState().spec.sectionByRef.has(run.sectionRef)) select(run.sectionRef, { scroll: true });
  openMargin('runs');
  openRun(run.id);
}

function activeRunItems(active: Run[], spec: SpecWorkspace): MenuItem[] {
  const seen = new Map<string, number>();
  return active.map((run) => {
    const title = spec.sectionByRef.get(run.sectionRef)?.title ?? run.sectionTitle;
    const base = `${title} · ${runLabel(run)}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { label: count === 1 ? base : `${base} (${count})`, onSelect: () => openActiveRun(run) };
  });
}

export function TopBar({ readOnly, onToggleReadOnly, ...appearance }: TopBarProps) {
  const info = useApp((s) => s.info);
  const git = useApp((s) => s.git);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  const spec = useApp((s) => s.spec);
  const runs = useApp((s) => s.runs);
  const connected = useApp((s) => s.connected);
  const phase = useApp((s) => s.phase);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);
  const activeRuns = runs.filter(isActive);
  const onlyActive = activeRuns.length === 1 ? activeRuns[0] : null;
  const dirty = git?.dirtySpecFiles.length ?? 0;

  const chooseView = (next: ViewChoice) => setLayout(next);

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
        value={view === 'compare' ? null : layout}
        onValueChange={chooseView}
        options={VIEW_OPTIONS}
      />

      <div className="ml-auto flex items-center gap-2">
        {phase === 'ready' && !connected && (
          <span className="ui-chip topbar-reconnecting" title="The connection to the Sakuban server dropped. Reconnecting.">
            <WifiOff size={12} /> Reconnecting
          </span>
        )}
        {onlyActive && (
          <Button variant="chip" title="Open the run in progress" onClick={() => openActiveRun(onlyActive)}>
            <span className="ui-dot" data-run="running" />
            {plural(activeRuns.length, 'run')} in progress
          </Button>
        )}
        {activeRuns.length > 1 && (
          <OptionsMenu
            label={`${plural(activeRuns.length, 'run')} in progress`}
            trigger={
              <>
                <span className="ui-dot" data-run="running" />
                <span>{plural(activeRuns.length, 'run')} in progress</span>
              </>
            }
            items={activeRunItems(activeRuns, spec)}
            triggerVariant="chip"
          />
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
          <span className="num text-[10.5px]">⌘K</span>
        </Button>
        <IconButton label="Keyboard shortcuts" tooltip="Keyboard shortcuts ( ? )" onClick={() => setShortcutSheetOpen(true)}>
          <Keyboard size={15} />
        </IconButton>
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
