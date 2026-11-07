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

export const CARD_STATUSES: readonly CardStatus[] = ['draft', 'ready', 'in-progress', 'done', 'blocked'];
export const CARD_ROLES: readonly CardRole[] = ['context', 'spec', 'task', 'constraint'];

/** One entry in a card's activity / decision log. Serialized as a hidden comment block. */
export interface CardLogEntry {
  at: string;     // ISO-8601 timestamp
  actor: string;  // "human", or an agent identifier such as "claude-1"
  action: string; // Short verb phrase: "claimed", "status draft→ready", "edited body"
  note?: string;  // Optional free-form rationale
}

export interface CardNode {
  id: string;              // Stable short slug/id, e.g., "auth-jwt"
  title: string;           // Mandatory card title (maps to ATX Heading text)
  body: string;            // Raw Markdown body (excluding the ATX heading line)
  status: CardStatus;      // First-class badge on every card
  role?: CardRole;         // Scaffolding: Only displayed when DocumentMode === 'agentic'
  parentId: string | null; // null for Column 1 (Root) cards
  order: number;           // Vertical index among siblings
  links: string[];         // Target card IDs extracted from [[#card-id|Title]]

  // Collaboration metadata (all optional so plain Markdown files stay valid)
  rev?: number;            // Incremented on every write; used for optimistic concurrency
  updatedAt?: string;      // ISO-8601 timestamp of the last write
  owner?: string;          // Agent/human currently holding the claim on this slice
  claimExpiresAt?: string; // ISO-8601; an expired claim is treated as released
  dependsOn?: string[];    // Card IDs that must be `done` before this card is workable
  acceptance?: string;     // Markdown acceptance criteria (usually a checklist)
  outcome?: string;        // Markdown summary written when the card is completed
  log?: CardLogEntry[];    // Append-only activity / decision log
}

/** In-progress edit of a card (or of the document root, whose body is the brief). */
export interface CardDraft {
  id: string;
  title: string;
  body: string;
  status: CardStatus;
  role?: CardRole;
  acceptance?: string;
  outcome?: string;
  dependsOn?: string[];
  isNew?: boolean;
}

export type DraftPatch = Partial<
  Pick<CardDraft, 'title' | 'body' | 'status' | 'role' | 'acceptance' | 'outcome' | 'dependsOn'>
>;

export interface DocumentState {
  title: string;
  mode: DocumentMode;
  cards: Record<string, CardNode>;
  preamble?: string;           // Markdown text before the first heading (document-level brief)
  frontmatterExtra?: string[]; // Unrecognized frontmatter lines, preserved verbatim
}

/** A sub-card proposed by a decomposition provider, reviewed before it is applied. */
export interface AgentDecompositionResult {
  title: string;
  body: string;
  role: CardRole;
  acceptance?: string;
  /** Titles of other proposed sub-cards this one depends on. */
  dependsOnTitles?: string[];
}

/** Title/status-only view of a card, used for awareness sections in a slice. */
export interface SliceCardSummary {
  id: string;
  title: string;
  status: CardStatus;
  role?: CardRole;
  owner?: string;
  outcome?: string;
}

export interface ContextSliceResult {
  cardId: string;
  targetCard: CardNode;
  ancestorChain: CardNode[];
  explicitLinks: CardNode[];
  /** Cards linked from the explicit references (second hop), when `linkDepth` is 2. */
  indirectLinks: CardNode[];
  dependencies: CardNode[];
  constraints: CardNode[];
  siblings: SliceCardSummary[];
  children: SliceCardSummary[];
  backlinks: SliceCardSummary[];
  /** IDs of supporting cards whose bodies were trimmed to meet the token budget. */
  truncated: string[];
  markdownSlice: string;
  xmlSlice: string;
  charCount: number;
  tokenEstimate: number;
  /** The budget the slice was compiled against, and whether it still exceeds it. */
  budgetTokens?: number;
  overBudget: boolean;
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
