import React from 'react';
import {
  ChevronRight,
  Download,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { WorkspaceEntry, baseName } from '../../lib/desktop';
import { WorkspaceApi } from '../workspace/useWorkspace';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { usePromptDialogs } from '@/components/app/usePromptDialogs';

interface ExplorerPanelProps {
  workspace: WorkspaceApi;
  /** Path of the spec currently open (desktop) or null for browser storage. */
  currentPath: string | null;
  onOpenFile: (path: string) => void;
  /** Called when the open file was renamed or trashed so the app can follow it. */
  onCurrentPathChanged: (path: string | null) => void;
  onImportMarkdown: () => void;
  onExportMarkdown: () => void;
  /** Web build with file access: where the open spec lives, and file pickers. */
  storageLabel?: string;
  onOpenFileDialog?: () => void;
  onNewFile?: () => void;
}

function HeaderAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} onClick={onClick} className="text-sidebar-foreground/70">
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export const ExplorerPanel: React.FC<ExplorerPanelProps> = ({
  workspace,
  currentPath,
  onOpenFile,
  onCurrentPathChanged,
  onImportMarkdown,
  onExportMarkdown,
  storageLabel,
  onOpenFileDialog,
  onNewFile,
}) => {
  const { prompt, confirm, dialogs } = usePromptDialogs();

  if (!workspace.available) {
    return (
      <SidebarGroup>
        <SidebarGroupLabel>Document</SidebarGroupLabel>
        <SidebarGroupContent className="space-y-3 px-2 text-xs text-muted-foreground">
          <p>
            {onOpenFileDialog
              ? storageLabel && storageLabel !== 'Browser storage'
                ? `Editing ${storageLabel.replace(/ \(opened in the browser\)$/, '')} on disk. Changes save to the file, and edits other programs make to it are merged in.`
                : 'This spec is saved in browser storage. Open a spec file to edit it on disk, where agents can edit it too.'
              : 'This spec is saved in browser storage. Use the desktop app to work with spec files and folders that agents can edit too.'}
          </p>
          <div className="flex flex-col gap-1.5">
            {onOpenFileDialog && (
              <Button variant="outline" size="sm" onClick={onOpenFileDialog}>
                <FolderOpen />
                Open spec file…
              </Button>
            )}
            {onNewFile && (
              <Button variant="outline" size="sm" onClick={onNewFile}>
                <FilePlus2 />
                New spec file…
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={onImportMarkdown}>
              <Upload />
              Import / edit Markdown
            </Button>
            <Button variant="outline" size="sm" onClick={onExportMarkdown}>
              <Download />
              Download .md
            </Button>
          </div>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  }

  const newSpec = async (dir: string) => {
    const name = await prompt({ title: 'New spec', defaultValue: 'SPEC.md', confirmLabel: 'Create' });
    if (!name) return;
    const path = await workspace.createSpec(dir, name).catch(() => null);
    if (path) onOpenFile(path);
  };
  const newFolder = async (dir: string) => {
    const name = await prompt({ title: 'New folder', placeholder: 'Folder name', confirmLabel: 'Create' });
    if (name) await workspace.createFolder(dir, name).catch(() => null);
  };
  const rename = async (entry: WorkspaceEntry) => {
    const name = await prompt({ title: `Rename ${entry.isDir ? 'folder' : 'file'}`, defaultValue: entry.name, confirmLabel: 'Rename' });
    if (!name || name === entry.name) return;
    const target = await workspace.rename(entry.path, name).catch(() => null);
    if (!target || !currentPath) return;
    if (currentPath === entry.path) onCurrentPathChanged(target);
    else if (entry.isDir && currentPath.startsWith(entry.path + '/')) onCurrentPathChanged(target + currentPath.slice(entry.path.length));
  };
  const trash = async (entry: WorkspaceEntry) => {
    const ok = await confirm({
      title: `Move “${entry.name}” to the Trash?`,
      description: entry.isDir ? 'The folder and everything in it can be restored from the Trash.' : 'You can restore it from the Trash.',
      confirmLabel: 'Move to Trash',
      destructive: true,
    });
    if (!ok) return;
    await workspace.trash(entry.path).catch(() => null);
    if (currentPath && (currentPath === entry.path || currentPath.startsWith(entry.path + '/'))) onCurrentPathChanged(null);
  };

  const itemMenu = (entry: WorkspaceEntry) => (
    <ContextMenuContent className="w-52">
      {entry.isDir ? (
        <>
          <ContextMenuItem onSelect={() => newSpec(entry.path)}>
            <FilePlus2 />
            New spec here
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => newFolder(entry.path)}>
            <FolderPlus />
            New folder here
          </ContextMenuItem>
        </>
      ) : (
        <ContextMenuItem onSelect={() => onOpenFile(entry.path)}>
          <FileText />
          Open
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => rename(entry)}>
        <Pencil />
        Rename…
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => workspace.reveal(entry.path).catch(() => null)}>
        <ExternalLink />
        Reveal in Finder
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={() => trash(entry)}>
        <Trash2 />
        Move to Trash
      </ContextMenuItem>
    </ContextMenuContent>
  );

  const renderEntry = (entry: WorkspaceEntry): React.ReactNode => {
    if (entry.isDir) {
      const containsCurrent = !!currentPath?.startsWith(entry.path + '/');
      return (
        <SidebarMenuItem key={entry.path}>
          <Collapsible defaultOpen={containsCurrent} className="group/folder">
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton size="sm">
                    <ChevronRight className="transition-transform group-data-[state=open]/folder:rotate-90" />
                    <Folder />
                    <span className="truncate">{entry.name}</span>
                  </SidebarMenuButton>
                </CollapsibleTrigger>
              </ContextMenuTrigger>
              {itemMenu(entry)}
            </ContextMenu>
            <CollapsibleContent>
              <SidebarMenuSub className="mr-0 pr-0">{entry.children.map(renderEntry)}</SidebarMenuSub>
            </CollapsibleContent>
          </Collapsible>
        </SidebarMenuItem>
      );
    }
    return (
      <SidebarMenuItem key={entry.path}>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <SidebarMenuButton size="sm" isActive={entry.path === currentPath} onClick={() => onOpenFile(entry.path)} title={entry.path}>
              <FileText />
              <span className="truncate">{entry.name}</span>
            </SidebarMenuButton>
          </ContextMenuTrigger>
          {itemMenu(entry)}
        </ContextMenu>
      </SidebarMenuItem>
    );
  };

  const recent = workspace.recent.filter((p) => p !== currentPath).slice(0, 5);

  return (
    <>
      {dialogs}
      <SidebarGroup>
        <SidebarGroupLabel className="pr-0">
          <span className="flex-1 truncate" title={workspace.root ?? undefined}>
            {workspace.root ? baseName(workspace.root) : 'Folder'}
          </span>
          {workspace.root && (
            <span className="flex items-center">
              <HeaderAction label="New spec" onClick={() => newSpec(workspace.root!)}>
                <FilePlus2 />
              </HeaderAction>
              <HeaderAction label="New folder" onClick={() => newFolder(workspace.root!)}>
                <FolderPlus />
              </HeaderAction>
              <HeaderAction label="Refresh" onClick={() => workspace.refresh()}>
                <RefreshCw className={workspace.loading ? 'animate-spin' : ''} />
              </HeaderAction>
              <HeaderAction label="Close folder" onClick={workspace.closeFolder}>
                <X />
              </HeaderAction>
            </span>
          )}
        </SidebarGroupLabel>
        <SidebarGroupContent>
          {!workspace.root ? (
            <div className="space-y-2 px-2 py-1 text-xs text-muted-foreground">
              <p>Open a project folder to browse, create and organize its spec files.</p>
              <Button size="sm" className="w-full" onClick={workspace.openFolder}>
                <FolderOpen />
                Open folder…
              </Button>
            </div>
          ) : workspace.error ? (
            <p className="px-2 text-xs text-destructive">{workspace.error}</p>
          ) : workspace.tree.length === 0 ? (
            <div className="space-y-2 px-2 py-1 text-xs text-muted-foreground">
              <p>No Markdown specs in this folder yet.</p>
              <Button size="sm" variant="outline" className="w-full" onClick={() => newSpec(workspace.root!)}>
                <FilePlus2 />
                Create SPEC.md
              </Button>
            </div>
          ) : (
            <SidebarMenu>{workspace.tree.map(renderEntry)}</SidebarMenu>
          )}
        </SidebarGroupContent>
      </SidebarGroup>

      {recent.length > 0 && (
        <SidebarGroup>
          <SidebarGroupLabel>Recent</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {recent.map((path) => (
                <SidebarMenuItem key={path}>
                  <SidebarMenuButton size="sm" onClick={() => onOpenFile(path)} title={path}>
                    <History />
                    <span className="truncate">{baseName(path)}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      )}
    </>
  );
};
