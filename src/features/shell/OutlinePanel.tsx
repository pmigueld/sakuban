import React, { useMemo, useState } from 'react';
import { ChevronRight, Lock } from 'lucide-react';
import { CardNode, DocumentState, DOC_ROOT_ID } from '../../types';
import { getActiveLineage } from '../../machines/workspaceMachine';
import { isClaimActive, summarizeProgress } from '../../lib/specOps';
import { STATUS_META } from '../outliner/card/cardStyles';
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

interface OutlinePanelProps {
  doc: DocumentState;
  activeCardId: string;
  onSelectCard: (id: string) => void;
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({ doc, activeCardId, onSelectCard }) => {
  const children = useMemo(() => {
    const map = new Map<string | null, CardNode[]>();
    for (const c of Object.values(doc.cards)) {
      const key = c.parentId && doc.cards[c.parentId] ? c.parentId : null;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(c);
    }
    for (const list of map.values()) list.sort((a, b) => a.order - b.order);
    return map;
  }, [doc.cards]);

  const lineage = useMemo(() => new Set(getActiveLineage(activeCardId, doc.cards)), [activeCardId, doc.cards]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const progress = useMemo(() => summarizeProgress(doc), [doc]);
  const donePct = progress.total ? Math.round((progress.byStatus.done / progress.total) * 100) : 0;

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderCard = (card: CardNode): React.ReactNode => {
    const kids = children.get(card.id) ?? [];
    // Expanded unless the user collapsed it; always open along the active lineage.
    const open = kids.length > 0 && (!collapsed.has(card.id) || lineage.has(card.id));
    return (
      <SidebarMenuItem key={card.id}>
        <SidebarMenuButton
          size="sm"
          isActive={card.id === activeCardId}
          onClick={() => onSelectCard(card.id)}
          title={`${card.title} (${STATUS_META[card.status].label})`}
          className="pr-1"
        >
          {kids.length > 0 ? (
            <span
              role="button"
              aria-label={open ? 'Collapse' : 'Expand'}
              onClick={(e) => {
                e.stopPropagation();
                toggle(card.id);
              }}
              className="-ml-1 grid size-4 shrink-0 place-items-center rounded-sm hover:bg-sidebar-accent"
            >
              <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
            </span>
          ) : (
            <span className="-ml-1 size-4 shrink-0" />
          )}
          <span className={cn('size-2 shrink-0 rounded-full', STATUS_META[card.status].dot)} />
          <span className={cn('truncate', card.status === 'done' && 'text-muted-foreground')}>{card.title}</span>
          {isClaimActive(card) && <Lock className="ml-auto size-3 text-muted-foreground" />}
        </SidebarMenuButton>
        {open && <SidebarMenuSub className="mr-0 pr-0">{kids.map(renderCard)}</SidebarMenuSub>}
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Outline</SidebarGroupLabel>
      <SidebarGroupContent>
        <button
          type="button"
          onClick={() => onSelectCard(DOC_ROOT_ID)}
          className={cn(
            'mb-2 w-full rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent cursor-pointer',
            activeCardId === DOC_ROOT_ID && 'bg-sidebar-accent'
          )}
        >
          <div className="truncate text-sm font-medium">{doc.title}</div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sidebar-accent">
            <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${donePct}%` }} />
          </div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            {progress.byStatus.done}/{progress.total} done · {progress.workable} ready to pick up
            {progress.claimed > 0 && ` · ${progress.claimed} claimed`}
          </div>
        </button>
        <SidebarMenu>{(children.get(null) ?? []).map(renderCard)}</SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
};
