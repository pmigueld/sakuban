/**
 * The input of a continued or resumed run. It is never free text: a fixed note and, for a
 * continuation, what changed in the specification since the run being continued, part by part.
 */
import { structuredPatch } from 'diff';
import type { ContextDrift } from '../../src/core/context.ts';
import type { CompiledContext, ContextRole, Run } from '../../src/core/types.ts';

export interface ContextBlock {
  role: ContextRole;
  ref: string;
  title: string;
  text: string;
}

const GROUP_RE = /^<(pinned|lineage|references)(-\d+)?>$/;
const GROUP_END_RE = /^<\/(pinned|lineage|references)(-\d+)?>$/;
const SKIP_RE = /^<(brief|outline)(-\d+)?>$/;
const BLOCK_RE = /^<(section|chapter|preamble|target)(-\d+)? (.*)>$/;

function attribute(attrs: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  if (!match) return null;
  return match[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * Reads the parts back out of a compiled context. Tolerates the numeric tag suffix the compiler adds
 * when the specification quotes one of its tags, which may differ between two compiles.
 */
export function contextBlocks(text: string): ContextBlock[] {
  const lines = text.split('\n');
  const blocks: ContextBlock[] = [];
  let group: ContextRole | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const skip = SKIP_RE.exec(line);
    if (skip) {
      const end = `</${skip[1]}${skip[2] ?? ''}>`;
      while (i < lines.length && lines[i] !== end) i++;
      continue;
    }
    const groupStart = GROUP_RE.exec(line);
    if (groupStart) {
      group = groupStart[1] === 'references' ? 'reference' : (groupStart[1] as ContextRole);
      continue;
    }
    if (GROUP_END_RE.test(line)) {
      group = null;
      continue;
    }
    const open = BLOCK_RE.exec(line);
    if (!open) continue;
    const [, tag, suffix = '', attrs] = open;
    const role: ContextRole | null = tag === 'target' ? 'target' : tag === 'preamble' ? 'preamble' : group;
    const ref = attribute(attrs, tag === 'chapter' ? 'key' : tag === 'preamble' ? 'chapter' : 'ref');
    if (!role || ref === null) continue;
    const end = `</${tag}${suffix}>`;
    const body: string[] = [];
    i++;
    while (i < lines.length && lines[i] !== end) body.push(lines[i++]);
    blocks.push({ role, ref, title: attribute(attrs, 'title') ?? ref, text: body.join('\n') });
  }
  return blocks;
}

const ROLE_LABEL: Record<ContextRole, string> = {
  pinned: 'Pinned context',
  preamble: 'Chapter preamble',
  lineage: 'Lineage',
  reference: 'Reference',
  target: 'Target',
};

function unifiedDiff(before: string, after: string): string {
  const patch = structuredPatch('before', 'after', `${before}\n`, `${after}\n`, undefined, undefined, { context: 3 });
  const out: string[] = [];
  for (const hunk of patch.hunks) {
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) if (!line.startsWith('\\')) out.push(line);
  }
  return out.join('\n');
}

function fence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

/**
 * How a run that did not finish ended, as one clause for the agent picking it up. Only the agent's
 * own error text is quoted, and only for an agent error, where it is the one thing that says what
 * went wrong.
 */
export function unfinishedReason(run: Pick<Run, 'status' | 'endReason' | 'error'>): string | null {
  if (run.status !== 'failed' && run.status !== 'cancelled') return null;
  switch (run.endReason) {
    case 'usage-limit':
      return 'the account behind you reached its usage limit';
    case 'sign-in':
      return 'your sign-in failed';
    case 'provider-error':
      return 'the model provider failed';
    case 'timeout':
      return 'it ran past its time limit';
    case 'cancelled':
      return 'the author stopped it';
    case 'interrupted':
      return 'the machine or Sakuban stopped while you were working';
    case 'bring-out-failed':
      return 'Sakuban could not bring your work out of your container or sandbox, where it still is, as you left it';
    case 'agent-error': {
      const error = (run.error ?? '').replace(/\s+/g, ' ').trim();
      return error ? `it ended with an error: "${error.length > 300 ? `${error.slice(0, 300)}…` : error}"` : 'it ended with an error';
    }
    default:
      return 'it did not finish';
  }
}

