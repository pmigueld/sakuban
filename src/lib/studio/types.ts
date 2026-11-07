import type { CardRole, CardStatus } from '../../types';

/**
 * An agent studio session: one card, one branch and worktree, one or more agent runs.
 *
 * Sessions are stored beside the spec (`.sakuban/sessions/<card-id>.json`) rather than in it:
 * transcripts are long and local. What matters to other agents (who holds the card, which branch,
 * what was merged) is written to the card's log in the spec.
 */

export type SessionStatus = 'ready' | 'working' | 'review' | 'merged' | 'closed';

export type ClaudeModelId = 'claude-opus-5-5' | 'claude-sonnet-5-5' | 'claude-haiku-5-5';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';

export type AgentConfig =
  | { kind: 'claude'; model: ClaudeModelId; effort: Effort }
  | { kind: 'command'; preset: string; program: string; args: string[] };

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  /** run_command waiting for the user's approval. */
  pendingApproval?: boolean;
}

export interface TranscriptItem {
  id: string;
  at: string;
  kind: 'user' | 'agent' | 'thinking' | 'tool' | 'system' | 'error' | 'output';
  text: string;
  tool?: ToolCall;
}

export type ProposalAction = 'update_card' | 'add_child' | 'add_note' | 'complete_card';

/** A change to the spec suggested by an agent. Applied only when the user accepts it. */
export interface SpecProposal {
  id: string;
  action: ProposalAction;
  cardId: string;
  title?: string;
  body?: string;
  status?: CardStatus;
  role?: CardRole;
  acceptance?: string;
  outcome?: string;
  note?: string;
  rationale: string;
  state: 'pending' | 'applied' | 'dismissed';
  /** Why applying failed, when it did. */
  error?: string;
}

export interface SessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Rough cost in USD from the published per-token prices. */
  costUsd: number;
}

export interface StudioSession {
  version: 1;
  cardId: string;
  cardTitle: string;
  repoRoot: string;
  /** Branch of the main checkout when the session started (where work gets merged). */
  baseBranch: string | null;
  baseCommit: string;
  branch: string;
  worktreePath: string;
  createdAt: string;
  updatedAt: string;
  status: SessionStatus;
  agent: AgentConfig;
  /** Name the agent claims the card under, e.g. "claude:auth". */
  agentName: string;
  transcript: TranscriptItem[];
  /** Raw Anthropic conversation so a Claude session can continue where it stopped. */
  apiMessages: unknown[];
  proposals: SpecProposal[];
  usage: SessionUsage;
  mergedCommit?: string;
}

export const EMPTY_USAGE: SessionUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };

export const CLAUDE_MODELS: Array<{ id: ClaudeModelId; name: string; note: string; price: [number, number] }> = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Most capable; best for real implementation work', price: [4, 20] },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'Fast and capable for everyday changes', price: [2, 10] },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Quick, inexpensive, small edits and reviews', price: [0.1, 0.5] },
];

/** External agent CLIs that can run in a worktree. The slice is piped to stdin. */
export const COMMAND_PRESETS: Array<{ id: string; name: string; program: string; args: string[]; note: string }> = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    program: 'claude',
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits'],
    note: 'Runs `claude -p` in the worktree with file edits allowed.',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    program: 'codex',
    args: ['exec', '--full-auto', '-'],
    note: 'Runs `codex exec` in the worktree.',
  },
];
