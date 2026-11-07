import type Anthropic from '@anthropic-ai/sdk';
import { DocumentState } from '../../types';
import { compileCardContextSlice, SliceOptions } from '../contextCompiler';
import { addNote, claimCard, isClaimActive, releaseCard, SpecError, updateCard } from '../specOps';
import { AgentCallbacks, addUsage, describeAgentError, runAgentTurn } from './claudeAgent';
import { FileChange, Git, relativeTo } from './git';
import { StudioHost } from './host';
import { applyProposal } from './proposals';
import { AgentConfig, CLAUDE_MODELS, COMMAND_PRESETS, EMPTY_USAGE, SessionUsage, SpecProposal, StudioSession, TranscriptItem } from './types';

/**
 * Orchestrates a card's agent session: worktree, agent runs, review, merge. The UI owns the
 * session object and passes an `update` callback; every change produces a new object so React
 * re-renders, and is persisted by the caller.
 */

export interface StudioDeps {
  host: StudioHost;
  git: Git;
  /** Absolute path of the live spec file. */
  specPath: string;
  getDoc: () => DocumentState;
  /** Replaces the live document (one undo step) and optionally selects a card. */
  applyDoc: (doc: DocumentState, label: string, focusId?: string) => void;
}

const now = () => new Date().toISOString();
let seq = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function item(kind: TranscriptItem['kind'], text: string, extra: Partial<TranscriptItem> = {}): TranscriptItem {
  return { id: newId(kind), at: now(), kind, text, ...extra };
}

export function agentLabel(agent: AgentConfig): string {
  if (agent.kind === 'claude') {
    const name = CLAUDE_MODELS.find((m) => m.id === agent.model)?.name ?? agent.model;
    return `${name} · ${agent.effort === 'xhigh' ? 'extra high' : agent.effort} effort`;
  }
  return COMMAND_PRESETS.find((p) => p.id === agent.preset)?.name ?? agent.program;
}

function dirOf(path: string) {
  return path.replace(/[\\/][^\\/]*$/, '') || '/';
}

/** Applies a doc change from an agent-related spec operation, reporting SpecErrors as text. */
function trySpec(deps: StudioDeps, label: string, fn: (doc: DocumentState) => DocumentState, focusId?: string): string | null {
  try {
    deps.applyDoc(fn(deps.getDoc()), label, focusId);
    return null;
  } catch (e) {
    return e instanceof SpecError || e instanceof Error ? e.message : String(e);
  }
}

/** Finds the repository for the spec; null when the spec isn't inside one. */
export async function findRepository(deps: Pick<StudioDeps, 'git' | 'specPath'>) {
  return deps.git.repoInfo(dirOf(deps.specPath));
}

export async function startSession(deps: StudioDeps, cardId: string, agent: AgentConfig): Promise<StudioSession> {
  const card = deps.getDoc().cards[cardId];
  if (!card) throw new Error('That card no longer exists.');
  const repo = await findRepository(deps);
  if (!repo) throw new Error('The spec is not inside a git repository.');
  const wt = await deps.git.createWorktree(repo.root, cardId);
  const agentName = `${agent.kind === 'claude' ? 'claude' : agent.preset}:${cardId}`;
  const session: StudioSession = {
    version: 1,
    cardId,
    cardTitle: card.title,
    repoRoot: repo.root,
    baseBranch: repo.branch,
    baseCommit: wt.baseCommit,
    branch: wt.branch,
    worktreePath: wt.path,
    createdAt: now(),
    updatedAt: now(),
    status: 'ready',
    agent,
    agentName,
    transcript: [
      item(
        'system',
        `Worktree ready on branch \`${wt.branch}\`, starting from ${repo.branch ?? 'HEAD'} at ${wt.baseCommit.slice(0, 7)}. Uncommitted changes in your main checkout are not included.`
      ),
    ],
    apiMessages: [],
    proposals: [],
    usage: { ...EMPTY_USAGE },
  };
  trySpec(deps, 'Start agent session', (doc) =>
    addNote(doc, cardId, agentName, `Agent session started on branch ${wt.branch}`)
  );
  return session;
}