export interface ContinuationInput {
  parentRunId: string;
  /** The full compiled context the continued run was built from. */
  before: string;
  now: CompiledContext;
  drift: ContextDrift;
  /** For a run being continued that did not finish: how it ended, see `unfinishedReason`. */
  unfinished?: string | null;
}

/** The note a continued run receives. */
export function buildContinuationNote({ parentRunId, before, now, drift, unfinished = null }: ContinuationInput): string {
  const key = (b: { role: ContextRole; ref: string }) => `${b.role}:${b.ref}`;
  const then = new Map(contextBlocks(before).map((b) => [key(b), b]));
  const current = new Map(contextBlocks(now.text).map((b) => [key(b), b]));

  const sections: string[] = [];
  const order = [...current.keys(), ...[...then.keys()].filter((k) => !current.has(k))];
  for (const k of order) {
    const old = then.get(k);
    const fresh = current.get(k);
    if (old && fresh && old.text === fresh.text) continue;
    const block = (fresh ?? old)!;
    const state = !old ? 'added' : !fresh ? 'removed' : 'changed';
    const body = unifiedDiff(old?.text ?? '', fresh?.text ?? '');
    const marks = fence(body);
    sections.push(`### ${ROLE_LABEL[block.role]}: ${block.title} (${block.ref}), ${state}\n\n${marks}diff\n${body}\n${marks}`);
  }

  const summary: string[] = [];
  if (drift.target) summary.push(`- The target, ${now.targetRef}, changed.`);
  if (drift.context.length > 0) summary.push(`- Context changed: ${[...new Set(drift.context)].join(', ')}.`);

  return [
    `<sakuban_continue run="${parentRunId}" target="${now.targetRef}" scope="${now.scope}" revision="${now.revision}">`,
    'The author has changed the specification since your last turn on this run. Nothing else is being asked of you.',
    ...(unfinished ? ['', `Your last turn did not finish: ${unfinished}. Your work so far is committed on this branch; carry on from where the worktree stands.`] : []),
    '',
    `- Bring the work in this worktree in line with the specification as it is now. The target is still ${now.targetRef}; do not widen the task.`,
    '- The copy of the specification in your worktree is the version you started from. The changes are below; they are the only new input.',
    '- Commit your work with clear messages, do not push, and finish with a short summary: what you changed, how you checked it, and any open questions.',
    '',
    '## What changed',
    '',
    ...summary,
    '',
    ...(sections.length > 0 ? sections.flatMap((s) => [s, '']) : ['(The parts differ only in how they are arranged.)', '']),
    '</sakuban_continue>',
    '',
  ].join('\n');
}

export interface ResumeInput {
  parentRunId: string;
  targetRef: string;
  scope: string;
  revision: string;
  /** How the run being resumed ended, see `unfinishedReason`. */
  unfinished: string;
}

/** The note a resumed run receives: the specification is unchanged, so there is nothing else. */
export function buildResumeNote({ parentRunId, targetRef, scope, revision, unfinished }: ResumeInput): string {
  return [
    `<sakuban_resume run="${parentRunId}" target="${targetRef}" scope="${scope}" revision="${revision}">`,
    `Your last turn on this run did not finish: ${unfinished}. Nothing else is being asked of you, and the specification has not changed.`,
    '',
    `- Carry on with the same task from where the worktree stands. Your work so far, including anything you left uncommitted, is committed on this branch. The target is still ${targetRef}; do not widen the task.`,
    '- Commit your work with clear messages, do not push, and finish with a short summary: what you changed, how you checked it, and any open questions.',
    '</sakuban_resume>',
    '',
  ].join('\n');
}
