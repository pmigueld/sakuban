export const DOC_ROOT_ID = '__doc_root__';

export type DocumentMode = 'plain' | 'agentic';
export type CardStatus = 'draft' | 'ready' | 'in-progress' | 'done' | 'blocked';
export type CardRole = 'context' | 'spec' | 'task' | 'constraint';
export type ActiveHighlightStyle = 'blue' | 'emerald' | 'violet' | 'amber';
export type CanvasTheme =
  | 'paper'
  | 'ocean'
  | 'dark'
  | 'solarized-dark'
  | 'solarized-light'
  | 'system';

export interface CardNode {
  id: string;              // Stable short slug/id, e.g., "auth-jwt"
  title: string;           // Mandatory card title (maps to ATX Heading text)
  body: string;            // Raw Markdown body (excluding the ATX heading line)
  status: CardStatus;      // First-class badge on every card
  role?: CardRole;         // Scaffolding: Only displayed when DocumentMode === 'agentic'
  parentId: string | null; // null for Column 1 (Root) cards
  order: number;           // Vertical index among siblings
  links: string[];         // Target card IDs extracted from [[#card-id|Title]]
}

export interface DocumentState {
  title: string;
  mode: DocumentMode;
  cards: Record<string, CardNode>;
}

// Phase 2 Scaffolding: Generic Provider-Agnostic Agent Interface (Vercel AI SDK compatible)
export interface AgentDecompositionResult {
  title: string;
  body: string;
  role: CardRole;
}

export interface AgentProviderAdapter {
  id: string;
  name: string;
  description: string;
  decomposeCard: (
    compiledSliceXml: string,
    targetCard: CardNode
  ) => Promise<Array<AgentDecompositionResult>>;
}

export interface ContextSliceResult {
  cardId: string;
  targetCard: CardNode;
  ancestorChain: CardNode[];
  explicitLinks: CardNode[];
  markdownSlice: string;
  xmlSlice: string;
  charCount: number;
  tokenEstimate: number;
}

export interface FullDocumentSliceResult {
  scope: 'all';
  title: string;
  totalCards: number;
  rootCards: CardNode[];
  allCards: CardNode[];
  explicitLinks: CardNode[];
  markdownSlice: string;
  xmlSlice: string;
  charCount: number;
  tokenEstimate: number;
}

// Storage adapter interface for browser local storage and native Tauri v2 / Bun compatibility
export interface StorageAdapter {
  loadDocument: () => Promise<DocumentState | null>;
  saveDocument: (doc: DocumentState) => Promise<void>;
  exportMarkdown: (filename: string, content: string) => Promise<void>;
  importMarkdown: () => Promise<string | null>;
}
