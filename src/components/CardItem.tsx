import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode } from '../types';
import { MarkdownView } from './MarkdownView';
import {
  ChevronRight,
  Plus,
  CornerDownRight,
  Link as LinkIcon,
  ArrowDownLeft,
  Trash2,
  ChevronUp,
  ChevronDown,
  Sparkles,
} from 'lucide-react';

interface CardItemProps {
  card: CardNode;
  allCards: Record<string, CardNode>;
  hierarchicalNumber: string;
  isActive: boolean;
  isAncestor: boolean;
  isDescendantOfActive: boolean;
  isEditing: boolean;
  documentMode: DocumentMode;
  zenMode?: boolean;
  backlinks: string[];
  childCount: number;
  onSelect: () => void;
  onStartEditing: () => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onUpdateDraft: (updates: { title?: string; body?: string; status?: CardStatus; role?: CardRole }) => void;
  onAddChild: () => void;
  onAddSibling: () => void;
  onDelete: () => void;
  onMoveOrder: (direction: 'up' | 'down') => void;
  onFollowLink: (cardId: string) => void;
  onOpenDecompose?: () => void;
  isFirst?: boolean;
  isLast?: boolean;
  draftState?: {
    title: string;
    body: string;
    status: CardStatus;
    role?: CardRole;
  } | null;
  onHeightChange?: (id: string, height: number) => void;
}

const STATUS_CONFIG: Record<CardStatus, { label: string; bg: string; text: string; dot: string }> = {
  draft: {
    label: 'Draft',
    bg: 'bg-stone-100 dark:bg-zinc-800',
    text: 'text-stone-600 dark:text-zinc-400',
    dot: 'bg-stone-400 dark:bg-zinc-500',
  },
  ready: {
    label: 'Ready',
    bg: 'bg-sky-50 dark:bg-sky-950/60',
    text: 'text-sky-700 dark:text-sky-300',
    dot: 'bg-sky-500',
  },
  'in-progress': {
    label: 'In Progress',
    bg: 'bg-amber-50 dark:bg-amber-950/60',
    text: 'text-amber-700 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  done: {
    label: 'Done',
    bg: 'bg-emerald-50 dark:bg-emerald-950/60',
    text: 'text-emerald-700 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  blocked: {
    label: 'Blocked',
    bg: 'bg-rose-50 dark:bg-rose-950/60',
    text: 'text-rose-700 dark:text-rose-300',
    dot: 'bg-rose-500',
  },
};

const ROLE_CONFIG: Record<CardRole, { label: string; bg: string; text: string }> = {
  context: {
    label: 'Context',
    bg: 'bg-purple-100 dark:bg-purple-950/60',
    text: 'text-purple-700 dark:text-purple-300',
  },
  spec: {
    label: 'Spec',
    bg: 'bg-blue-100 dark:bg-blue-950/60',
    text: 'text-blue-700 dark:text-blue-300',
  },
  task: {
    label: 'Task',
    bg: 'bg-emerald-100 dark:bg-emerald-950/60',
    text: 'text-emerald-700 dark:text-emerald-300',
  },
  constraint: {
    label: 'Constraint',
    bg: 'bg-amber-100 dark:bg-amber-950/60',
    text: 'text-amber-800 dark:text-amber-300',
  },
};

