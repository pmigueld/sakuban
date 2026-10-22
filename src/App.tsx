/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useMachine } from '@xstate/react';
import { workspaceMachine } from './machines/workspaceMachine';
import { usePreferences } from './features/theme';
import { Header } from './features/navigation';
import { AncestorBreadcrumb, MillerCanvas } from './features/outliner';
import { ContextSliceDrawer } from './features/inspector';
import { MarkdownImportModal } from './features/markdown-sync';
import { DecomposeModal } from './features/agentic';
import { computeBacklinks, treeToMarkdown } from './lib/markdownEngine';
import { createDefaultStorageAdapter } from './lib/storageAdapter';
import { CardNode, CardRole, DocumentMode, DocumentState } from './types';

const storage = createDefaultStorageAdapter();

export default function App() {
  const [state, send] = useMachine(workspaceMachine);
  const { doc, activeCardId, editingDraft, inspectingTab, inspectingScope } = state.context;

  // Modern encapsulated preferences state machine hook
  const {
    canvasTheme,
    effectiveTheme,
    activeHighlightStyle,
    readOnly,
    setTheme,
    setActiveHighlightStyle,
    toggleReadOnly,
  } = usePreferences();

  const [isRawMdModalOpen, setIsRawMdModalOpen] = useState(false);
  const [decomposeTargetCard, setDecomposeTargetCard] = useState<CardNode | null>(null);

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

  const handleToggleReadOnly = useCallback(() => {
    if (!readOnly && isEditing) {
      send({ type: 'COMMIT_DRAFT' });
    }
    toggleReadOnly();
  }, [readOnly, isEditing, send, toggleReadOnly]);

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
        effectiveTheme === 'ocean'
          ? 'theme-ocean bg-[#1b74b3]'
          : effectiveTheme === 'dark'
          ? 'theme-dark bg-zinc-950 text-zinc-100'
          : effectiveTheme === 'solarized-dark'
          ? 'theme-solarized-dark bg-[#002b36] text-[#839496]'
          : effectiveTheme === 'solarized-light'
          ? 'theme-solarized-light bg-[#fdf6e3] text-[#657b83]'
          : 'theme-paper bg-[#f8f6f0] text-stone-900'
      }`}
    >
      {/* 1. Top Header Bar */}
      <Header
        documentTitle={doc.title}
        documentMode={doc.mode}
        readOnly={readOnly}
        onToggleReadOnly={handleToggleReadOnly}
        canvasTheme={canvasTheme}
        onChangeCanvasTheme={setTheme}
        activeHighlightStyle={activeHighlightStyle}
        onChangeActiveHighlightStyle={setActiveHighlightStyle}
        onUpdateTitle={(title: string) => send({ type: 'SET_DOCUMENT_TITLE', title })}
        onToggleMode={(mode: DocumentMode) => {
          send({ type: 'SET_DOCUMENT_MODE', mode });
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
        documentTitle={doc.title}
        documentMode={doc.mode}
        readOnly={readOnly}
        cards={doc.cards}
        onSelectCard={(cardId: string) => send({ type: 'SELECT_CARD', cardId })}
        activeHighlightStyle={activeHighlightStyle}
      />

      {/* 3. Miller Columns Canvas (Gingko Layout) */}
      <MillerCanvas
        documentTitle={doc.title}
        cards={doc.cards}
        activeCardId={activeCardId}
        editingCardId={isEditing && !readOnly ? editingDraft?.id || activeCardId : null}
        draftState={editingDraft}
        documentMode={doc.mode}
        readOnly={readOnly}
        activeHighlightStyle={activeHighlightStyle}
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
