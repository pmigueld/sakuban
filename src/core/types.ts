export const SECTION_STATUSES = ['draft', 'ready', 'in-progress', 'done', 'blocked'] as const;
export type SectionStatus = (typeof SECTION_STATUSES)[number];

export interface SpecFileData {
  path: string;
  content: string;
  hash: string;
  mtimeMs: number;
}

export interface SectionMarker {
  prefix: string;
  id: string;
  status: SectionStatus | null;
  extra: Array<[name: string, value: string]>;
}

export interface Section {
  id: string;
  ref: string;
  chapterKey: string;
  level: number;
  title: string;
  status: SectionStatus | null;
  hasMarker: boolean;
  marker: SectionMarker | null;
  parentId: string | null;
  childIds: string[];
  depth: number;
  headingLine: number;
  ownEndLine: number;
  subtreeEndLine: number;
  body: string;
  links: LinkTarget[];
  pinned: boolean;
}

export interface Chapter {
  key: string;
  path: string;
  title: string;
  hash: string;
  content: string;
  lines: string[];
  eol: '\n' | '\r\n';
  frontmatter: Record<string, string>;
  frontmatterEndLine: number;
  preamble: string;
  sections: Section[];
  preambleLinks: LinkTarget[];
  pinned: boolean;
  parent: LinkTarget | null;
  bomLength: number;
}

export interface LinkTarget {
  chapter: string | null;
  sectionId: string | null;
  label: string | null;
}

export type ResolvedLink =
  | { kind: 'section'; ref: string; chapterKey: string; sectionId: string }
  | { kind: 'chapter'; chapterKey: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'broken' };

export type RunScope = 'slice' | 'chain';

export type ContextRole = 'pinned' | 'preamble' | 'lineage' | 'reference' | 'target';

export interface ContextPart {
  role: ContextRole;
  ref: string;
  title: string;
  chars: number;
  hash: string;
}

export interface CompiledContext {
  targetRef: string;
  scope: RunScope;
  revision: string;
  text: string;
  chars: number;
  tokensEstimate: number;
  parts: ContextPart[];
  includedRefs: string[];
  coveredRefs: string[];
}

export interface GitState {
  branch: string | null;
  head: string | null;
  dirtySpecFiles: string[];
}

export interface Commit {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
}

export interface SectionVersion {
  commit: Commit | null;
  title: string;
  source: string;
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string | null;
  runId: string | null;
  isMain: boolean;
}

export type RunBlocker = 'read-only' | 'other-server' | 'no-repository' | 'no-commits' | 'operation' | 'unsupported';

export interface RunsAvailability {
  available: boolean;
  reason: string | null;
  blocker?: RunBlocker;
}

export interface WorkspaceSnapshot {
  name: string;
  root: string;
  specDir: string;
  git: GitState | null;
  files: SpecFileData[];
  runs: RunsAvailability;
  runMode: RunMode;
}

export type RepositoryState = Pick<WorkspaceSnapshot, 'git' | 'runs'>;

export type RunMode = 'execute' | 'read-only';

export interface WriteFileRequest {
  path: string;
  content: string;
  baseHash: string | null;
}

export interface WriteFileConflict {
  error: 'conflict';
  file: SpecFileData | null;
}

export interface AgentModel {
  id: string;
  label: string;
}

export interface AgentInfo {
  id: string;
  label: string;
  available: boolean;
  version: string | null;
  reason: string | null;
  models: AgentModel[];
  efforts: string[];
  defaultModel: string | null;
  isolation: IsolationMode;
  isolationModes: IsolationMode[];
  billingNote: string | null;
}

export type IsolationMode = 'off' | 'container' | 'sandbox';

export type RunIsolation =
  | {
      mode: 'container';
      volume: string;
      image: string;
    }
  | {
      mode: 'sandbox';
      sandbox: string;
    };

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface TokenCounts {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  costUsd: number | null;
}

export interface RunUsage extends TokenCounts {
  turns: number | null;
  byModel: Record<string, TokenCounts>;
  complete: boolean;
  costIsEstimate: boolean;
}

export interface FileChange {
  path: string;
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number;
  removed: number;
  binary: boolean;
}

