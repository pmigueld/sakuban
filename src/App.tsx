/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useMachine } from '@xstate/react';
import { workspaceMachine } from './machines/workspaceMachine';
import { Header, CanvasTheme } from './components/Header';
import { AncestorBreadcrumb } from './components/AncestorBreadcrumb';
import { MillerCanvas } from './components/MillerCanvas';
import { ContextSliceDrawer } from './components/ContextSliceDrawer';
import { MarkdownImportModal } from './components/MarkdownImportModal';
import { DecomposeModal } from './components/DecomposeModal';
import { computeBacklinks, treeToMarkdown } from './lib/markdownEngine';
import { createDefaultStorageAdapter } from './lib/storageAdapter';
import { CardNode, CardRole, CardStatus, DocumentMode, DocumentState } from './types';

const storage = createDefaultStorageAdapter();

export default function App() {
  const [state, send] = useMachine(workspaceMachine);
  const [zenModeOverride, setZenModeOverride] = useState<boolean | null>(null);
  const [canvasTheme, setCanvasTheme] = useState<CanvasTheme>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('sakuban_canvas_theme') as CanvasTheme | null;
      if (saved === 'ocean' || saved === 'dark' || saved === 'paper') return saved;
    }
    return 'ocean'; // Default to Gingko Ocean as in the user's reference screenshot
  });

  const [isRawMdModalOpen, setIsRawMdModalOpen] = useState(false);
  const [decomposeTargetCard, setDecomposeTargetCard] = useState<CardNode | null>(null);

  // Show all cards toggle (full tree view vs focused branch view)
  const [showAllCards, setShowAllCards] = useState<boolean>(() => {
    return localStorage.getItem('sakuban_show_all_cards') === 'true';
  });

  useEffect(() => {
    localStorage.setItem('sakuban_show_all_cards', showAllCards ? 'true' : 'false');
  }, [showAllCards]);

  const { doc, activeCardId, editingDraft, inspectingTab, inspectingScope } = state.context;

  // Zen Mode: Default to true in Plain Outliner, or follow user's manual toggle
  const zenMode = zenModeOverride !== null ? zenModeOverride : doc.mode === 'plain';

  // Apply theme classes to html document element
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'theme-ocean', 'theme-paper');
    if (canvasTheme === 'dark') {
      root.classList.add('dark');
    } else if (canvasTheme === 'ocean') {
      root.classList.add('theme-ocean');
    } else if (canvasTheme === 'paper') {
      root.classList.add('theme-paper');
    }
    localStorage.setItem('sakuban_canvas_theme', canvasTheme);
  }, [canvasTheme]);

  // Load saved document on startup
  useEffect(() => {
    storage.loadDocument().then((savedDoc) => {
      if (savedDoc && savedDoc.cards && Object.keys(savedDoc.cards).length > 0) {
        send({ type: 'LOAD_DOCUMENT', doc: savedDoc });
      }
    });
  }, [send]);

  // Determine current active interaction state
  const isEditing = state.matches({ interaction: 'editingCard' });
  const isInspecting = state.matches({ interaction: 'inspectingSlice' });

  // Determine sync state
  const isSaving = state.matches({ documentSync: 'saving' });
  const isDirty = state.matches({ documentSync: 'dirty' });
  const saveStatus = isSaving ? 'saving' : isDirty ? 'dirty' : 'clean';

  // Compute backlinks
  const backlinksMap = useMemo(() => {
    return computeBacklinks(doc.cards);
  }, [doc.cards]);

  // Export full document as markdown file
  const handleExportMarkdown = useCallback(() => {
    const mdContent = treeToMarkdown(doc);
    const filename = `${doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`;
    storage.exportMarkdown(filename, mdContent);
  }, [doc]);

  return (
    <div
      className={`flex flex-col h-screen w-screen overflow-hidden font-sans transition-colors ${
        canvasTheme === 'ocean'
          ? 'theme-ocean bg-[#1b74b3]'
          : canvasTheme === 'dark'
          ? 'bg-zinc-950 text-zinc-100'
          : 'theme-paper bg-[#f8f6f0] text-stone-900'
      }`}
    >
      {/* 1. Top Header Bar */}
      <Header
        documentTitle={doc.title}
        documentMode={doc.mode}
        zenMode={zenMode}
        onToggleZenMode={() => setZenModeOverride(!zenMode)}
        showAllCards={showAllCards}
        onToggleShowAllCards={setShowAllCards}
        canvasTheme={canvasTheme}
        onChangeCanvasTheme={setCanvasTheme}
        onUpdateTitle={(title: string) => send({ type: 'SET_DOCUMENT_TITLE', title })}
        onToggleMode={(mode: DocumentMode) => {
          send({ type: 'SET_DOCUMENT_MODE', mode });
          // In Plain Outliner, default view is Zen mode
          setZenModeOverride(mode === 'plain');
        }}
        onOpenInspectSlice={(scope?: 'active' | 'all') =>
          send({ type: 'OPEN_INSPECT_SLICE', tab: 'xml', scope })
        }
        onOpenRawMdModal={() => setIsRawMdModalOpen(true)}
        onExportMarkdown={handleExportMarkdown}
        onResetSample={() => send({ type: 'RESET_TO_SAMPLE' })}
        saveStatus={saveStatus}
      />

      {/* 2. Mobile & Desktop Ancestor Breadcrumb Bar */}
      <AncestorBreadcrumb
        activeCardId={activeCardId}
        cards={doc.cards}
        onSelectCard={(cardId: string) => send({ type: 'SELECT_CARD', cardId })}
        onOpenInspectSlice={(scope?: 'active' | 'all') =>
          send({ type: 'OPEN_INSPECT_SLICE', tab: 'xml', scope })
        }
        zenMode={zenMode}
      />

      {/* 3. Miller Columns Canvas (Gingko Layout) */}
      <MillerCanvas
        cards={doc.cards}
        activeCardId={activeCardId}
        editingCardId={isEditing ? editingDraft?.id || activeCardId : null}
        draftState={editingDraft}
        documentMode={doc.mode}
        zenMode={zenMode}
        showAllCards={showAllCards}
        backlinksMap={backlinksMap}
        onSelectCard={(cardId: string) => send({ type: 'SELECT_CARD', cardId })}
        onStartEditing={(cardId?: string) => send({ type: 'START_EDITING', cardId })}
        onCommitEditing={() => send({ type: 'COMMIT_DRAFT' })}
        onCancelEditing={() => send({ type: 'CANCEL_DRAFT' })}
        onUpdateDraft={(updates) => send({ type: 'UPDATE_DRAFT', ...updates })}
        onAddChild={(parentCardId: string) => send({ type: 'CREATE_CHILD', parentCardId })}
        onAddSibling={(belowCardId: string) => send({ type: 'CREATE_SIBLING', belowCardId })}
        onDeleteCard={(cardId: string) => send({ type: 'DELETE_CARD', cardId })}
        onMoveCardOrder={(cardId: string, direction: 'up' | 'down') =>
          send({ type: 'MOVE_CARD_ORDER', cardId, direction })
        }
        onFollowLink={(cardId: string) => send({ type: 'FOLLOW_LINK', cardId })}
        onOpenDecompose={(card: CardNode) => setDecomposeTargetCard(card)}
        onOpenInspectSlice={(scope?: 'active' | 'all') =>
          send({ type: 'OPEN_INSPECT_SLICE', tab: 'xml', scope })
        }
        onNavUp={() => send({ type: 'NAV_UP' })}
        onNavDown={() => send({ type: 'NAV_DOWN' })}
        onNavLeft={() => send({ type: 'NAV_LEFT' })}
        onNavRight={() => send({ type: 'NAV_RIGHT' })}
      />

      {/* 4. Slide-Over Context Slice Drawer */}
      <ContextSliceDrawer
        isOpen={isInspecting}
        onClose={() => send({ type: 'CLOSE_INSPECT_SLICE' })}
        activeCardId={activeCardId}
        doc={doc}
        initialTab={inspectingTab}
        initialScope={inspectingScope || 'active'}
        onTabChange={(tab) => send({ type: 'SET_INSPECT_TAB', tab })}
        onScopeChange={(scope) => send({ type: 'SET_INSPECT_SCOPE', scope })}
        onSelectCard={(cardId) => send({ type: 'SELECT_CARD', cardId })}
      />

      {/* 5. Raw Markdown Bi-Directional Sync Modal */}
      <MarkdownImportModal
        isOpen={isRawMdModalOpen}
        onClose={() => setIsRawMdModalOpen(false)}
        currentDoc={doc}
        onApplyMarkdown={(newDoc: DocumentState) => {
          send({ type: 'LOAD_DOCUMENT', doc: newDoc });
        }}
      />

      {/* 6. Phase 2 Agentic Decompose Modal */}
      {decomposeTargetCard && (
        <DecomposeModal
          isOpen={!!decomposeTargetCard}
          onClose={() => setDecomposeTargetCard(null)}
          targetCard={decomposeTargetCard}
          allCards={doc.cards}
          onApplySubCards={(subCards: Array<{ title: string; body: string; role: CardRole }>) => {
            send({
              type: 'DECOMPOSE_APPLY',
              parentId: decomposeTargetCard.id,
              subCards,
            });
          }}
        />
      )}
    </div>
  );
}
