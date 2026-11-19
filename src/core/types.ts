/**
 * Shared contract between the local server and the browser client.
 * Platform-neutral: no DOM and no Node APIs may be referenced from src/core.
 */

// ───────────────────────────── Document ─────────────────────────────

export const SECTION_STATUSES = ['draft', 'ready', 'in-progress', 'done', 'blocked'] as const;
export type SectionStatus = (typeof SECTION_STATUSES)[number];

/** A chapter as stored on disk. `path` is relative to the spec folder, posix separators, ends in `.md`. */
export interface SpecFileData {
  path: string;
  content: string;
  /** Hash of `content` (see hashText). Used for optimistic concurrency. */
  hash: string;
  mtimeMs: number;
}

export interface SectionMarker {
  /** `section` or the legacy `card`. Preserved when the marker is rewritten. */
  prefix: string;
  id: string;
  status: SectionStatus | null;
  /** Attributes other than id and status, in source order. Preserved on rewrite. */
  extra: Array<[name: string, value: string]>;
}

export interface Section {
  /** Unique within the chapter. */
  id: string;
  /** `<chapterKey>#<id>`. Unique within the workspace. */
  ref: string;
  chapterKey: string;
  level: number;
  title: string;
  status: SectionStatus | null;
  /** True when the id comes from a marker rather than being derived from the title. */
  hasMarker: boolean;
  marker: SectionMarker | null;
  parentId: string | null;
  /** Ids of direct subsections, in document order. */
  childIds: string[];
  /** 0 for a section with no parent. */
  depth: number;
  /** Line index of the heading (0-based) in the chapter's lines. */
  headingLine: number;
  /** Exclusive end line of the section's own body (the next heading of any level, or EOF). */
  ownEndLine: number;
  /** Exclusive end line of the section including all subsections. */
  subtreeEndLine: number;
  /** The section's own body: text after the heading line up to the next heading, trimmed of blank edges. */
  body: string;
  /** Refs this section links to, as written (unresolved link targets). */
  links: LinkTarget[];
  /** Marked `context="always"`: this section and everything beneath it is sent with every run. */
  pinned: boolean;
}

export interface Chapter {
  /** Path without the `.md` extension. */
  key: string;
  path: string;
  title: string;
  hash: string;
  content: string;
  lines: string[];
  /** Line ending used by the file, preserved on write. */
  eol: '\n' | '\r\n';
  frontmatter: Record<string, string>;
  /** Exclusive end line of the frontmatter block (0 when absent). */
  frontmatterEndLine: number;
  /** Text between frontmatter and the first heading, trimmed of blank edges. */
  preamble: string;
  sections: Section[];
  /** Links written in the preamble. */
  preambleLinks: LinkTarget[];
  /** Frontmatter `context: always`: the whole chapter is sent with every run. */
  pinned: boolean;
  /** Frontmatter `parent: "[[chapter#section]]"`: the section this chapter continues, for lineage. */
  parent: LinkTarget | null;
  /** 1 when the file starts with a byte-order mark, which is kept but never parsed. */
  bomLength: number;
}

/** A wikilink as written: `[[chapter#section|label]]`. */
export interface LinkTarget {
  /** Chapter name as written, or null for a same-chapter link (`[[#id]]`). */
  chapter: string | null;
  /** Section id, or null for a link to a whole chapter. */
  sectionId: string | null;
  label: string | null;
}

export type ResolvedLink =
  | { kind: 'section'; ref: string; chapterKey: string; sectionId: string }
  | { kind: 'chapter'; chapterKey: string }
  /** The target names more than one section. Never resolved by guessing. */
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'broken' };

// ───────────────────────────── Context ─────────────────────────────

export type RunScope = 'slice' | 'chain';

export type ContextRole = 'pinned' | 'preamble' | 'lineage' | 'reference' | 'target';

export interface ContextPart {
  role: ContextRole;
  /** Section ref, or the chapter key for a preamble, a pinned chapter or a chapter reference. */
  ref: string;
  title: string;
  chars: number;
  /** Hash of this part's text, so a later compile can say which part changed. */
  hash: string;
}

