import React from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Sparkles, Trash2 } from 'lucide-react';
import { CARD_ROLES, CARD_STATUSES, CardRole, CardStatus, DocumentMode } from '../../../types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ROLE_META, STATUS_META } from './cardStyles';

export interface CardToolbarProps {
  status: CardStatus;
  role?: CardRole;
  documentMode: DocumentMode;
  isDocRoot?: boolean;
  hierarchicalNumber?: string;
  charLength: number;
  tokenEstimate: number;
  childCount: number;
  showActions: boolean;
  onUpdateStatus: (status: CardStatus) => void;
  onUpdateRole: (role: CardRole) => void;
  onMoveOrder: (direction: 'up' | 'down') => void;
  onDelete: () => void;
  onAddSibling: () => void;
  onAddChild: () => void;
  onOpenDecompose?: () => void;
}

function IconAction({ label, onClick, children, destructive }: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  destructive?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className={cn('text-muted-foreground', destructive && 'hover:text-destructive')}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export const CardToolbar: React.FC<CardToolbarProps> = ({
  status,
  role,
  documentMode,
  isDocRoot = false,
  hierarchicalNumber,
  tokenEstimate,
  showActions,
  onUpdateStatus,
  onUpdateRole,
  onMoveOrder,
  onDelete,
  onOpenDecompose,
}) => {
  const agentic = documentMode === 'agentic';
  const statusMeta = STATUS_META[status] ?? STATUS_META.draft;

  return (
    <div className="flex items-center gap-1.5 mb-2 min-h-6" onClick={(e) => e.stopPropagation()}>
      {hierarchicalNumber && (
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{hierarchicalNumber}</span>
      )}

      {!isDocRoot && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Badge asChild variant="outline" className={cn('cursor-pointer gap-1.5', statusMeta.badge)}>
              <button type="button" aria-label={`Status: ${statusMeta.label}`}>
                <span className={cn('size-1.5 rounded-full', statusMeta.dot)} />
                {statusMeta.label}
                <ChevronDown className="size-3 opacity-60" />
              </button>
            </Badge>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {CARD_STATUSES.map((s) => (
              <DropdownMenuItem key={s} onSelect={() => onUpdateStatus(s)}>
                <span className={cn('size-2 rounded-full', STATUS_META[s].dot)} />
                {STATUS_META[s].label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {!isDocRoot && agentic && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Badge
              asChild
              variant="outline"
              className={cn('cursor-pointer', role ? ROLE_META[role].badge : 'text-muted-foreground border-dashed')}
            >
              <button type="button" aria-label={`Role: ${role ?? 'none'}`}>
                {role ? ROLE_META[role].label : 'Role'}
              </button>
            </Badge>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {CARD_ROLES.map((r) => (
              <DropdownMenuItem key={r} onSelect={() => onUpdateRole(r)}>
                {ROLE_META[r].label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <div className="flex-1" />

      {agentic && (
        <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground" title="Approximate tokens">
          ~{tokenEstimate} tkn
        </span>
      )}

      {!isDocRoot && (
        <div
          className={cn(
            'flex items-center transition-opacity',
            showActions ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          )}
        >
          {agentic && onOpenDecompose && (
            <IconAction label="Decompose into sub-cards" onClick={onOpenDecompose}>
              <Sparkles />
            </IconAction>
          )}
          <IconAction label="Move up" onClick={() => onMoveOrder('up')}>
            <ArrowUp />
          </IconAction>
          <IconAction label="Move down" onClick={() => onMoveOrder('down')}>
            <ArrowDown />
          </IconAction>
          <IconAction label="Delete card" onClick={onDelete} destructive>
            <Trash2 />
          </IconAction>
        </div>
      )}
    </div>
  );
};
