import React, { useState } from 'react';
import { CardRole, CardStatus, DocumentMode } from '../../../types';
import { STATUS_CONFIG, ROLE_CONFIG } from './highlightStyles';
import { ChevronUp, ChevronDown, Trash2 } from 'lucide-react';

interface CardToolbarProps {
  status: CardStatus;
  role?: CardRole;
  documentMode: DocumentMode;
  zenMode: boolean;
  hierarchicalNumber?: string;
  charLength: number;
  tokenEstimate: number;
  childCount: number;
  onUpdateStatus: (status: CardStatus) => void;
  onUpdateRole: (role: CardRole) => void;
  onMoveOrder: (direction: 'up' | 'down') => void;
  onDelete: () => void;
}

export const CardToolbar: React.FC<CardToolbarProps> = ({
  status,
  role,
  documentMode,
  zenMode,
  hierarchicalNumber,
  charLength,
  tokenEstimate,
  childCount,
  onUpdateStatus,
  onUpdateRole,
  onMoveOrder,
  onDelete,
}) => {
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [showRoleMenu, setShowRoleMenu] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const statusInfo = STATUS_CONFIG[status] || STATUS_CONFIG.draft;
  const currentRole = role || (documentMode === 'agentic' ? 'task' : undefined);
  const roleInfo = currentRole ? ROLE_CONFIG[currentRole] : null;

  // Floating hover tools in Zen Mode
  if (zenMode) {
    return (
      <div
        className={`absolute top-2 right-2 flex items-center gap-1 transition-opacity z-20 ${
          confirmingDelete ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
      >
        {!confirmingDelete && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveOrder('up');
              }}
              className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors cursor-pointer"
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
              className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors cursor-pointer"
              title="Move Down"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        {confirmingDelete ? (
          <div
            className="flex items-center gap-1.5 bg-white dark:bg-zinc-900 border border-rose-300 dark:border-rose-700/80 text-rose-700 dark:text-rose-300 px-2 py-0.5 rounded shadow-lg z-30"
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
              className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded text-[10px] transition-colors cursor-pointer"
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
              className="px-1.5 py-0.5 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded text-[10px] text-stone-500 cursor-pointer"
              title="Cancel"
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
            className="p-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors cursor-pointer"
            title="Delete Card"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }

  // Full Metadata Bar in non-Zen mode
  return (
    <div className="flex items-center justify-between gap-1 mb-2 select-none">
      <div className="flex items-center gap-1.5 flex-wrap">
        {hierarchicalNumber && (
          <span className="font-mono text-[10px] font-semibold text-stone-400 dark:text-zinc-500 bg-stone-100 dark:bg-zinc-800/80 px-1.5 py-0.5 rounded tabular-numbers">
            {hierarchicalNumber}
          </span>
        )}

        {/* Status Dropdown Pill */}
        <div className="relative">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowStatusMenu(!showStatusMenu);
              setShowRoleMenu(false);
            }}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${statusInfo.bg} ${statusInfo.text} border border-black/5 dark:border-white/5 hover:opacity-85`}
            title="Change Card Status"
          >
            <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dot}`} />
            <span>{statusInfo.label}</span>
          </button>

          {showStatusMenu && (
            <div
              className="absolute left-0 top-full mt-1 z-30 w-28 bg-white dark:bg-zinc-900 rounded-md shadow-lg border border-stone-200 dark:border-zinc-800 py-1 text-xs"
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

        {/* Role Dropdown Pill in Agentic Mode */}
        {documentMode === 'agentic' && roleInfo && (
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowRoleMenu(!showRoleMenu);
                setShowStatusMenu(false);
              }}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-medium transition-colors cursor-pointer ${roleInfo.bg} ${roleInfo.text} border border-black/5 dark:border-white/5 hover:opacity-85`}
              title="Change Agent Role"
            >
              <span>{roleInfo.label}</span>
            </button>

            {showRoleMenu && (
              <div
                className="absolute left-0 top-full mt-1 z-30 w-32 bg-white dark:bg-zinc-900 rounded-md shadow-lg border border-stone-200 dark:border-zinc-800 py-1 text-xs"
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

      {/* Right side: Token estimate, reorder and delete controls */}
      <div className="flex items-center gap-1 shrink-0 text-stone-400 dark:text-zinc-500">
        <span
          className="text-[10px] font-mono tabular-nums bg-stone-100 dark:bg-zinc-800/80 px-1.5 py-0.5 rounded text-stone-500 dark:text-zinc-400 mr-1"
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
          className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors cursor-pointer"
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
          className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors cursor-pointer"
          title="Move Down"
        >
          <ChevronDown className="w-3 h-3" />
        </button>

        {confirmingDelete ? (
          <div
            className="flex items-center gap-1 bg-white dark:bg-zinc-900 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 px-1.5 py-0.5 rounded shadow-md z-30"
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
              className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded text-[10px] transition-colors cursor-pointer"
            >
              Yes
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmingDelete(false);
              }}
              className="px-1 py-0.5 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded text-[10px] text-stone-500 cursor-pointer"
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
            className="p-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors cursor-pointer"
            title="Delete Card"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
};