export const CardItem: React.FC<CardItemProps> = ({
  card,
  allCards,
  hierarchicalNumber,
  isActive,
  isAncestor,
  isDescendantOfActive = false,
  isEditing,
  documentMode,
  zenMode = true,
  backlinks,
  childCount,
  onSelect,
  onStartEditing,
  onCommitEditing,
  onCancelEditing,
  onUpdateDraft,
  onAddChild,
  onAddSibling,
  onDelete,
  onMoveOrder,
  onFollowLink,
  onOpenDecompose,
  isFirst = true,
  isLast = true,
  draftState,
  onHeightChange,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [showBacklinks, setShowBacklinks] = useState(false);
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [showRoleMenu, setShowRoleMenu] = useState(false);

  // Measure card height accurately without scroll interference
  useLayoutEffect(() => {
    if (cardRef.current && onHeightChange) {
      const h = cardRef.current.offsetHeight;
      if (h > 0) {
        onHeightChange(card.id, h);
      }
    }
  }, [card.id, onHeightChange, card.title, card.body, card.status, card.role, isEditing, draftState]);

  useEffect(() => {
    if (!cardRef.current || !onHeightChange) return;
    const el = cardRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight);
        if (h > 0) {
          onHeightChange(card.id, h);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [card.id, onHeightChange]);

  // Link autocomplete state
  const [autocompleteQuery, setAutocompleteQuery] = useState<string | null>(null);
  const [autocompleteIndex, setAutocompleteIndex] = useState(0);

  // Token estimate
  const charLength = (card.title?.length || 0) + (card.body?.length || 0);
  const tokenEstimate = Math.ceil(charLength / 4);

  // In-app delete confirmation state (no browser confirm dialogs)
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (confirmingDelete) {
      const timer = setTimeout(() => setConfirmingDelete(false), 5000);
      return () => clearTimeout(timer);
    }
  }, [confirmingDelete]);

  // Auto-resize textarea seamlessly
  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.max(textareaRef.current.scrollHeight, 40)}px`;
    }
  }, [isEditing, draftState?.body]);

  // Focus management when entering edit mode
  useEffect(() => {
    if (isEditing) {
      // Focus title if it's new or empty, otherwise body
      if (draftState?.title === 'New Card Title' || draftState?.title === 'New Child Card' || !draftState?.title) {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      } else {
        textareaRef.current?.focus();
      }
    }
  }, [isEditing]);

  // Autocomplete suggestions
  const suggestions = React.useMemo(() => {
    if (autocompleteQuery === null) return [];
    const q = autocompleteQuery.toLowerCase().trim();
    return Object.values(allCards)
      .filter((c) => c.id !== card.id)
      .filter((c) => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
      .slice(0, 6);
  }, [autocompleteQuery, allCards, card.id]);

  const handleBodyChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    onUpdateDraft({ body: val });

    const cursor = e.target.selectionStart;
    const textBeforeCursor = val.slice(0, cursor);
    const lastBracketIdx = textBeforeCursor.lastIndexOf('[[');

    if (lastBracketIdx !== -1 && !textBeforeCursor.slice(lastBracketIdx).includes(']]')) {
      const query = textBeforeCursor.slice(lastBracketIdx + 2);
      setAutocompleteQuery(query);
      setAutocompleteIndex(0);
    } else {
      setAutocompleteQuery(null);
    }
  };

  const handleInsertLink = (targetCard: CardNode) => {
    if (!textareaRef.current || !draftState) return;
    const body = draftState.body;
    const cursor = textareaRef.current.selectionStart;
    const textBefore = body.slice(0, cursor);
    const textAfter = body.slice(cursor);
    const lastBracketIdx = textBefore.lastIndexOf('[[');

    const linkText = `[[#${targetCard.id}|${targetCard.title}]]`;
    const newBody =
      lastBracketIdx !== -1
        ? textBefore.slice(0, lastBracketIdx) + linkText + textAfter
        : body + ' ' + linkText;

    onUpdateDraft({ body: newBody });
    setAutocompleteQuery(null);
  };

  const handleKeyDownInEdit = (e: React.KeyboardEvent) => {
    // Autocomplete dropdown navigation
    if (autocompleteQuery !== null && suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAutocompleteIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAutocompleteIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        handleInsertLink(suggestions[autocompleteIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAutocompleteQuery(null);
        return;
      }
    }

    // Commit shortcut: Mod+Enter (Cmd+Enter or Ctrl+Enter)
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onCommitEditing();
      return;
    }

    // Cancel shortcut: Escape
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancelEditing();
      return;
    }
  };

  const statusInfo = STATUS_CONFIG[card.status] || STATUS_CONFIG.draft;
  const currentRole = card.role || (documentMode === 'agentic' ? 'task' : undefined);
  const roleInfo = currentRole ? ROLE_CONFIG[currentRole] : null;

  // Entire ancestry (both active card and all ancestors) receives the solid white + 4px amber accent highlight
  const isLineage = isActive || isAncestor;

  // Snapping: touch flush with minimal 1px border overlap
  const stackClasses = !isFirst ? '-mt-[1px]' : '';

  // Minimal borders and clean flat surfaces (no overlays, laid flat on canvas)
  let surfaceClasses = '';
  if (isLineage) {
    if (isActive) {
      // Focused active card: clean solid white, crisp amber accent border
      surfaceClasses =
        'is-lineage-card bg-white dark:bg-zinc-900 border border-stone-300 dark:border-zinc-700 border-l-[4px] border-l-amber-500 dark:border-l-amber-400 opacity-100 ring-1 ring-amber-500/20';
    } else {
      // Ancestor card: EXACT same solid white and 4px amber left border highlight
      surfaceClasses =
        'is-lineage-card bg-white dark:bg-zinc-900 border border-stone-300/90 dark:border-zinc-700/90 border-l-[4px] border-l-amber-500 dark:border-l-amber-400 opacity-100';
    }
  } else if (isDescendantOfActive) {
    // Focused child cards: solid white, crisp amber accent border, laid flat
    surfaceClasses =
      'is-focused-child-card bg-white dark:bg-zinc-900 border border-stone-300/80 dark:border-zinc-700/80 border-l-[4px] border-l-amber-400 dark:border-l-amber-400 opacity-100';
  } else {
    // Non-lineage, unfocused background cards: subdued translucent card with transparent left border
    surfaceClasses =
      'bg-white/60 dark:bg-zinc-900/50 hover:bg-white/90 dark:hover:bg-zinc-900/80 border border-stone-200/70 dark:border-zinc-800/70 border-l-[4px] border-l-transparent opacity-60 hover:opacity-95';
  }

  return (
    <div
      ref={cardRef}
      id={`card-node-${card.id}`}
      onClick={() => {
        if (!isActive) {
          onSelect();
        }
      }}
      className={`group relative transition-all duration-150 rounded-none ${stackClasses} ${surfaceClasses} p-3.5 md:p-4 mb-0 select-text`}
    >
      {/* 1. Card Header: Completely hidden in Zen mode */}
      {!zenMode && (
        <div className="flex items-center justify-between gap-2 mb-2 pb-1.5 border-b border-stone-100 dark:border-zinc-800/80">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            {/* Hierarchical Number */}
            <span className="font-mono text-[11px] font-semibold text-stone-500 dark:text-zinc-400 tracking-tight tabular-nums">
              {hierarchicalNumber}
            </span>

            <span className="text-stone-300 dark:text-zinc-700 text-xs">/</span>

            {/* Status Selector Pill */}
            <div className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowStatusMenu(!showStatusMenu);
                  setShowRoleMenu(false);
                }}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${statusInfo.bg} ${statusInfo.text} hover:opacity-90`}
                title="Change Status"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dot}`} />
                <span>{statusInfo.label}</span>
              </button>

              {showStatusMenu && (
                <div
                  className="absolute left-0 top-full mt-1 z-30 w-32 py-1 bg-white dark:bg-zinc-900 rounded-lg shadow-lg border border-stone-200 dark:border-zinc-800 text-[11px]"
                  onClick={(e) => e.stopPropagation()}
                >
                  {(Object.keys(STATUS_CONFIG) as CardStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        onUpdateDraft({ status: st });
                        if (!isEditing) onCommitEditing();
                        setShowStatusMenu(false);
                      }}
                      className={`w-full flex items-center gap-2 px-2.5 py-1 text-left hover:bg-stone-100 dark:hover:bg-zinc-800 ${
                        card.status === st ? 'font-semibold text-amber-600 dark:text-amber-400' : ''
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${STATUS_CONFIG[st].dot}`} />
                      <span>{STATUS_CONFIG[st].label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Role Badge (Agentic Mode) */}
            {documentMode === 'agentic' && (
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowRoleMenu(!showRoleMenu);
                    setShowStatusMenu(false);
                  }}
                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium uppercase tracking-wider ${
                    roleInfo?.bg || 'bg-stone-100 dark:bg-zinc-800'
                  } ${roleInfo?.text || 'text-stone-600 dark:text-zinc-400'}`}
                  title="Change Role (Phase 2 Agentic)"
                >
                  {roleInfo?.label || 'Role'}
                </button>

                {showRoleMenu && (
                  <div
                    className="absolute left-0 top-full mt-1 z-30 w-32 py-1 bg-white dark:bg-zinc-900 rounded-lg shadow-lg border border-stone-200 dark:border-zinc-800 text-[11px]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(Object.keys(ROLE_CONFIG) as CardRole[]).map((rl) => (
                      <button
                        key={rl}
                        type="button"
                        onClick={() => {
                          onUpdateDraft({ role: rl });
                          setShowRoleMenu(false);
                        }}
                        className={`w-full flex items-center justify-between px-2.5 py-1 text-left hover:bg-stone-100 dark:hover:bg-zinc-800 ${
                          card.role === rl ? 'font-semibold text-amber-600 dark:text-amber-400' : ''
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
              className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors"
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
              className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors"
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
                  className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded text-[10px] transition-colors"
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmingDelete(false);
                  }}
                  className="px-1 py-0.5 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded text-[10px] text-stone-500"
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
                className="p-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors"
                title="Delete Card"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Floating Hover Tools in Zen Mode */}
      {zenMode && (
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
                className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors"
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
                className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors"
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
                className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded text-[10px] transition-colors"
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
                className="px-1.5 py-0.5 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded text-[10px] text-stone-500"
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
              className="p-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-stone-100 dark:hover:bg-zinc-800 rounded transition-colors"
              title="Delete Card"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* 2. Seamless Inline Editing vs View Mode */}
      {isEditing ? (
        <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
          {/* Seamless Title Input — looks identical to the heading */}
          <input
            ref={titleInputRef}
            type="text"
            value={draftState?.title ?? card.title}
            onChange={(e) => onUpdateDraft({ title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                textareaRef.current?.focus();
                return;
              }
              handleKeyDownInEdit(e);
            }}
            placeholder="Card Title..."
            className="w-full text-sm md:text-[15px] font-bold text-stone-900 dark:text-zinc-100 bg-transparent border-0 outline-none p-0 focus:ring-0 leading-snug tracking-tight placeholder:text-stone-400 dark:placeholder:text-zinc-500"
          />

          {/* Seamless Body Textarea — auto-growing, no boxy borders or form backgrounds */}
          <div className="relative">
            <textarea
              ref={textareaRef}
              value={draftState?.body ?? card.body}
              onChange={handleBodyChange}
              onKeyDown={(e) => {
                if (e.key === 'Backspace' && (draftState?.body ?? card.body) === '' && titleInputRef.current) {
                  titleInputRef.current.focus();
                }
                handleKeyDownInEdit(e);
              }}
              onBlur={(e) => {
                // If clicking into link autocomplete popover, do not blur
                if (e.relatedTarget && (e.relatedTarget as HTMLElement).closest('.autocomplete-popover')) {
                  return;
                }
                onCommitEditing();
              }}
              placeholder="Write your thoughts... (Markdown supported, type [[ to link)"
              rows={1}
              className="w-full text-xs md:text-[13px] text-stone-700 dark:text-zinc-300 bg-transparent border-0 outline-none p-0 focus:ring-0 leading-relaxed resize-none custom-horizontal-scroll placeholder:text-stone-400/80 dark:placeholder:text-zinc-600 overflow-hidden"
            />

            {/* Fuzzy Link Autocomplete Popover */}
            {autocompleteQuery !== null && suggestions.length > 0 && (
              <div className="autocomplete-popover absolute left-0 top-full mt-1 z-40 w-72 max-h-56 overflow-y-auto bg-white dark:bg-zinc-900 rounded-lg shadow-xl border border-stone-200 dark:border-zinc-700 py-1 text-xs">
                <div className="px-2.5 py-1 text-[10px] font-mono uppercase text-stone-400 dark:text-zinc-500 border-b border-stone-100 dark:border-zinc-800 flex items-center justify-between">
                  <span>Link to Card (`[[`)</span>
                  <span>{suggestions.length} matches</span>
                </div>
                {suggestions.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleInsertLink(s);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 flex flex-col gap-0.5 transition-colors ${
                      idx === autocompleteIndex
                        ? 'bg-amber-50 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200'
                        : 'hover:bg-stone-50 dark:hover:bg-zinc-800/50 text-stone-700 dark:text-zinc-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="text-amber-600 dark:text-amber-400 font-mono text-[10px]">#</span>
                      <span className="font-medium truncate">{s.title}</span>
                    </div>
                    <span className="text-[10px] text-stone-400 dark:text-zinc-500 truncate font-mono">
                      id: {s.id}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Minimal editing hint indicator */}
          <div className="flex items-center justify-between pt-1 text-[10px] text-stone-400 dark:text-zinc-500 select-none">
            <span>
              <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 px-1 py-0.5 rounded">Mod+Enter</kbd> or click outside to finish
            </span>
            <button
              type="button"
              onClick={onCommitEditing}
              className="text-amber-600 dark:text-amber-400 hover:underline font-medium"
            >
              Done
            </button>
          </div>
        </div>
      ) : (
        <div
          onDoubleClick={(e) => {
            e.stopPropagation();
            onStartEditing();
          }}
          className="cursor-pointer"
        >
          {/* Card Title */}
          <h3 className="text-sm md:text-[15px] font-bold text-stone-900 dark:text-zinc-100 mb-1.5 leading-snug tracking-tight">
            {card.title}
          </h3>

          {/* Card Body */}
          <MarkdownView content={card.body} onLinkClick={onFollowLink} />
        </div>
      )}

      {/* 3. Card Footer: Fully hidden in Zen mode (leaving ONLY title and body text) */}
      {zenMode ? (
        <div className="flex items-center justify-end gap-1 mt-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddChild();
            }}
            className="p-1 rounded text-stone-300 hover:text-stone-700 dark:text-zinc-600 dark:hover:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
            title="Add child note (Mod+ArrowRight)"
          >
            <CornerDownRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddSibling();
            }}
            className="p-1 rounded text-stone-300 hover:text-stone-700 dark:text-zinc-600 dark:hover:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
            title="Add sibling note (Mod+Enter)"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
      ) : (
        /* Full Metadata Footer */
        <div className="flex items-center justify-between gap-2 mt-3 pt-2 border-t border-stone-100 dark:border-zinc-800/80 text-[11px] text-stone-500 dark:text-zinc-400">
          <div className="flex items-center gap-2">
            {card.links && card.links.length > 0 && (
              <span
                className="inline-flex items-center gap-1 text-[10px] text-stone-500 dark:text-zinc-400"
                title={`Outgoing links: ${card.links.join(', ')}`}
              >
                <LinkIcon className="w-3 h-3 text-stone-400" />
                <span>{card.links.length}</span>
              </span>
            )}

            {backlinks.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowBacklinks(!showBacklinks);
                  }}
                  className="inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                  title="View incoming backlinks"
                >
                  <ArrowDownLeft className="w-3 h-3" />
                  <span>{backlinks.length} backlink{backlinks.length > 1 ? 's' : ''}</span>
                </button>

                {showBacklinks && (
                  <div
                    className="absolute left-0 bottom-full mb-1 z-30 w-56 py-1 bg-white dark:bg-zinc-900 rounded-lg shadow-lg border border-stone-200 dark:border-zinc-800 text-[11px]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="px-2.5 py-1 text-[10px] uppercase font-mono text-stone-400 dark:text-zinc-500 border-b border-stone-100 dark:border-zinc-800">
                      Referenced by
                    </div>
                    {backlinks.map((srcId) => {
                      const srcCard = allCards[srcId];
                      return (
                        <button
                          key={srcId}
                          type="button"
                          onClick={() => {
                            onFollowLink(srcId);
                            setShowBacklinks(false);
                          }}
                          className="w-full text-left px-2.5 py-1.5 hover:bg-stone-100 dark:hover:bg-zinc-800 flex items-center justify-between text-stone-800 dark:text-zinc-200 truncate"
                        >
                          <span className="truncate">{srcCard?.title || srcId}</span>
                          <ChevronRight className="w-3 h-3 text-stone-400 shrink-0 ml-1" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {documentMode === 'agentic' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDecompose?.();
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-purple-700 dark:text-purple-300 bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/50 dark:hover:bg-purple-900/60 rounded transition-colors"
                title="Decompose card into atomic sub-tasks (Phase 2 Agentic Protocol)"
              >
                <Sparkles className="w-3 h-3 text-purple-500" />
                <span>Decompose</span>
              </button>
            )}

            {childCount > 0 && (
              <span
                className="inline-flex items-center gap-0.5 text-[10px] font-mono text-stone-400 dark:text-zinc-500"
                title={`${childCount} child card${childCount > 1 ? 's' : ''}`}
              >
                <span>{childCount}</span>
                <ChevronRight className="w-3 h-3" />
              </span>
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onAddChild();
              }}
              className="p-1 rounded text-stone-400 hover:text-stone-800 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
              title="Add Child Card in Column N+1"
            >
              <CornerDownRight className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onAddSibling();
              }}
              className="p-1 rounded text-stone-400 hover:text-stone-800 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
              title="Add Sibling Card Below"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