export interface CompiledContext {
  targetRef: string;
  scope: RunScope;
  /** Hash of the specification text in the context (every part, not the fixed brief). */
  revision: string;
  text: string;
  chars: number;
  tokensEstimate: number;
  parts: ContextPart[];
  /** Refs of every section whose text appears in the context: pinned, lineage, references and target. */
  includedRefs: string[];
  /** The sections the run is asked to build: the target and, for a chain, everything beneath it. */
  coveredRefs: string[];
}

// ───────────────────────────── Git ─────────────────────────────

export interface GitState {
  /** null when HEAD is detached. */
  branch: string | null;
  /** null when the repository has no commits yet. */
  head: string | null;
  /** Chapter paths (relative to the spec folder) with uncommitted changes, including untracked and deleted. */
  dirtySpecFiles: string[];
}

export interface Commit {
  sha: string;
  shortSha: string;
  author: string;
  /** ISO 8601. */
  date: string;
  subject: string;
}

export interface SectionVersion {
  /** null for the uncommitted working copy. */
  commit: Commit | null;
  title: string;
  /** Heading line plus own body, as raw markdown. */
  source: string;
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string | null;
  /** Run id when the worktree belongs to a run. */
  runId: string | null;
  isMain: boolean;
}

// ───────────────────────────── Workspace ─────────────────────────────

export interface WorkspaceSnapshot {
  name: string;
  root: string;
  /** Spec folder relative to root. */
  specDir: string;
  /** null when the workspace is not a git repository. */
  git: GitState | null;
  files: SpecFileData[];
  /** Whether runs can be started here, and the reason when they cannot. */
  runs: { available: boolean; reason: string | null };
  /** Whether this server starts agents or only reads the record of runs, see spec/05-server.md#run-mode. */
  runMode: RunMode;
}

/**
 * Whether a server starts agents, or only reads runs: started as `sakuban` in a browser it only
 * reads, and agents run from the desktop app.
 */
export type RunMode = 'execute' | 'read-only';

export interface WriteFileRequest {
  path: string;
  content: string;
  /** Hash the edit was based on; null to create a new chapter. */
  baseHash: string | null;
}

export interface WriteFileConflict {
  error: 'conflict';
  /** Current state on disk; null when the file no longer exists. */
  file: SpecFileData | null;
}

// ───────────────────────────── Agents ─────────────────────────────

export interface AgentModel {
  id: string;
  label: string;
}

export interface AgentInfo {
  id: string;
  label: string;
  available: boolean;
  version: string | null;
  /** Why the agent is unavailable, when it is. */
  reason: string | null;
  models: AgentModel[];
  /** Effort levels the agent accepts, empty when it has none. */
  efforts: string[];
  defaultModel: string | null;
  /** How this agent's runs are isolated, as the author's settings say. */
  isolation: IsolationMode;
  /** The isolation modes its adapter supports; always includes `off`. */
  isolationModes: IsolationMode[];
  /** A warning the agent itself gives about how its sign-in is billed, shown beside it; null for none. */
  billingNote: string | null;
}

/**
 * Where a run's agent does its work, see spec/03-execution.md#isolation. `off`: on the author's
 * machine, in the run's worktree. `container`: the agent on the machine, its tools in a Docker
 * container with no network. `sandbox`: the agent and its commands in a Docker Sandbox.
 */
export type IsolationMode = 'off' | 'container' | 'sandbox';

/** An isolated run's copy of its work, outside the author's machine. Shared by its continuations. */
export type RunIsolation =
  | {
      mode: 'container';
      /** Docker volume holding the clone the agent's tools work in. */
      volume: string;
      /** The image the tools run in. */
      image: string;
    }
  | {
      mode: 'sandbox';
      /** Name of the Docker Sandbox. */
      sandbox: string;
    };

// ───────────────────────────── Runs ─────────────────────────────

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface TokenCounts {
  /** Uncached input tokens. null when the agent did not report usage. */
  inputTokens: number | null;
  /** Output tokens as the agent reports them. */
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** Reasoning tokens where reported separately. Informational: never added into outputTokens. */
  reasoningTokens: number | null;
  costUsd: number | null;
}

export interface RunUsage extends TokenCounts {
  /** Model round-trips, as the agent counts them. */
  turns: number | null;
  /** Per-model breakdown when the agent reports one. */
  byModel: Record<string, TokenCounts>;
  /** False while a run is in progress, or when the agent ended without reporting final totals. */
  complete: boolean;
  /** True when costUsd is list-price arithmetic rather than money charged (e.g. a subscription login). */
  costIsEstimate: boolean;
}