/** First message of a session: the card's context slice plus how to work in the worktree. */
export function buildKickoff(deps: StudioDeps, session: StudioSession, instructions: string, sliceOptions: SliceOptions = {}) {
  const doc = deps.getDoc();
  const slice = compileCardContextSlice(session.cardId, doc.cards, { preamble: doc.preamble, ...sliceOptions });
  const specRel = relativeTo(session.repoRoot, deps.specPath);
  return [
    `You are working on the card "${session.cardTitle}" (id \`${session.cardId}\`).`,
    `Your worktree is on branch \`${session.branch}\`. ${specRel ? `The spec file \`${specRel}\` is read-only for you; change the spec only through proposals.` : ''}`,
    '',
    '<context_slice>',
    slice?.markdownSlice ?? '(card not found)',
    '</context_slice>',
    '',
    instructions.trim() || 'Implement this card so its acceptance criteria are met.',
  ].join('\n');
}

/** Claims (or re-claims, extending the lease) the card for the session's agent. */
function claimForRun(deps: StudioDeps, session: StudioSession): string | null {
  const card = deps.getDoc().cards[session.cardId];
  if (!card || card.status === 'done') return null;
  if (isClaimActive(card) && card.owner !== session.agentName) {
    return `Card is claimed by ${card.owner}; the agent runs anyway, but coordinate with them.`;
  }
  return trySpec(deps, 'Agent claims card', (doc) => claimCard(doc, session.cardId, session.agentName, { ttlMinutes: 60 }));
}

/**
 * Releases the agent's claim. After a run the card stays in progress (its changes wait for
 * review, so no other agent should pick it up); closing a session hands it back as ready.
 */
function releaseForRun(deps: StudioDeps, session: StudioSession, note: string, status: 'in-progress' | 'ready' = 'in-progress') {
  const card = deps.getDoc().cards[session.cardId];
  if (card?.owner !== session.agentName) return;
  trySpec(deps, 'Agent releases card', (doc) => releaseCard(doc, session.cardId, session.agentName, { note, status }));
}

export interface RunHandlers {
  update: (fn: (s: StudioSession) => StudioSession) => void;
  approveCommand: (command: string) => Promise<boolean>;
  signal: AbortSignal;
}

/** Runs one turn of the built-in Claude agent. */
export async function runClaude(
  deps: StudioDeps,
  session: StudioSession,
  userText: string,
  apiKey: string,
  h: RunHandlers,
  client?: Anthropic
): Promise<void> {
  if (session.agent.kind !== 'claude') throw new Error('This session uses an external agent.');
  const first = session.apiMessages.length === 0;
  const prompt = first ? buildKickoff(deps, session, userText) : userText;
  const claimProblem = claimForRun(deps, session);
  h.update((s) => ({
    ...s,
    status: 'working',
    transcript: [
      ...s.transcript,
      item('user', userText || 'Implement this card.'),
      ...(claimProblem ? [item('system', claimProblem)] : []),
    ],
  }));

  // Streaming text is appended to the last agent/thinking item.
  let current: string | null = null;
  const append = (kind: 'agent' | 'thinking', delta: string) =>
    h.update((s) => {
      const transcript = [...s.transcript];
      const last = transcript[transcript.length - 1];
      if (current && last?.id === current) transcript[transcript.length - 1] = { ...last, text: last.text + delta };
      else {
        const next = item(kind, delta);
        current = next.id;
        transcript.push(next);
      }
      return { ...s, transcript };
    });
  const callbacks: AgentCallbacks = {
    onBlockStart: () => (current = null),
    onText: (d) => append('agent', d),
    onThinking: (d) => append('thinking', d),
    onToolStart: (id, name, input) => {
      current = null;
      h.update((s) => ({ ...s, transcript: [...s.transcript, item('tool', '', { id: `tool-${id}`, tool: { name, input } })] }));
    },
    onToolResult: (id, result, isError) =>
      h.update((s) => ({
        ...s,
        transcript: s.transcript.map((t) => (t.id === `tool-${id}` && t.tool ? { ...t, tool: { ...t.tool, result, isError, pendingApproval: false } } : t)),
      })),
    onUsage: (u: SessionUsage) => h.update((s) => ({ ...s, usage: addUsage(s.usage, u) })),
  };

  try {
    const result = await runAgentTurn({
      apiKey,
      client,
      model: session.agent.model,
      effort: session.agent.effort,
      messages: session.apiMessages as Anthropic.Beta.BetaMessageParam[],
      userMessage: prompt,
      callbacks,
      signal: h.signal,
      tools: {
        host: deps.host,
        worktree: session.worktreePath,
        specPath: relativeTo(session.repoRoot, deps.specPath),
        getDoc: deps.getDoc,
        approveCommand: h.approveCommand,
        propose: (p) =>
          h.update((s) => ({ ...s, proposals: [...s.proposals, { ...p, id: newId('proposal'), state: 'pending' }] })),
      },
    });
    h.update((s) => ({
      ...s,
      apiMessages: result.messages,
      status: 'review',
      updatedAt: now(),
      transcript:
        result.stopReason === 'refusal' || result.stopReason === 'max_steps'
          ? [...s.transcript, item('system', result.summary)]
          : s.transcript,
    }));
  } catch (e) {
    h.update((s) => ({ ...s, status: 'review', updatedAt: now(), transcript: [...s.transcript, item('error', describeAgentError(e))] }));
  } finally {
    releaseForRun(deps, session, 'Agent run finished; changes are waiting for review');
  }
}

/** Parses one line of Claude Code `--output-format stream-json` into transcript items. */
export function parseClaudeCodeLine(line: string): { items: TranscriptItem[]; usage?: SessionUsage } | null {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  if (!event || typeof event !== 'object' || typeof event.type !== 'string') return null;
  const items: TranscriptItem[] = [];
  if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
    for (const block of event.message.content) {
      if (block.type === 'text' && block.text?.trim()) items.push(item('agent', block.text));
      else if (block.type === 'tool_use') items.push(item('tool', '', { tool: { name: block.name, input: block.input ?? {} } }));
    }
    return { items };
  }
  if (event.type === 'result') {
    const u = event.usage ?? {};
    return {
      items: event.is_error ? [item('error', String(event.result ?? 'The agent reported an error.'))] : [],
      usage: {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
        costUsd: Number(event.total_cost_usd ?? 0),
      },
    };
  }
  return { items };
}

/** Runs an external agent CLI in the worktree with the kickoff prompt on stdin. */
export async function runCommand(deps: StudioDeps, session: StudioSession, userText: string, h: RunHandlers): Promise<void> {
  if (session.agent.kind !== 'command') throw new Error('This session uses the built-in agent.');
  const { program, args } = session.agent;
  const specRel = relativeTo(session.repoRoot, deps.specPath);
  const prompt = [
    buildKickoff(deps, session, userText),
    '',
    `Do not edit ${specRel ?? 'the spec file'} in this worktree. When you are done, end with a short summary of what you changed and how you verified it.`,
    'If the `sakuban` CLI is available, the environment variables SAKUBAN_SPEC and SAKUBAN_AGENT are set for it: use `sakuban note <card> "..."` for decisions and `sakuban done <card> --outcome "..."` when the acceptance criteria are met.',
  ].join('\n');
  const claimProblem = claimForRun(deps, session);
  h.update((s) => ({
    ...s,
    status: 'working',
    transcript: [
      ...s.transcript,
      item('user', userText || 'Implement this card.'),
      item('system', `Running \`${[program, ...args].join(' ')}\` in the worktree.`),
      ...(claimProblem ? [item('system', claimProblem)] : []),
    ],
  }));

  const isClaudeCode = args.includes('stream-json');
  let raw: string[] = [];
  const flush = () => {
    if (!raw.length) return;
    const text = raw.join('\n');
    raw = [];
    h.update((s) => ({ ...s, transcript: [...s.transcript, item('output', text)] }));
  };
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    const proc = await deps.host.spawn(
      program,
      args,
      session.worktreePath,
      (line, stream) => {
        const parsed = isClaudeCode && stream === 'stdout' ? parseClaudeCodeLine(line) : null;
        if (parsed) {
          flush();
          h.update((s) => ({
            ...s,
            usage: parsed.usage ? addUsage(s.usage, parsed.usage) : s.usage,
            transcript: [...s.transcript, ...parsed.items],
          }));
          return;
        }
        raw.push(line);
        flushTimer ??= setTimeout(() => {
          flushTimer = null;
          flush();
        }, 150);
      },
      { stdin: prompt, env: { SAKUBAN_SPEC: deps.specPath, SAKUBAN_AGENT: session.agentName } }
    );
    const onAbort = () => void proc.kill();
    h.signal.addEventListener('abort', onAbort);
    const code = await proc.done;
    h.signal.removeEventListener('abort', onAbort);
    if (flushTimer) clearTimeout(flushTimer);
    flush();
    h.update((s) => ({
      ...s,
      status: 'review',
      updatedAt: now(),
      transcript: [
        ...s.transcript,
        item(code === 0 ? 'system' : 'error', h.signal.aborted ? 'Stopped.' : code === 0 ? 'The agent finished.' : `The agent exited with code ${code}.`),
      ],
    }));
  } catch (e) {
    flush();
    h.update((s) => ({
      ...s,
      status: 'review',
      transcript: [...s.transcript, item('error', `${e instanceof Error ? e.message : String(e)}. Is \`${program}\` installed?`)],
    }));
  } finally {
    releaseForRun(deps, session, 'Agent run finished; changes are waiting for review');
  }
}

