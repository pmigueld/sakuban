import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Run, RunStatus, SpecWorkspace, TokenCounts, compileContext, contextDrift } from '../../core';
import { formatCost, formatExact, formatTokens } from '../../lib/format';
import { RUN_STATUS_LABEL, checkState } from '../../lib/runs';
import { IconButton } from '../../ui/Button';
import { Meter } from '../../ui/Meter';

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      size="sm"
      label={label}
      tooltip={copied ? 'Copied' : label}
      onClick={(event) => {
        event.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check size={13} className="text-ok" /> : <Copy size={13} />}
    </IconButton>
  );
}

export function LinesChanged({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      <span className={added > 0 ? 'text-ok' : 'text-ink-3'}>+{added}</span>{' '}
      <span className={removed > 0 ? 'text-bad' : 'text-ink-3'}>−{removed}</span>
    </>
  );
}

export function RunStatusBadge({ status, ending }: { status: RunStatus; ending?: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-ink-2">
      <span className="ui-dot" data-run={status} />
      {RUN_STATUS_LABEL[status]}
      {ending && <span className="text-ink-3">· {ending}</span>}
    </span>
  );
}

const CHECK_WORDS: Record<'running' | 'passed' | 'failed', { text: string; className: string }> = {
  running: { text: 'Checking…', className: 'text-ink-3' },
  passed: { text: 'Check passed', className: 'text-ok' },
  failed: { text: 'Check failed', className: 'text-bad' },
};

export function CheckWord({ run }: { run: Run }) {
  const state = checkState(run);
  if (state === 'none') return null;
  const word = CHECK_WORDS[state];
  return <span className={`text-[11.5px] ${word.className}`}>{word.text}</span>;
}

export const FIGURES: Array<{ key: keyof TokenCounts; label: string; hint: string }> = [
  { key: 'inputTokens', label: 'Input', hint: 'Uncached tokens sent to the model' },
  { key: 'outputTokens', label: 'Output', hint: 'Tokens the model produced' },
  { key: 'cacheReadTokens', label: 'Cache read', hint: 'Input tokens served from the prompt cache' },
  { key: 'cacheWriteTokens', label: 'Cache write', hint: 'Input tokens written to the prompt cache' },
];

export function TokenFigures({ usage, peak }: { usage: TokenCounts; peak?: TokenCounts }) {
  return (
    <dl className="figures">
      {FIGURES.map(({ key, label, hint }) => {
        const value = usage[key];
        const max = peak?.[key] ?? null;
        return (
          <div key={key} className="figure" title={`${hint}: ${formatExact(value)}`}>
            <dt>{label}</dt>
            <dd className={value === null ? 'is-unknown' : ''}>{formatTokens(value)}</dd>
            {peak &&
              (value !== null && max ? (
                <Meter label={`${label} against the largest among the compared runs`} value={value} max={max} className="mt-1" />
              ) : (
                <div className="meter mt-1" aria-hidden />
              ))}
          </div>
        );
      })}
    </dl>
  );
}

export function TokenLine({ usage }: { usage: TokenCounts }) {
  if (usage.inputTokens === null && usage.outputTokens === null) {
    return <span className="text-ink-3">Tokens not reported</span>;
  }
  return (
    <span className="num text-[11.5px] text-ink-2">
      <span title={`Input: ${formatExact(usage.inputTokens)}`}>in {formatTokens(usage.inputTokens)}</span>
      <span className="text-ink-3"> · </span>
      <span title={`Output: ${formatExact(usage.outputTokens)}`}>out {formatTokens(usage.outputTokens)}</span>
      <span className="text-ink-3"> · </span>
      <span title={`Cache read: ${formatExact(usage.cacheReadTokens)}. Cache write: ${formatExact(usage.cacheWriteTokens)}`}>
        cache {formatTokens(usage.cacheReadTokens)} read, {formatTokens(usage.cacheWriteTokens)} written
      </span>
    </span>
  );
}

export function costLabel(run: Run): string {
  if (run.usage.costUsd === null) return '—';
  return `${formatCost(run.usage.costUsd)}${run.usage.costIsEstimate ? ' est.' : ''}`;
}

interface Drift {
  kind: 'current' | 'stale' | 'orphaned';
  text: string;
}

const driftContexts = new WeakMap<SpecWorkspace, Map<string, Pick<NonNullable<ReturnType<typeof compileContext>>, 'revision' | 'parts'> | null>>();

export function runDrift(spec: SpecWorkspace, run: Run): Drift {
  let contexts = driftContexts.get(spec);
  if (!contexts) {
    contexts = new Map();
    driftContexts.set(spec, contexts);
  }
  const key = `${run.scope}:${run.sectionRef}`;
  if (!contexts.has(key)) {
    const compiled = compileContext(spec, run.sectionRef, run.scope);
    contexts.set(key, compiled && { revision: compiled.revision, parts: compiled.parts });
  }
  const now = contexts.get(key);
  if (!now) return { kind: 'orphaned', text: 'The section this run implemented is no longer in the specification.' };
  if (now.revision === run.revision) return { kind: 'current', text: 'The specification has not changed since this run.' };
  const drift = contextDrift(run.contextParts, now.parts);
  if (!drift) return { kind: 'stale', text: 'The specification has changed since this run.' };
  const pieces: string[] = [];
  if (drift.target) pieces.push('the section itself');
  if (drift.context.length > 0) pieces.push(`${drift.context.length} piece${drift.context.length === 1 ? '' : 's'} of its context`);
  return { kind: 'stale', text: `Changed since this run: ${pieces.join(' and ')}.` };
}
