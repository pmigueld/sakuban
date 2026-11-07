import React from 'react';
import { FolderTree, ListTree, Search, Settings } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail } from '@/components/ui/sidebar';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export type SidebarView = 'files' | 'outline' | 'search';

interface AppSidebarProps {
  view: SidebarView;
  onViewChange: (view: SidebarView) => void;
  onOpenSettings: () => void;
  files: React.ReactNode;
  outline: React.ReactNode;
  search: React.ReactNode;
}

const VIEWS: Array<{ id: SidebarView; label: string; shortcut: string; icon: React.ReactNode }> = [
  { id: 'files', label: 'Files', shortcut: '⌘⇧E', icon: <FolderTree /> },
  { id: 'outline', label: 'Outline', shortcut: '⌘⇧O', icon: <ListTree /> },
  { id: 'search', label: 'Search', shortcut: '⌘⇧F', icon: <Search /> },
];

export const AppSidebar: React.FC<AppSidebarProps> = ({ view, onViewChange, onOpenSettings, files, outline, search }) => (
  <Sidebar collapsible="offcanvas">
    <SidebarHeader className="gap-3 pb-0">
      <div className="flex items-center gap-2 px-1 pt-1">
        <div className="grid size-7 place-items-center rounded-md bg-primary text-sm font-semibold text-primary-foreground">策</div>
        <div className="leading-tight">
          <div className="text-sm font-semibold">Sakuban</div>
          <div className="text-[11px] text-muted-foreground">Living specs</div>
        </div>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={view}
        onValueChange={(v) => v && onViewChange(v as SidebarView)}
        className="w-full"
      >
        {VIEWS.map((v) => (
          <Tooltip key={v.id}>
            <TooltipTrigger asChild>
              <ToggleGroupItem value={v.id} aria-label={v.label} className="flex-1 gap-1.5 text-xs">
                {v.icon}
                {v.label}
              </ToggleGroupItem>
            </TooltipTrigger>
            <TooltipContent>
              {v.label} <span className="opacity-70">{v.shortcut}</span>
            </TooltipContent>
          </Tooltip>
        ))}
      </ToggleGroup>
    </SidebarHeader>
    <SidebarContent className="thin-scrollbar">
      {view === 'files' ? files : view === 'outline' ? outline : search}
    </SidebarContent>
    <SidebarFooter>
      <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={onOpenSettings}>
        <Settings />
        Settings
        <span className="ml-auto font-mono text-[11px] opacity-70">⌘,</span>
      </Button>
    </SidebarFooter>
    <SidebarRail />
  </Sidebar>
);
