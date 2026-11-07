import React from 'react';
import { Check } from 'lucide-react';
import { ActiveHighlightStyle, DocumentMode } from '../../types';
import { CanvasTheme, THEME_OPTIONS } from '../theme';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: CanvasTheme;
  onThemeChange: (theme: CanvasTheme) => void;
  highlight: ActiveHighlightStyle;
  onHighlightChange: (style: ActiveHighlightStyle) => void;
  mode: DocumentMode;
  onModeChange: (mode: DocumentMode) => void;
  readOnly: boolean;
  onReadOnlyChange: () => void;
}

const HIGHLIGHTS: Array<{ id: ActiveHighlightStyle; color: string }> = [
  { id: 'blue', color: 'oklch(0.58 0.2 260)' },
  { id: 'emerald', color: 'oklch(0.62 0.15 160)' },
  { id: 'violet', color: 'oklch(0.58 0.22 295)' },
  { id: 'amber', color: 'oklch(0.72 0.16 70)' },
];

export const SHORTCUTS: Array<[string[], string]> = [
  [['⌘', 'K'], 'Search cards or run a command'],
  [['⌘', '⇧', 'F'], 'Search panel'],
  [['⌘', '⇧', 'E'], 'Files panel'],
  [['⌘', '⇧', 'O'], 'Outline panel'],
  [['⌘', 'B'], 'Toggle sidebar'],
  [['⌘', 'I'], 'Toggle inspector'],
  [['⌘', 'O'], 'Open spec file (desktop)'],
  [['⌘', ','], 'Settings'],
  [['↑', '↓'], 'Previous / next sibling card'],
  [['←', '→'], 'Parent / first child card'],
  [['↵'], 'Edit the selected card'],
  [['⌘', '↵'], 'New sibling card (or save while editing)'],
  [['⌘', '→'], 'New child card'],
  [['⌘', 'A'], 'Select the document'],
  [['⌘', '⌫'], 'Delete the selected card'],
  [['Esc'], 'Cancel editing'],
  [['[['], 'Link to another card while editing'],
  [['Space'], 'Hold and drag to pan the canvas'],
];

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  onOpenChange,
  theme,
  onThemeChange,
  highlight,
  onHighlightChange,
  mode,
  onModeChange,
  readOnly,
  onReadOnlyChange,
}) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>Appearance and editing preferences are saved on this device.</DialogDescription>
      </DialogHeader>
      <Tabs defaultValue="appearance">
        <TabsList>
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          <TabsTrigger value="editing">Editing</TabsTrigger>
          <TabsTrigger value="shortcuts">Shortcuts</TabsTrigger>
        </TabsList>

        <TabsContent value="appearance" className="space-y-5 pt-3">
          <div className="space-y-2">
            <Label>Theme</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {THEME_OPTIONS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onThemeChange(t.id)}
                  className={cn(
                    'relative rounded-lg border p-3 text-left transition-colors hover:bg-accent cursor-pointer',
                    theme === t.id && 'border-primary ring-2 ring-primary/20'
                  )}
                >
                  <div className="mb-2 flex gap-1">
                    {t.swatches.map((c) => (
                      <span key={c} className="size-4 rounded-full border" style={{ background: c }} />
                    ))}
                  </div>
                  <div className="text-sm font-medium">{t.name}</div>
                  <div className="text-xs text-muted-foreground">{t.tag}</div>
                  {theme === t.id && <Check className="absolute top-2 right-2 size-4 text-primary" />}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-2">
            <Label>Focused card accent</Label>
            <ToggleGroup type="single" variant="outline" value={highlight} onValueChange={(v) => v && onHighlightChange(v as ActiveHighlightStyle)}>
              {HIGHLIGHTS.map((h) => (
                <ToggleGroupItem key={h.id} value={h.id} className="gap-2 capitalize">
                  <span className="size-3 rounded-full" style={{ background: h.color }} />
                  {h.id}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </TabsContent>

        <TabsContent value="editing" className="space-y-4 pt-3">
          <div className="space-y-2">
            <Label>Document mode</Label>
            <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(v) => v && onModeChange(v as DocumentMode)}>
              <ToggleGroupItem value="plain">Plain outliner</ToggleGroupItem>
              <ToggleGroupItem value="agentic">Agentic</ToggleGroupItem>
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">
              Agentic mode shows card roles, token estimates and decomposition. It is stored in the spec file.
            </p>
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <Label htmlFor="reading-mode">Reading mode</Label>
              <p className="text-xs text-muted-foreground">Hide editing controls and borders for distraction-free reading.</p>
            </div>
            <Switch id="reading-mode" checked={readOnly} onCheckedChange={onReadOnlyChange} />
          </div>
        </TabsContent>

        <TabsContent value="shortcuts" className="pt-3">
          <div className="thin-scrollbar grid max-h-[50vh] gap-x-6 gap-y-2 overflow-y-auto sm:grid-cols-2">
            {SHORTCUTS.map(([keys, label]) => (
              <div key={label} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <span className="flex gap-1">
                  {keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </DialogContent>
  </Dialog>
);