export interface RunOutcome {
  summary: string | null;
  commits: Array<{ sha: string; subject: string }>;
  files: FileChange[];
  specFiles: FileChange[];
  added: number;
  removed: number;
  headCommit: string | null;
}

export type RunEndReason =
  | 'completed'
  | 'agent-error'
  | 'usage-limit'
  | 'sign-in'
  | 'provider-error'
  | 'setup-failed'
  | 'cancelled'
  | 'timeout'
  | 'interrupted'
  | 'spawn-failed'
  | 'bring-out-failed';

export const OUTSIDE_ENDINGS: readonly RunEndReason[] = [
  'usage-limit',
  'sign-in',
  'provider-error',
  'setup-failed',
  'interrupted',
  'spawn-failed',
  'bring-out-failed',
];

export interface RunEnding {
  status: RunStatus;
  endReason: RunEndReason | null;
  error: string | null;
  resetsAt?: string | null;
  summary?: string | null;
}

export type ContinuationKind = 'changes' | 'resume';

export interface ScriptResult {
  command: string[];
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  passed: boolean;
  error: string | null;
  outputTail: string;
}

export type RunVerdict = 'adopted' | 'rejected';

export interface Run {
  id: string;
  sectionRef: string;
  sectionTitle: string;
  scope: RunScope;
  coveredRefs: string[];
  agentId: string;
  agentLabel: string;
  agentVersion: string | null;
  model: string | null;
  resolvedModel: string | null;
  effort: string | null;
  command: string[];
  sessionId: string | null;
  sessionSaved?: boolean;
  parentRunId: string | null;
  continuation?: ContinuationKind | null;
  revision: string;
  contextChars: number;
  contextTokensEstimate: number;
  contextParts: ContextPart[];
  status: RunStatus;
  endReason: RunEndReason | null;
  agentEnding?: RunEnding | null;
  createdAt: string;
  startedAt: string | null;
  agentExitedAt?: string | null;
  finishedAt: string | null;
  resetsAt?: string | null;
  setup?: ScriptResult | null;
  check?: ScriptResult | null;
  startCommit: string | null;
  startBranch: string | null;
  baseCommit: string | null;
  branch: string | null;
  worktreePath: string | null;
  worktreeRemoved: boolean;
  usage: RunUsage;
  outcome: RunOutcome | null;
  verdict: RunVerdict | null;
  appliedAt?: string | null;
  proposalDecisions?: Record<string, ProposalDecision>;
  isolation?: RunIsolation | null;
  error: string | null;
  exitCode: number | null;
}

export type ProposalDecision = 'accepted' | 'declined';

export interface BranchInfo {
  name: string;
  tip: string;
  tipAt: string;
  base: string;
  specFiles: number;
}

export interface BranchProposals {
  branch: string;
  base: string;
  tip: string;
  files: import('./proposals.ts').ProposalFile[];
  decisions: Record<string, ProposalDecision>;
}

export type RunEventKind = 'status' | 'text' | 'thinking' | 'tool' | 'tool-result' | 'stderr' | 'error';

export interface RunEvent {
  seq: number;
  at: string;
  kind: RunEventKind;
  text: string;
  tool?: string;
  detail?: string;
  isError?: boolean;
}

export interface RunTarget {
  agentId: string;
  model: string | null;
  effort?: string | null;
}

export interface StartRunsRequest {
  sectionRef: string;
  scope: RunScope;
  targets: RunTarget[];
  expectedRevision?: string | null;
}

export interface RunDiff {
  diff: string;
  files: FileChange[];
}

export type ServerEvent =
  | { type: 'hello' }
  | { type: 'files'; changed: SpecFileData[]; removed: string[]; git: GitState | null; runs?: WorkspaceSnapshot['runs'] }
  | { type: 'git'; git: GitState | null; runs?: WorkspaceSnapshot['runs'] }
  | { type: 'run'; run: Run }
  | { type: 'run-removed'; id: string }
  | { type: 'run-event'; runId: string; event: RunEvent };

export function emptyTokenCounts(): TokenCounts {
  return {
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    costUsd: null,
  };
}

export function emptyUsage(): RunUsage {
  return { ...emptyTokenCounts(), turns: null, byModel: {}, complete: false, costIsEstimate: false };
}
