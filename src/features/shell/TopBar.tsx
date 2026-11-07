import React from 'react';
import {
  BookOpen,
  Download,
  FileCode,
  FilePlus2,
  FolderOpen,
  MoreHorizontal,
  PanelRight,
  RotateCcw,
  Save,
  Search,
  Settings,
} from 'lucide-react';
import { CardNode, DOC_ROOT_ID } from '../../types';
import { getActiveLineage } from '../../machines/workspaceMachine';
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Toggle } from '@/components/ui/toggle';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface TopBarProps {
  documentTitle: string;
  cards: Record<string, CardNode>;
  activeCardId: string;
  onSelectCard: (id: string) => void;
  readOnly: boolean;
  onToggleReadOnly: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  onOpenRawMarkdown: () => void;
  onExportMarkdown: () => void;
  onResetSample: () => void;
  onOpenSpecFile?: () => void;
  onSaveSpecFileAs?: () => void;
  onNewSpecFile?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  documentTitle,
  cards,
  activeCardId,
  onSelectCard,
  readOnly,
  onToggleReadOnly,
  inspectorOpen,
  onToggleInspector,
  onOpenCommandPalette,
  onOpenSettings,
  onOpenRawMarkdown,
  onExportMarkdown,
  onResetSample,
  onOpenSpecFile,
  onSaveSpecFileAs,
  onNewSpecFile,
}) => {
  const lineage = activeCardId === DOC_ROOT_ID ? [] : getActiveLineage(activeCardId, cards).map((id) => cards[id]);
  // Keep the breadcrumb short: first ancestor, an ellipsis, then the last two.
  const shown = lineage.length > 3 ? [lineage[0], null, ...lineage.slice(-2)] : lineage;

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b bg-background px-2">
      <SidebarTrigger />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />

      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className="min-w-0">
            {lineage.length === 0 ? (
              <BreadcrumbPage className="truncate font-medium">{documentTitle}</BreadcrumbPage>
            ) : (
              <BreadcrumbLink asChild className="truncate">
                <button type="button" onClick={() => onSelectCard(DOC_ROOT_ID)} className="max-w-48 truncate cursor-pointer">
                  {documentTitle}
                </button>
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          {shown.map((card, i) => (
            <React.Fragment key={card?.id ?? `gap-${i}`}>
              <BreadcrumbSeparator />
              <BreadcrumbItem className="min-w-0">
                {card === null ? (
                  <BreadcrumbEllipsis />
                ) : card.id === activeCardId ? (
                  <BreadcrumbPage className="max-w-64 truncate">{card.title}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <button type="button" onClick={() => onSelectCard(card.id)} className="max-w-40 truncate cursor-pointer">
                      {card.title}
                    </button>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </React.Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>

      <Button
        variant="outline"
        size="sm"
        onClick={onOpenCommandPalette}
        className="hidden w-56 justify-start text-muted-foreground md:flex"
      >
        <Search />
        Search or run a command…
        <Kbd className="ml-auto">⌘K</Kbd>
      </Button>

      <Tooltip>
        <TooltipTrigger asChild>
          <Toggle size="sm" pressed={readOnly} onPressedChange={onToggleReadOnly} aria-label="Reading mode">
            <BookOpen />
          </Toggle>
        </TooltipTrigger>
        <TooltipContent>Reading mode</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Toggle size="sm" pressed={inspectorOpen} onPressedChange={onToggleInspector} aria-label="Inspector">
            <PanelRight />
          </Toggle>
        </TooltipTrigger>
        <TooltipContent>
          Inspector <span className="opacity-70">⌘I</span>
        </TooltipContent>
      </Tooltip>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More actions">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {onNewSpecFile && (
            <DropdownMenuItem onSelect={onNewSpecFile}>
              <FilePlus2 />
              New spec file…
            </DropdownMenuItem>
          )}
          {onOpenSpecFile && (
            <DropdownMenuItem onSelect={onOpenSpecFile}>
              <FolderOpen />
              Open spec file…
              <DropdownMenuShortcut>⌘O</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
          {onSaveSpecFileAs && (
            <DropdownMenuItem onSelect={onSaveSpecFileAs}>
              <Save />
              Save as…
              <DropdownMenuShortcut>⌘⇧S</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
          {(onOpenSpecFile || onSaveSpecFileAs) && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={onOpenRawMarkdown}>
            <FileCode />
            Edit raw Markdown…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onExportMarkdown}>
            <Download />
            Download .md
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onOpenSettings}>
            <Settings />
            Settings
            <DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onResetSample}>
            <RotateCcw />
            Replace with sample spec…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
};
