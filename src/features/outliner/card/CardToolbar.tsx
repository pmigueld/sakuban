import React, { useState } from 'react';
import { CardRole, CardStatus, DocumentMode } from '../../../types';
import { STATUS_CONFIG, ROLE_CONFIG } from './highlightStyles';
import { ChevronUp, ChevronDown, Trash2, Sparkles } from 'lucide-react';

export interface CardToolbarProps {
  status: CardStatus;
  role?: CardRole;
  documentMode: DocumentMode;
  isDocRoot?: boolean;
  hierarchicalNumber?: string;
  charLength: number;
  tokenEstimate: number;
  childCount: number;
  onUpdateStatus: (status: CardStatus) => void;
  onUpdateRole: (role: CardRole) => void;
  onMoveOrder: (direction: 'up' | 'down') => void;
  onDelete: () => void;
  onAddSibling?: () => void;
  onAddChild?: () => void;
  onOpenDecompose?: () => void;
}

export const CardToolbar: React.FC<CardToolbarProps> = ({
  status,
  role,
  documentMode,
  isDocRoot = false,
  hierarchicalNumber,
  charLength,
  tokenEstimate,
  childCount,
  onUpdateStatus,
  onUpdateRole,
  onMoveOrder,
  onDelete,
  onOpenDecompose,
}) => {
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [showRoleMenu, setShowRoleMenu] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const isPlainMode = documentMode === 'plain';
  const statusInfo = STATUS_CONFIG[status] || STATUS_CONFIG.draft;
  const currentRole = role || (documentMode === 'agentic' ? 'task' : undefined);
  const roleInfo = currentRole ? ROLE_CONFIG[currentRole] : null;

  if (isDocRoot) {
    if (isPlainMode) return null;
    return (
      <div className="flex items-center justify-between gap-1 mb-2 pb-1.5 border-b border-stone-200/70 dark:border-zinc-800/80 select-none">
        <span className="skeuo-recessed font-mono text-[10px] font-semibold text-amber-800 dark:text-amber-400 bg-amber-100/75 dark:bg-amber-950/70 px-1.5 py-0.5 rounded-[3px]">
          DOC
        </span>
        <span
          className="skeuo-recessed text-[10px] font-mono tabular-nums bg-stone-100/90 dark:bg-zinc-800/80 px-1.5 py-0.5 rounded-[3px] text-stone-500 dark:text-zinc-400"
          title={`${charLength} chars (~${tokenEstimate} tokens across document)`}
        >
          ~{tokenEstimate} tkn
        </span>
      </div>
    );
  }

  // Floating hover tools in Plain Outliner Mode
  if (isPlainMode) {
    return (
      <div
        className={`absolute top-2 right-2 flex items-center gap-1 transition-opacity z-20 ${
          confirmingDelete ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
      >
        {!confirmingDelete && (
          <div className="flex items-center gap-0.5 bg-white/90 dark:bg-zinc-800/90 border border-stone-200/90 dark:border-zinc-700/90 rounded-[4px] p-0.5 shadow-2xs">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveOrder('up');
              }}
              className="p-1 text-stone-500 hover:text-stone-800 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-700/80 rounded-[3px] transition-colors cursor-pointer"
              title="Move Up"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveOrder('down');
              }}
              className="p-1 text-stone-500 hover:text-stone-800 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-700/80 rounded-[3px] transition-colors cursor-pointer"
              title="Move Down"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmingDelete(true);
              }}
              className="p-1 text-stone-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 hover:bg-stone-100 dark:hover:bg-zinc-700/80 rounded-[3px] transition-colors cursor-pointer"
              title="Delete Card"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {confirmingDelete && (
          <div
            className="skeuo-popover flex items-center gap-1.5 bg-white dark:bg-zinc-900 border border-rose-300 dark:border-rose-700/80 text-rose-700 dark:text-rose-300 px-2 py-1 rounded-[4px] shadow-lg z-30"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="font-semibold text-[10px] whitespace-nowrap">
              {childCount > 0 ? `Delete +${childCount} sub?` : 'Delete card?'}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmingDelete(false);
                onDelete();
              }}
              className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-[3px] text-[10px] transition-colors cursor-pointer"
              title="Confirm Delete"
            >
              Yes
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmingDelete(false);
              }}
              className="px-1.5 py-0.5 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded-[3px] text-[10px] text-stone-500 cursor-pointer"
              title="Cancel"
            >
              ✕
            </button>
          </div>
        )}
      </div>
    );
  }

  // Full Metadata Bar in Agentic Architecture mode (styled like an index card top rule)
  return (
    <div className="flex items-center justify-between gap-1 mb-2 pb-1.5 border-b border-stone-200/60 dark:border-zinc-800/70 select-none">
      <div className="flex items-center gap-1.5 flex-wrap">
        {hierarchicalNumber && (
          <span className="skeuo-recessed font-mono text-[10px] font-semibold text-stone-500 dark:text-zinc-400 bg-stone-100/90 dark:bg-zinc-800/80 px-1.5 py-0.5 rounded-[3px] tabular-numbers">
            {hierarchicalNumber}
          </span>
        )}

        {/* Status Dropdown Control */}
        <div className="relative">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowStatusMenu(!showStatusMenu);
              setShowRoleMenu(false);
            }}
            className={`skeuo-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] text-[10px] font-medium transition-all cursor-pointer ${statusInfo.bg} ${statusInfo.text} border border-stone-300/60 dark:border-zinc-700/60 hover:opacity-90`}
            title="Change Card Status"
          >
            <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dot}`} />
            <span>{statusInfo.label}</span>
          </button>

          {showStatusMenu && (
            <div
              className="skeuo-popover absolute left-0 top-full mt-1 z-30 w-28 bg-white dark:bg-zinc-900 rounded-[4px] shadow-lg border border-stone-200 dark:border-zinc-800 py-1 text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              {(Object.keys(STATUS_CONFIG) as CardStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    onUpdateStatus(st);
                    setShowStatusMenu(false);
                  }}
                  className={`w-full flex items-center gap-2 px-2.5 py-1 text-left hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer ${
                    status === st ? 'font-semibold text-amber-600 dark:text-amber-400' : ''
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${STATUS_CONFIG[st].dot}`} />
                  <span>{STATUS_CONFIG[st].label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Role Dropdown Control in Agentic Mode */}
        {documentMode === 'agentic' && roleInfo && (
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowRoleMenu(!showRoleMenu);
                setShowStatusMenu(false);
              }}
              className={`skeuo-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] text-[10px] font-mono font-medium transition-all cursor-pointer ${roleInfo.bg} ${roleInfo.text} border border-stone-300/60 dark:border-zinc-700/60 hover:opacity-90`}
              title="Change Agent Role"
            >
              <span>{roleInfo.label}</span>
            </button>

            {showRoleMenu && (
              <div
                className="skeuo-popover absolute left-0 top-full mt-1 z-30 w-32 bg-white dark:bg-zinc-900 rounded-[4px] shadow-lg border border-stone-200 dark:border-zinc-800 py-1 text-xs"
                onClick={(e) => e.stopPropagation()}
              >
                {(Object.keys(ROLE_CONFIG) as CardRole[]).map((rl) => (
                  <button
                    key={rl}
                    type="button"
                    onClick={() => {
                      onUpdateRole(rl);
                      setShowRoleMenu(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1 text-left hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer ${
                      role === rl ? 'font-semibold text-amber-600 dark:text-amber-400' : ''
                    }`}
                  >
                    <span>{ROLE_CONFIG[rl].label}</span>
                    <span className="text-[10px] opacity-60 uppercase">{rl}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right side: Decompose, Token Stamp, Reorder and Delete controls */}
      <div className="flex items-center gap-1 shrink-0 text-stone-400 dark:text-zinc-500">
        {documentMode === 'agentic' && onOpenDecompose && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDecompose();
            }}
            className="skeuo-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] text-[10px] font-medium text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/60 transition-all cursor-pointer border border-purple-200 dark:border-purple-800"
            title="Decompose card into child tasks/specs"
          >
            <Sparkles className="w-3 h-3" />
            <span>Decompose</span>
          </button>
        )}

        <span
          className="skeuo-recessed text-[10px] font-mono tabular-nums bg-stone-100/90 dark:bg-zinc-800/80 px-1.5 py-0.5 rounded-[3px] text-stone-500 dark:text-zinc-400 mx-0.5"
          title={`${charLength} chars (~${tokenEstimate} tokens)`}
        >
          ~{tokenEstimate} tkn
        </span>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onMoveOrder('up');
          }}
          className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded-[3px] transition-colors cursor-pointer"
          title="Move Up"
        >
          <ChevronUp className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onMoveOrder('down');
          }}
          className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded-[3px] transition-colors cursor-pointer"
          title="Move Down"
        >
          <ChevronDown className="w-3 h-3" />
        </button>

        {confirmingDelete ? (
          <div
            className="skeuo-popover flex items-center gap-1 bg-white dark:bg-zinc-900 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 px-1.5 py-0.5 rounded-[4px] shadow-md z-30"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="font-medium text-[10px] whitespace-nowrap">
              {childCount > 0 ? `Delete +${childCount}?` : 'Delete?'}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmingDelete(false);
                onDelete();
              }}
              className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-[3px] text-[10px] transition-colors cursor-pointer"
            >
              Yes
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmingDelete(false);
              }}
              className="px-1 py-0.5 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded-[3px] text-[10px] text-stone-500 cursor-pointer"
            >
              ✕
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setConfirmingDelete(true);
            }}
            className="p-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded-[3px] transition-colors cursor-pointer"
            title="Delete Card"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
};