export interface FileChange {
  path: string;
  /** Previous path, for a rename. */
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number;
  removed: number;
  binary: boolean;
}

export interface RunOutcome {
  /** The model's closing message. */
  summary: string | null;
  /** Commits on the run's branch after baseCommit. */
  commits: Array<{ sha: string; subject: string }>;
  /** Changes outside the specification folder: the implementation. */
  files: FileChange[];
  /** Changes inside the specification folder: proposals for the author to review, never adopted with the code. */
  specFiles: FileChange[];
  /** Lines added and removed across `files` only. */
  added: number;
  removed: number;
  headCommit: string | null;
}

export type RunEndReason =
  | 'completed'
  /** The agent ran and reported an error, or exited without finishing. */
  | 'agent-error'
  /** The account behind the agent ran out of usage. `Run.resetsAt` says when it comes back, when the agent said. */
  | 'usage-limit'
  /** The agent is not signed in, or its sign-in was refused. */
  | 'sign-in'
  /** The model provider failed: overloaded, a server error, or the connection to it. */
  | 'provider-error'
  /** The workspace's setup command failed, so the agent was never started. */
  | 'setup-failed'
  | 'cancelled'
  | 'timeout'
  | 'interrupted'
  | 'spawn-failed'
  /** The agent's work could not be brought out of its container or sandbox; it is still there. */
  | 'bring-out-failed';

/**
 * Endings that say nothing about the quality of the model's work: the account, the sign-in, the
 * provider, the machine or the setup stopped it. A tally of how a model's runs turn out leaves
 * these out, and such a run can be resumed as it stands.
 */
export const OUTSIDE_ENDINGS: readonly RunEndReason[] = [
  'usage-limit',
  'sign-in',
  'provider-error',
  'setup-failed',
  'interrupted',
  'spawn-failed',
  'bring-out-failed',
];

/** How a run ended, as its agent's own work had it. See `Run.agentEnding`. */
export interface RunEnding {
  status: RunStatus;
  endReason: RunEndReason | null;
  error: string | null;
  /** For an ending on a usage limit: when the agent said the limit resets. */
  resetsAt?: string | null;
  /** The agent's closing summary, kept so bringing the work out later can still show it. */
  summary?: string | null;
}

/** Why a run continues another: the specification changed, or the run is picked up where it stopped. */
export type ContinuationKind = 'changes' | 'resume';

/** One run of the workspace's setup or check command, see the author's configuration. */
export interface ScriptResult {
  /** The command exactly as it was started: program and arguments, no shell. */
  command: string[];
  startedAt: string;
  /** null while it is still running. */
  finishedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  /** True when it exited with code 0. */
  passed: boolean;
  /**
   * Why it did not finish by itself: stopped, past its time limit, or could not be started. Also
   * set when something it started could not be stopped after it ended, or when what a check changed
   * in the worktree could not all be undone.
   */
  error: string | null;
  /** The last lines of what it printed; the whole output is kept with the run's files. */
  outputTail: string;
}

export type RunVerdict = 'adopted' | 'rejected';