export async function loadChanges(deps: StudioDeps, session: StudioSession): Promise<FileChange[]> {
  return deps.git.changes(session.worktreePath, session.baseCommit);
}

function commitMessage(session: StudioSession, summary?: string) {
  return `${session.cardTitle}\n\n${summary ? `${summary.trim()}\n\n` : ''}Sakuban-Card: ${session.cardId}\nAgent: ${session.agentName}`;
}

/**
 * Commits the worktree and merges the branch into the main checkout. The spec file is put back
 * to its base version first: spec changes go through proposals, never through the branch.
 */
export async function mergeSession(
  deps: StudioDeps,
  session: StudioSession,
  opts: { removeWorktree: boolean }
): Promise<{ ok: true; sha: string; revertedSpec: boolean } | { ok: false; error: string }> {
  const specRel = relativeTo(session.repoRoot, deps.specPath);
  let revertedSpec = false;
  if (specRel) {
    const changes = await deps.git.changes(session.worktreePath, session.baseCommit);
    if (changes.some((c) => c.path === specRel)) {
      await deps.git.discardFile(session.worktreePath, session.baseCommit, specRel);
      revertedSpec = true;
    }
  }
  const lastAgentText = [...session.transcript].reverse().find((t) => t.kind === 'agent')?.text;
  await deps.git.commitAll(session.worktreePath, commitMessage(session, lastAgentText?.slice(0, 2000)));
  const commits = await deps.git.log(session.worktreePath, session.baseCommit);
  if (commits.length === 0) return { ok: false, error: 'There are no changes to merge.' };

  const result = await deps.git.merge(session.repoRoot, session.branch, `Merge ${session.branch}: ${session.cardTitle}`);
  if (!result.ok) return result;
  trySpec(deps, 'Record merge', (doc) =>
    addNote(doc, session.cardId, session.agentName, `Merged ${session.branch} (${commits.length} commit${commits.length === 1 ? '' : 's'}) as ${result.sha.slice(0, 7)}`)
  );
  if (opts.removeWorktree) await deps.git.removeWorktree(session.repoRoot, session.worktreePath, session.branch, true);
  return { ok: true, sha: result.sha, revertedSpec };
}

/** Ends a session without merging: removes the worktree and (optionally) its branch. */
export async function discardSession(deps: StudioDeps, session: StudioSession, deleteBranch: boolean) {
  await deps.git.removeWorktree(session.repoRoot, session.worktreePath, session.branch, deleteBranch);
  releaseForRun(deps, session, 'Agent session closed without merging', 'ready');
  const card = deps.getDoc().cards[session.cardId];
  if (card?.status === 'in-progress' && !isClaimActive(card)) {
    trySpec(deps, 'Close agent session', (doc) => updateCard(doc, session.cardId, session.agentName, { status: 'ready' }, { note: 'Agent session closed without merging', force: true }));
  }
}

export function acceptProposal(deps: StudioDeps, session: StudioSession, proposal: SpecProposal): string | null {
  return trySpec(
    deps,
    'Apply agent proposal',
    (doc) => applyProposal(doc, proposal, session.agentName).doc,
    proposal.action === 'add_child' ? undefined : proposal.cardId
  );
}
