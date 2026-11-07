import React, { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, CircleDot, Focus, HardDrive, Loader2, Lock, Palette, Sparkles, XCircle } from 'lucide-react';
import { DocumentMode, DocumentState, DOC_ROOT_ID } from '../../types';
import { isClaimActive, summarizeProgress } from '../../lib/specOps';
import { calculateBranchTokens } from '../../lib/contextCompiler';
import { CanvasTheme, THEME_OPTIONS } from '../theme';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type SaveStatus = 'clean' | 'dirty' | 'saving' | 'error';

interface StatusBarProps {
  doc: DocumentState;
  activeCardId: string;
  saveStatus: SaveStatus;
  storageLabel: string;
  warningCount: number;
  onShowWarnings: () => void;
  mode: DocumentMode;
  onModeChange: (mode: DocumentMode) => void;
  theme: CanvasTheme;
  onThemeChange: (theme: CanvasTheme) => void;
  onSelectCard: (id: string) => void;
  focusBranch?: boolean;
  onExitFocus?: () => void;
}

const item = 'inline-flex h-full shrink-0 items-center gap-1 whitespace-nowrap px-2 hover:bg-accent hover:text-accent-foreground cursor-default';

export const StatusBar: React.FC<StatusBarProps> = ({
  doc,
  activeCardId,
  saveStatus,
  storageLabel,
  warningCount,
  onShowWarnings,
  mode,
  onModeChange,
  theme,
  onThemeChange,
  onSelectCard,
  focusBranch,
  onExitFocus,
}) => {
  const progress = useMemo(() => summarizeProgress(doc), [doc]);
  const claims = useMemo(() => Object.values(doc.cards).filter((c) => isClaimActive(c)), [doc.cards]);
  const active = activeCardId !== DOC_ROOT_ID ? doc.cards[activeCardId] : undefined;
  const branchTokens = useMemo(() => calculateBranchTokens(activeCardId, doc.cards), [activeCardId, doc.cards]);

  return (
    <footer className="flex h-7 shrink-0 items-stretch border-t bg-sidebar text-[11px] text-muted-foreground select-none">
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={cn(item, saveStatus === 'error' && 'text-destructive')}>
            {saveStatus === 'error' ? (
              <XCircle className="size-3" />
            ) : saveStatus === 'saving' || saveStatus === 'dirty' ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <CheckCircle2 className="size-3 text-emerald-600 dark:text-emerald-400" />
            )}
            {saveStatus === 'error' ? 'Save failed' : saveStatus === 'clean' ? 'Saved' : 'Saving…'}
          </span>
        </TooltipTrigger>
        <TooltipContent>Changes save automatically</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <span className={cn(item, 'min-w-0 max-w-[40vw] shrink')}>
            <HardDrive className="size-3 shrink-0" />
            <span className="truncate">{storageLabel}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{storageLabel}</TooltipContent>
      </Tooltip>

      {warningCount > 0 && (
        <button type="button" className={cn(item, 'text-amber-600 dark:text-amber-400 cursor-pointer')} onClick={onShowWarnings}>
          <AlertTriangle className="size-3" />
          {warningCount} {warningCount === 1 ? 'warning' : 'warnings'}
        </button>
      )}

      <div className="flex-1" />

      {focusBranch && (
        <button type="button" className={cn(item, 'cursor-pointer text-primary')} onClick={onExitFocus}>
          <Focus className="size-3" />
          Branch focus · Z to exit
        </button>
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <span className={item}>
            <CircleDot className="size-3" />
            {progress.byStatus.done}/{progress.total} done · {progress.workable} ready
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {Object.entries(progress.byStatus)
            .map(([s, n]) => `${s}: ${n}`)
            .join(' · ')}
        </TooltipContent>
      </Tooltip>

      {claims.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={cn(item, 'cursor-pointer')}>
              <Lock className="size-3" />
              {claims.length} claimed
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top">
            <DropdownMenuLabel>Active claims</DropdownMenuLabel>
            {claims.map((c) => (
              <DropdownMenuItem key={c.id} onSelect={() => onSelectCard(c.id)} className="gap-2">
                <span className="font-mono">{c.owner}</span>
                <span className="truncate text-muted-foreground">{c.title}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <span className={cn(item, 'font-mono')}>
        {active ? `${active.id} · r${active.rev ?? 0}` : 'document'} · ~{branchTokens} tkn
      </span>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={cn(item, 'cursor-pointer')}>
            <Sparkles className="size-3" />
            {mode === 'agentic' ? 'Agentic' : 'Plain'}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top">
          <DropdownMenuLabel>Document mode</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={mode} onValueChange={(v) => onModeChange(v as DocumentMode)}>
            <DropdownMenuRadioItem value="plain">Plain outliner</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="agentic">Agentic (roles, tokens, decompose)</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={cn(item, 'cursor-pointer')} aria-label="Theme">
            <Palette className="size-3" />
            {THEME_OPTIONS.find((t) => t.id === theme)?.name ?? theme}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top">
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={theme} onValueChange={(v) => onThemeChange(v as CanvasTheme)}>
            {THEME_OPTIONS.map((t) => (
              <DropdownMenuRadioItem key={t.id} value={t.id} className="gap-2">
                <span className="flex">
                  {t.swatches.slice(0, 3).map((c) => (
                    <span key={c} className="-ml-0.5 size-3 rounded-full border border-background first:ml-0" style={{ background: c }} />
                  ))}
                </span>
                {t.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </footer>
  );
};