export interface Run {
  id: string;
  sectionRef: string;
  sectionTitle: string;
  scope: RunScope;
  /** The sections this run was asked to build: the target and, for a chain, everything beneath it. */
  coveredRefs: string[];
  agentId: string;
  agentLabel: string;
  agentVersion: string | null;
  /** Model as requested. */
  model: string | null;
  /** Model the agent reported actually using, when it says. */
  resolvedModel: string | null;
  effort: string | null;
  /** The exact command line the agent was started with (the context itself is not included). */
  command: string[];
  /** The agent's own session id, used to continue the run. */
  sessionId: string | null;
  /**
   * Whether the agent saved that session. Sakuban allocates an id before the agent starts, and
   * some agents write the session only once it holds a message, so an allocated id is not by
   * itself something to continue. Absent on records made before this was kept: read as saved.
   */
  sessionSaved?: boolean;
  /** Set on a continuation: the run whose worktree, branch and session this one carries on. */
  parentRunId: string | null;
  /** On a continuation, why it continues its parent. Records made before resuming existed have none: read that as `changes`. */
  continuation?: ContinuationKind | null;
  revision: string;
  contextChars: number;
  contextTokensEstimate: number;
  /** What made up the context, with a hash per part. */
  contextParts: ContextPart[];
  status: RunStatus;
  endReason: RunEndReason | null;
  /**
   * The ending the agent's own work had, kept when bringing that work out of its container or
   * sandbox failed: a later bring-out that works restores it, and one that fails keeps it. null
   * while the work has not been stranded.
   */
  agentEnding?: RunEnding | null;
  createdAt: string;
  /** When the agent's process was started. */
  startedAt: string | null;
  /**
   * When the agent's process ended, as recorded beside it at that moment, also when no server was
   * watching; for a process killed together with that record keeper, the last time it wrote
   * output. A run's duration is measured from `startedAt` to here. null while it runs, for a run
   * that never started an agent, and on records made before this was kept.
   */
  agentExitedAt?: string | null;
  /** When Sakuban had finished recording the run: leftovers committed, changes measured. */
  finishedAt: string | null;
  /** For a run that ended on a usage limit: when the agent said the limit resets. */
  resetsAt?: string | null;
  /** The workspace's setup command, run in the worktree before the agent. Absent when none is configured. */
  setup?: ScriptResult | null;
  /** The workspace's check command, run in the worktree after an agent that succeeded. Absent when none is configured. */
  check?: ScriptResult | null;
  /** The author's HEAD and branch when the run was created. */
  startCommit: string | null;
  startBranch: string | null;
  /** Commit the run's diff is measured against: startCommit, or the spec snapshot built on it. */
  baseCommit: string | null;
  branch: string | null;
  /** Absolute path. */
  worktreePath: string | null;
  worktreeRemoved: boolean;
  usage: RunUsage;
  outcome: RunOutcome | null;
  /** The author's decision about this run's work. */
  verdict: RunVerdict | null;
  /** When the run's code was applied to the author's checkout, staged for review. */
  appliedAt?: string | null;
  /** What the author decided about each of the run's proposals, by proposal key. */
  proposalDecisions?: Record<string, ProposalDecision>;
  /**
   * The run's isolated copy of its work, when its agent ran in a container or a sandbox. Absent or
   * null: it ran on the author's machine, in its worktree.
   */
  isolation?: RunIsolation | null;
  error: string | null;
  exitCode: number | null;
}

export type ProposalDecision = 'accepted' | 'declined';

// ───────────────────────────── Branches ─────────────────────────────

/** A local branch that changed the specification, see spec/03-execution.md#branch-proposals. */
export interface BranchInfo {
  /** Short branch name, as `git branch` shows it. */
  name: string;
  /** The commit at its tip. */
  tip: string;
  /** When the tip was committed, ISO 8601. */
  tipAt: string;
  /** Where it left the author's current commit. */
  base: string;
  /** Specification files it changed since `base`. */
  specFiles: number;
}

export interface BranchProposals {
  branch: string;
  base: string;
  tip: string;
  /** Each specification file the branch changed, at `base` and at `tip`. */
  files: import('./proposals.ts').ProposalFile[];
  /** What the author decided so far, by proposal key. */
  decisions: Record<string, ProposalDecision>;
}

export type RunEventKind = 'status' | 'text' | 'thinking' | 'tool' | 'tool-result' | 'stderr' | 'error';

export interface RunEvent {
  seq: number;
  /** ISO 8601. */
  at: string;
  kind: RunEventKind;
  /** Prose for text/thinking/status/stderr/error; a one-line summary for tool and tool-result. */
  text: string;
  /** Tool name for `tool` events. */
  tool?: string;
  /** Tool input or output, truncated. */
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
  /**
   * The revision the author was shown. When given and the server compiles a different one, the
   * request is refused with 409 so that what the author saw is what runs.
   */
  expectedRevision?: string | null;
}

export interface RunDiff {
  diff: string;
  files: FileChange[];
}

// ───────────────────────────── Events ─────────────────────────────

export type ServerEvent =
  | { type: 'hello' }
  | { type: 'files'; changed: SpecFileData[]; removed: string[]; git: GitState | null }
  | { type: 'git'; git: GitState | null }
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
