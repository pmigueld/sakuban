/**
 * Turns an agent's raw standard output, one line at a time, into run events, usage and a closing
 * summary. Pure and synchronous: the same lines always produce the same result, so usage can be
 * re-derived from the stored raw output after a parser fix.
 */
import { emptyTokenCounts, emptyUsage, type RunEventKind, type RunUsage, type TokenCounts } from '../../src/core/types.ts';
import type { ParserKind } from '../agents.ts';

export interface ParsedEvent {
  kind: RunEventKind;
  text: string;
  tool?: string;
  detail?: string;
  isError?: boolean;
}

export interface Terminal {
  ok: boolean;
  message: string | null;
}

/**
 * A failure the agent's own output names as coming from outside the model's work. Only what the
 * agent says is used: a parser never guesses from wording it does not know.
 */
export interface RunFailure {
  kind: 'usage-limit' | 'sign-in' | 'provider-error';
  /** In the author's words, from what the agent said. */
  message: string;
  /** ISO 8601, for a usage limit whose reset the agent reported; otherwise null. */
  resetsAt: string | null;
}

export interface AgentParser {
  readonly kind: ParserKind;
  /** A successful run must end with a terminal success event (only agents that always emit one). */
  readonly expectsTerminal: boolean;
  feed(line: string): ParsedEvent[];
  /** Called once at the end; flushes anything held back. */
  finish(): ParsedEvent[];
  usage(): RunUsage;
  readonly sessionId: string | null;
  /**
   * Whether the agent has saved the session it was given, as its output shows; null when its
   * format cannot say. Sakuban allocates the id before the agent starts, but Pi and Claude Code
   * write the session only once it holds a message, so an allocated id can be nothing to resume.
   */
  readonly sessionSaved: boolean | null;
  readonly resolvedModel: string | null;
  readonly summary: string | null;
  readonly terminal: Terminal | null;
  /**
   * Set when the output shows the run was stopped by the account, the sign-in or the provider
   * rather than by the model's work. The latest such failure wins; a run that went on to succeed
   * keeps it here, and the engine ignores it then.
   */
  readonly failure: RunFailure | null;
}

const DETAIL_LIMIT = 4000;
const LINE_LIMIT = 300;

export function truncate(text: string, limit = DETAIL_LIMIT): string {
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text;
}

function firstLine(text: string, limit = LINE_LIMIT): string {
  const line = text.split('\n').find((l) => l.trim() !== '') ?? '';
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return String(value);
  }
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ───────────────────────────── Failures outside the model's work ─────────────────────────────

/** The last instant a JavaScript date can hold, in milliseconds. */
const MAX_TIME_MS = 8.64e15;

/**
 * A failure as a sentence in the author's words, followed by what the agent said when it said
 * anything. Agent text is often a whole API answer, so only its first line is kept.
 */
function said(lead: string, text: string | null): string {
  return text ? `${lead}: ${firstLine(text, 300)}` : `${lead}.`;
}

/** ISO 8601 for a Unix time in seconds, when it is one a date can hold. */
function isoFromSeconds(value: unknown): string | null {
  const seconds = num(value);
  if (seconds === null || seconds <= 0 || seconds * 1000 >= MAX_TIME_MS) return null;
  return new Date(seconds * 1000).toISOString();
}

/** The later of two reported resets: a limit reported twice keeps the time it comes back last. */
function latestReset(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** Claude Code's names for its usage windows, in the author's words. */
const WINDOWS: Record<string, string> = {
  five_hour: 'five-hour',
  seven_day: 'seven-day',
  seven_day_opus: 'seven-day Opus',
  seven_day_sonnet: 'seven-day Sonnet',
  seven_day_overage_included: 'seven-day',
  overage: 'overage',
};

/** " (five-hour window)", or nothing when the agent did not name the window. */
function windowPhrase(type: unknown): string {
  const name = typeof type === 'string' ? WINDOWS[type] : undefined;
  return name ? ` (${name} window)` : '';
}

/** Whether a rejected rate limit was still served from overage, the usage beyond the plan. */
function overageAllowed(info: Record<string, unknown>): boolean {
  return (
    info.overageStatus === 'allowed' ||
    info.overageStatus === 'allowed_warning' ||
    info.isUsingOverage === true ||
    info.overageInUse === true
  );
}

/** A rate limit report that blocked the agent, with what it said about the window. */
function blockedLimit(info: Record<string, unknown>): { type: unknown; resetsAt: string | null } | null {
  if (info.status !== 'rejected' || overageAllowed(info)) return null;
  return { type: info.rateLimitType, resetsAt: isoFromSeconds(info.resetsAt) };
}

/**
 * Claude's own wording for having used up its plan, as it appears in a result or passed through by
 * another agent. Only this phrasing is trusted: reading other words for it would turn the model's
 * prose into the account's state.
 */
const LIMIT_TEXT = /^You've hit your [^\n·]*\blimit\b/;
const LIMIT_RESET = /\bResets at (\d{4}-\d\d-\d\dT[\d:.]+Z)\.?\s*$/;

/** The reset Claude's limit wording names, when a piece of text is that wording at all. */
function limitWording(text: string): { resetsAt: string | null } | null {
  if (!LIMIT_TEXT.test(text.trim())) return null;
  const found = LIMIT_RESET.exec(text);
  const parsed = found ? Date.parse(found[1]) : NaN;
  const resetsAt = Number.isFinite(parsed) && parsed > 0 && parsed < MAX_TIME_MS ? new Date(parsed).toISOString() : null;
  return { resetsAt };
}

/** What a result event said: its `result`, or the `errors` an error subtype lists. */
function resultText(event: Record<string, unknown>): string | null {
  if (typeof event.result === 'string' && event.result.trim()) return event.result;
  const errors = Array.isArray(event.errors)
    ? (event.errors as unknown[]).filter((error): error is string => typeof error === 'string' && error.trim() !== '')
    : [];
  return errors.length > 0 ? errors.join('\n') : null;
}

/** The text of an assistant message's content blocks, when it has any. */
function messageText(message: Record<string, unknown>): string | null {
  const content = Array.isArray(message.content) ? message.content : [];
  const text = (content as Array<Record<string, unknown>>)
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string' && block.text.trim())
    .map((block) => block.text as string)
    .join('\n')
    .trim();
  return text || null;
}

function add(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

function addCounts(into: TokenCounts, from: TokenCounts): void {
  into.inputTokens = add(into.inputTokens, from.inputTokens);
  into.outputTokens = add(into.outputTokens, from.outputTokens);
  into.cacheReadTokens = add(into.cacheReadTokens, from.cacheReadTokens);
  into.cacheWriteTokens = add(into.cacheWriteTokens, from.cacheWriteTokens);
  into.reasoningTokens = add(into.reasoningTokens, from.reasoningTokens);
  into.costUsd = add(into.costUsd, from.costUsd);
}

/** A one-line description of a tool call: the command, the file, the pattern. */
export function describeToolInput(tool: string, input: unknown): string {
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>;
    for (const key of ['command', 'file_path', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
      if (typeof o[key] === 'string' && o[key]) return `${tool}: ${firstLine(o[key] as string)}`;
    }
  }
  return tool;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
          return String((part as { text?: unknown }).text ?? '');
        }
        if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'image') return '[image]';
        return stringify(part);
      })
      .join('\n');
  }
  return stringify(content);
}

function parseJson(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ───────────────────────────── Claude Code (stream-json) ─────────────────────────────

/**
 * Claude Code `-p --output-format stream-json --verbose`.
 *
 * Usage: one API message arrives as several `assistant` events (one per content block) that repeat
 * the same `message.id` and `usage`, so live counts are kept per message id and never summed per
 * event. They are provisional. The final `result` event replaces them: totals are the sum of
 * `modelUsage` (which includes subagents and background calls, unlike `result.usage`).
 */
export function createClaudeParser(): AgentParser {
  const messages = new Map<string, { model: string; counts: TokenCounts }>();
  let final: RunUsage | null = null;
  let costIsEstimate = false;
  let sessionId: string | null = null;
  // The init event names a session that may still be empty; a message is what it writes.
  let sessionSaved = false;
  let resolvedModel: string | null = null;
  let summary: string | null = null;
  let terminal: Terminal | null = null;
  let anonymous = 0;
  let failure: RunFailure | null = null;
  /** The window the last blocked limit named, kept for the failure the result finally reports. */
  let limitWindow: string | null = null;
  /** The latest reset any limit signal named. */
  let resetAt: string | null = null;

  function noteLimit(type: unknown, resetsAt: string | null): void {
    if (typeof type === 'string') limitWindow = type;
    resetAt = latestReset(resetAt, resetsAt);
  }

  /**
   * Drops a signal the output has since contradicted: a limit that let the agent through, a
   * sign-in that came back, a provider that recovered. The reset goes with it — an old limit does
   * not name why a later, unrelated failure stopped the run.
   */
  function forgetFailure(): void {
    failure = null;
    limitWindow = null;
    resetAt = null;
  }

  /** A usage limit in the author's words, with the agent's own text unless that is the wording itself. */
  function usageLimitFailure(text: string | null): RunFailure {
    const lead = `Claude's usage limit was reached${windowPhrase(limitWindow)}`;
    return { kind: 'usage-limit', message: said(lead, text && !limitWording(text) ? text : null), resetsAt: resetAt };
  }

  /**
   * What an `assistant` message's top-level `error` says, when it names something outside the
   * model's work. It is a sibling of `message`, not part of it, and such a message can still carry
   * content, which the caller reports as usual.
   */
  function onAssistantError(event: Record<string, unknown>, message: Record<string, unknown>): RunFailure | null {
    const error = typeof event.error === 'string' ? event.error : null;
    if (!error) return null;
    const text = messageText(message);
    switch (error) {
      case 'rate_limit': {
        const params = (event.api_error_params ?? {}) as Record<string, unknown>;
        const limit = blockedLimit((params.rate_limit_info ?? {}) as Record<string, unknown>);
        if (limit) noteLimit(limit.type, limit.resetsAt);
        return usageLimitFailure(text);
      }
      case 'billing_error':
        return { kind: 'usage-limit', message: said("Claude's usage limit was reached", text), resetsAt: null };
      case 'authentication_failed':
      case 'oauth_org_not_allowed':
      case 'account_on_hold':
      case 'verification_required':
      case 'cloud_credential_error':
        return { kind: 'sign-in', message: said('Claude Code is not signed in, or its sign-in was refused', text), resetsAt: null };
      case 'overloaded':
      case 'server_error':
        return { kind: 'provider-error', message: said('The Claude API failed', text), resetsAt: null };
      default:
        return null;
    }
  }

  function liveUsage(): RunUsage {
    const usage = emptyUsage();
    usage.costIsEstimate = costIsEstimate;
    for (const { model, counts } of messages.values()) {
      addCounts(usage, counts);
      const byModel = (usage.byModel[model] ??= emptyTokenCounts());
      addCounts(byModel, counts);
    }
    return usage;
  }

  function onAssistant(event: Record<string, unknown>): ParsedEvent[] {
    const message = (event.message ?? {}) as Record<string, unknown>;
    const out: ParsedEvent[] = [];
    const model = typeof message.model === 'string' ? message.model : 'unknown';
    const named = onAssistantError(event, message);
    if (named) {
      failure = named;
    } else if (model !== '<synthetic>' && event.error == null && event.parent_tool_use_id == null) {
      // The model itself answered again in the main conversation, so whatever stopped it earlier
      // has passed. Synthetic messages are Claude talking about itself, not the model working, and
      // a subagent's message says nothing about the request that was blocked in the main one.
      forgetFailure();
    }
    const usage = message.usage as Record<string, unknown> | undefined;
    if (usage) {
      const id = typeof message.id === 'string' ? message.id : `anonymous-${anonymous++}`;
      const counts: TokenCounts = {
        inputTokens: num(usage.input_tokens),
        outputTokens: num(usage.output_tokens),
        cacheReadTokens: num(usage.cache_read_input_tokens),
        cacheWriteTokens: num(usage.cache_creation_input_tokens),
        reasoningTokens: null,
        costUsd: null,
      };
      const previous = messages.get(id);
      if (previous) {
        // Same message, another content block: keep the largest figure seen, never add.
        for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
          const a = previous.counts[key];
          const b = counts[key];
          previous.counts[key] = a === null ? b : b === null ? a : Math.max(a, b);
        }
      } else {
        messages.set(id, { model, counts });
      }
    }
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content as Array<Record<string, unknown>>) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.push({ kind: 'text', text: block.text });
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        out.push({ kind: 'thinking', text: block.thinking });
      } else if (block.type === 'tool_use') {
        const tool = typeof block.name === 'string' ? block.name : 'tool';
        out.push({ kind: 'tool', tool, text: describeToolInput(tool, block.input), detail: truncate(stringify(block.input)) });
      }
    }
    return out;
  }

  function onUser(event: Record<string, unknown>): ParsedEvent[] {
    const message = (event.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content) ? message.content : [];
    const out: ParsedEvent[] = [];
    for (const block of content as Array<Record<string, unknown>>) {
      if (block.type !== 'tool_result') continue;
      const text = toolResultText(block.content);
      out.push({
        kind: 'tool-result',
        text: firstLine(text) || '(no output)',
        detail: truncate(text),
        ...(block.is_error === true ? { isError: true } : {}),
      });
    }
    return out;
  }

  function onResult(event: Record<string, unknown>): ParsedEvent[] {
    const ok = event.subtype === 'success' && event.is_error !== true;
    const text = typeof event.result === 'string' ? event.result : null;
    terminal = { ok, message: ok ? null : text || String(event.subtype ?? 'error') };
    if (ok && text) summary = text;
    if (typeof event.session_id === 'string') sessionId ??= event.session_id;

    if (!ok) {
      // The result is the only place some endings are named, and the last chance to say why.
      const words = resultText(event);
      const status = num(event.api_error_status);
      const reason = typeof event.terminal_reason === 'string' ? event.terminal_reason : null;
      const wording = words ? limitWording(words) : null;
      if (status === 429 || reason === 'blocking_limit') {
        // Its wording can carry the reset time the earlier limit events did not.
        if (wording) noteLimit(null, wording.resetsAt);
        failure = usageLimitFailure(words);
      } else if (status === 401 || status === 403) {
        failure = {
          kind: 'sign-in',
          message: said('Claude Code is not signed in, or its sign-in was refused', words),
          resetsAt: null,
        };
      } else if (status !== null && status >= 500 && status <= 599) {
        failure = { kind: 'provider-error', message: said('The Claude API failed', words), resetsAt: null };
      } else if (!failure && wording) {
        noteLimit(null, wording.resetsAt);
        failure = usageLimitFailure(words);
      }
      // Otherwise the output already said why earlier on, and that stands.
    }

    const usage = emptyUsage();
    usage.costIsEstimate = costIsEstimate;
    const modelUsage = event.modelUsage as Record<string, Record<string, unknown>> | undefined;
    if (modelUsage && typeof modelUsage === 'object' && Object.keys(modelUsage).length > 0) {
      let thinking: number | null = null;
      for (const [model, m] of Object.entries(modelUsage)) {
        const counts: TokenCounts = {
          inputTokens: num(m.inputTokens),
          outputTokens: num(m.outputTokens),
          cacheReadTokens: num(m.cacheReadInputTokens),
          cacheWriteTokens: num(m.cacheCreationInputTokens),
          // Claude counts thinking inside output; this is informational only.
          reasoningTokens: num(m.thinkingTokens),
          costUsd: num(m.costUSD),
        };
        usage.byModel[model] = counts;
        addCounts(usage, counts);
        thinking = add(thinking, counts.reasoningTokens);
      }
      usage.reasoningTokens = thinking;
    } else if (event.usage && typeof event.usage === 'object') {
      const u = event.usage as Record<string, unknown>;
      usage.inputTokens = num(u.input_tokens);
      usage.outputTokens = num(u.output_tokens);
      usage.cacheReadTokens = num(u.cache_read_input_tokens);
      usage.cacheWriteTokens = num(u.cache_creation_input_tokens);
    } else {
      Object.assign(usage, liveUsage(), { byModel: liveUsage().byModel });
    }
    const totalCost = num(event.total_cost_usd);
    if (totalCost !== null) usage.costUsd = totalCost;
    usage.turns = num(event.num_turns);
    usage.complete = true;
    final = usage;
    return ok ? [] : [{ kind: 'error', text: terminal.message ?? 'The agent reported an error', isError: true }];
  }

  return {
    kind: 'claude-stream-json',
    expectsTerminal: true,
    feed(line) {
      const event = parseJson(line);
      if (!event) return line.trim() ? [{ kind: 'text', text: line }] : [];
      switch (event.type) {
        case 'system': {
          if (event.subtype === 'init') {
            if (typeof event.session_id === 'string') sessionId = event.session_id;
            if (typeof event.model === 'string') resolvedModel = event.model;
            costIsEstimate = event.apiKeySource === 'none';
            const version = typeof event.claude_code_version === 'string' ? ` ${event.claude_code_version}` : '';
            const mode = typeof event.permissionMode === 'string' ? `, permission mode ${event.permissionMode}` : '';
            return [{ kind: 'status', text: `Claude Code${version} started with ${resolvedModel ?? 'its default model'}${mode}` }];
          }
          if (event.subtype === 'compact_boundary') return [{ kind: 'status', text: 'The conversation was compacted' }];
          if (event.subtype === 'api_retry') {
            // A retry can still succeed, so this says what is happening, not how the run ends.
            const what = typeof event.error === 'string' && event.error ? event.error : 'an error';
            const status = num(event.error_status);
            const attempt = num(event.attempt);
            const max = num(event.max_retries);
            const of = attempt !== null && max !== null ? `, attempt ${attempt} of ${max}` : '';
            return [{ kind: 'status', text: `The API answered ${what}${status !== null ? ` (${status})` : ''}; retrying${of}` }];
          }
          return [];
        }
        case 'assistant':
          sessionSaved = true;
          return onAssistant(event);
        case 'user':
          sessionSaved = true;
          return onUser(event);
        case 'result':
          return onResult(event);
        case 'rate_limit_event': {
          const info = (event.rate_limit_info ?? {}) as Record<string, unknown>;
          if (info.status === 'allowed') {
            // The limit let the agent through: it is not what the run ends on.
            forgetFailure();
            return [];
          }
          if (info.status === undefined) return [];
          if (info.status === 'rejected') {
            const limit = blockedLimit(info);
            // Served from overage: nothing was blocked, so there is nothing to say.
            if (!limit) return [];
            noteLimit(limit.type, limit.resetsAt);
            failure = usageLimitFailure(null);
            const resets = resetAt ? `, resets ${resetAt}` : '';
            return [{ kind: 'status', text: `Usage limit reached${windowPhrase(limit.type)}${resets}` }];
          }
          if (info.status === 'allowed_warning') {
            forgetFailure();
            return [{ kind: 'status', text: `Approaching the usage limit${windowPhrase(info.rateLimitType)}` }];
          }
          return [{ kind: 'status', text: `Usage limit: ${String(info.status)}` }];
        }
        default:
          return [];
      }
    },
    finish: () => [],
    usage: () => final ?? liveUsage(),
    get sessionId() {
      return sessionId;
    },
    get sessionSaved() {
      return sessionSaved;
    },
    get resolvedModel() {
      return resolvedModel;
    },
    get summary() {
      return summary;
    },
    get terminal() {
      return terminal;
    },
    get failure() {
      return failure;
    },
  };
}

// ───────────────────────────── opencode (run --format json) ─────────────────────────────

export interface OpencodeParser extends AgentParser {
  /**
   * Replaces the counts with the session's own record from `opencode session export`, which is
   * authoritative (standard output drops the final step's `step_finish`). `sinceMs` limits the
   * count to this run's messages when the session was continued; null takes the session total.
   */
  applyExport(exported: unknown, sinceMs: number | null): boolean;
}

/**
 * opencode `run --format json`: `step_start`, `text`, `reasoning`, `tool_use`, `step_finish`
 * (tokens per step, cost), `error`. Live counts sum `step_finish` events. A `step_finish` whose
 * reason is not `tool-calls` ends the turn.
 */
export function createOpencodeParser(): OpencodeParser {
  const counts = emptyTokenCounts();
  let steps = 0;
  let sawUsage = false;
  let complete = false;
  let override: RunUsage | null = null;
  let sessionId: string | null = null;
  let resolvedModel: string | null = null;
  let stepText: string[] = [];
  let lastText: string | null = null;
  let summaryOverride: string | null = null;
  let terminal: Terminal | null = null;
  let failure: RunFailure | null = null;

  function usage(): RunUsage {
    if (override) return override;
    const u = emptyUsage();
    if (sawUsage) Object.assign(u, counts, { turns: steps });
    u.complete = complete;
    // opencode prices tokens itself from a table; it is never a bill.
    u.costIsEstimate = true;
    return u;
  }

  const parser: OpencodeParser = {
    kind: 'opencode-json',
    expectsTerminal: false,
    feed(line) {
      const event = parseJson(line);
      if (!event) return line.trim() ? [{ kind: 'text', text: line }] : [];
      if (typeof event.sessionID === 'string') sessionId ??= event.sessionID;
      const part = (event.part ?? {}) as Record<string, unknown>;
      switch (event.type) {
        case 'step_start':
          stepText = [];
          return [];
        case 'text': {
          const text = typeof part.text === 'string' ? part.text : '';
          if (!text.trim()) return [];
          stepText.push(text);
          lastText = text;
          return [{ kind: 'text', text }];
        }
        case 'reasoning': {
          const text = typeof part.text === 'string' ? part.text : '';
          return text.trim() ? [{ kind: 'thinking', text }] : [];
        }
        case 'tool_use': {
          const tool = typeof part.tool === 'string' ? part.tool : 'tool';
          const state = (part.state ?? {}) as Record<string, unknown>;
          const out: ParsedEvent[] = [
            { kind: 'tool', tool, text: describeToolInput(tool, state.input), detail: truncate(stringify(state.input ?? '')) },
          ];
          if (state.status === 'completed' || state.status === 'error') {
            const result = stringify(state.status === 'error' ? (state.error ?? state.output ?? '') : (state.output ?? ''));
            out.push({
              kind: 'tool-result',
              text: firstLine(result) || '(no output)',
              detail: truncate(result),
              ...(state.status === 'error' ? { isError: true } : {}),
            });
          }
          return out;
        }
        case 'step_finish': {
          // A step that ran to its end after an error means opencode carried on past it, so the
          // error no longer names why the run stops. A run that stops at the error has no later step.
          failure = null;
          const tokens = (part.tokens ?? {}) as Record<string, unknown>;
          const cache = (tokens.cache ?? {}) as Record<string, unknown>;
          addCounts(counts, {
            inputTokens: num(tokens.input),
            outputTokens: num(tokens.output),
            cacheReadTokens: num(cache.read),
            cacheWriteTokens: num(cache.write),
            reasoningTokens: num(tokens.reasoning),
            costUsd: num(part.cost),
          });
          sawUsage = true;
          steps++;
          const reason = typeof part.reason === 'string' ? part.reason : null;
          if (reason && reason !== 'tool-calls') {
            const ok = reason === 'stop' || reason === 'end-turn' || reason === 'end_turn';
            terminal = { ok, message: ok ? null : `The model stopped: ${reason}` };
            complete = ok;
          }
          return [];
        }
        case 'error': {
          const error = (event.error ?? part.error ?? {}) as Record<string, unknown>;
          const data = (error.data ?? {}) as Record<string, unknown>;
          const message =
            (typeof data.message === 'string' && data.message) ||
            (typeof error.message === 'string' && error.message) ||
            (typeof error.name === 'string' && error.name) ||
            'opencode reported an error';
          terminal = { ok: false, message };
          // A provider that answers through opencode keeps its own name and status; only those
          // this knows are read, and everything else stays an ordinary agent error.
          const name = typeof error.name === 'string' ? error.name : null;
          const status = num(data.statusCode);
          if (name === 'APIError' && status === 429) {
            failure = { kind: 'usage-limit', message: said('The usage limit was reached', message), resetsAt: null };
          } else if (name === 'ProviderAuthError' || (name === 'APIError' && (status === 401 || status === 403))) {
            failure = { kind: 'sign-in', message: said('opencode is not signed in, or its sign-in was refused', message), resetsAt: null };
          } else if (name === 'APIError' && status !== null && status >= 500 && status <= 599) {
            failure = { kind: 'provider-error', message: said('The model provider failed', message), resetsAt: null };
          } else {
            // Claude's own limit wording, passed through by opencode.
            const wording = limitWording(message);
            if (wording) {
              failure = { kind: 'usage-limit', message: said('The usage limit was reached', message), resetsAt: wording.resetsAt };
            }
          }
          return [{ kind: 'error', text: message, isError: true }];
        }
        default:
          return [];
      }
    },
    finish: () => [],
    usage,
    applyExport(exported, sinceMs) {
      if (!exported || typeof exported !== 'object') return false;
      const root = exported as Record<string, unknown>;
      const info = (root.info ?? {}) as Record<string, unknown>;
      const messages = (Array.isArray(root.messages) ? root.messages : []) as Array<Record<string, unknown>>;
      const created = (m: Record<string, unknown>) => num((m.time as Record<string, unknown> | undefined)?.created) ?? 0;
      const mine = messages.filter((m) => sinceMs === null || created(m) >= sinceMs);
      const toCounts = (t: unknown, cost: unknown): TokenCounts => {
        const tokens = (t ?? {}) as Record<string, unknown>;
        const cache = (tokens.cache ?? {}) as Record<string, unknown>;
        return {
          inputTokens: num(tokens.input),
          outputTokens: num(tokens.output),
          cacheReadTokens: num(cache.read),
          cacheWriteTokens: num(cache.write),
          reasoningTokens: num(tokens.reasoning),
          costUsd: num(cost),
        };
      };
      const u = emptyUsage();
      u.costIsEstimate = true;
      let assistantSteps = 0;
      for (const m of mine) {
        if (m.type !== 'assistant' || !m.tokens) continue;
        assistantSteps++;
        const model = m.model as Record<string, unknown> | undefined;
        const key = model && typeof model.id === 'string' ? `${String(model.providerID ?? '')}/${model.id}`.replace(/^\//, '') : 'unknown';
        addCounts((u.byModel[key] ??= emptyTokenCounts()), toCounts(m.tokens, m.cost));
      }
      if (sinceMs === null && info.tokens) {
        // The session total also counts background calls (such as titling the session).
        Object.assign(u, toCounts(info.tokens, info.cost));
      } else {
        for (const counts of Object.values(u.byModel)) addCounts(u, counts);
      }
      if (assistantSteps === 0 && !(sinceMs === null && info.tokens)) return false;
      u.turns = assistantSteps;
      u.complete = true;
      override = u;
      complete = true;

      const model = info.model as Record<string, unknown> | undefined;
      if (model && typeof model.id === 'string') {
        resolvedModel = `${String(model.providerID ?? '')}/${model.id}`.replace(/^\//, '');
      }
      // The idle marker after this run's prompt says how the turn ended.
      const idle = [...mine].reverse().find((m) => m.type === 'idle');
      if (idle && typeof idle.outcome === 'string') {
        terminal = idle.outcome === 'succeeded' ? { ok: true, message: null } : { ok: false, message: `opencode reported ${idle.outcome}` };
      }
      if (!lastText) {
        const last = [...mine].reverse().find((m) => m.type === 'assistant' && Array.isArray(m.content));
        const text = ((last?.content as Array<Record<string, unknown>>) ?? [])
          .filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text as string)
          .join('\n')
          .trim();
        if (text) summaryOverride = text;
      }
      return true;
    },
    get sessionId() {
      return sessionId;
    },
    // opencode reports the session it made; an id in its output is a session already written.
    sessionSaved: null,
    get resolvedModel() {
      return resolvedModel;
    },
    get summary() {
      if (summaryOverride) return summaryOverride;
      const text = stepText.join('\n').trim();
      return text || lastText;
    },
    get terminal() {
      return terminal;
    },
    get failure() {
      return failure;
    },
  };
  return parser;
}

// ───────────────────────────── Pi (--mode json) ─────────────────────────────

/**
 * Pi's stop reason for a normal completion (ai/src/types.ts). Everything else it can settle on is
 * `error`, `aborted` or `length`, which are endings Pi itself reports as failures.
 */
const PI_NORMAL_STOPS = new Set(['stop', 'toolUse', 'deferred']);

/** Pi's own words for output it cut off at the model's output limit (modes/print-mode.ts). */
const PI_TRUNCATED = 'Response was truncated: the model reached its output token limit.';

/**
 * Pi's own words for the run being stopped outside the model's work. Each is a string Pi writes
 * itself, or a provider code it names; nothing else is read for these, so the model's prose can
 * never turn into the account's state.
 */
const PI_LIMIT = [
  // The codes Pi itself reads as a terminal account limit (ai/src/api/openai-codex-responses.ts).
  /usage_limit_reached|usage_not_included|rate_limit_exceeded/i,
  // Pi's friendly messages for a sign-in's shared usage limit (openai-codex-responses.ts,
  // openai-responses.ts), and the provider wordings it names in ai/src/utils/retry.ts.
  /you have hit your chatgpt usage limit/i,
  /you've reached your chatgpt workspace's usage limit/i,
  /monthly usage limit reached/i,
  /subscription_sharing_usage_limit_exceeded|subscription_sharing_workplace_individual_usage_limit_exceeded/,
  // The credit, quota and billing exhaustion Pi treats as terminal rather than transient
  // (ai/src/utils/retry.ts, NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN).
  /GoUsageLimitError|FreeUsageLimitError|insufficient_quota|out of budget|quota exceeded|available balance|billing/i,
  // Zhipu/Z.ai's plan limit, sent as HTTP 429 (retry.ts).
  /"code"\s*:\s*"?1308(?!\d)/,
  // Claude's own plan-limit wording, passed through by Pi from an Anthropic sign-in.
  /you've hit your [^\n·]*\blimit\b/i,
];

const PI_SIGN_IN = [
  // coding-agent/src/core/auth-guidance.ts and model-registry.ts.
  /no api key found for/i,
  // coding-agent/src/core/agent-session.ts: "No API key for <provider>/<model>".
  /no api key for /i,
  // agent-session.ts, for an OAuth credential that expired or could not be refreshed.
  /authentication failed for "/i,
  /run '\/login .*' to re-authenticate/i,
  // A provider refusing the credential: a status Pi's own error formatting puts first, or the
  // error type the provider names in its body.
  /^(?:401|403)\b/,
  /authentication_error|invalid_api_key|invalid x-api-key|unauthorized/i,
];

const PI_PROVIDER_ERROR = [
  // formatProviderError's "<name> API error (<status>): ..." (ai/src/utils/error-body.ts), and its
  // unprefixed "<status>: <body>" shape, which openai-completions and the Google and Bedrock
  // providers use.
  /\bAPI error \(\d{3}\):/i,
  /^(?:429|5\d\d):\s/,
  // An SDK error message passed through unchanged, such as Anthropic's "529 {...}".
  /^(?:429|5\d\d)\s*\{/,
  // Pi's own endings for a provider stream (anthropic-messages.ts, bedrock-converse-stream.ts,
  // openai-completions.ts).
  /^provider stopped with: /i,
  /^provider finish_reason: /i,
  // A provider that could not be reached, in the wordings Pi's own retry classifier knows
  // (ai/src/utils/retry.ts, RETRYABLE_PROVIDER_ERROR_PATTERN).
  /fetch failed|connection error|connection refused|connection lost|socket hang up|network error|getaddrinfo|ENOTFOUND|EAI_AGAIN|other side closed|reset before headers|upstream.?connect/i,
  /stream ended without|stream disconnected before completion|stream was interrupted|http\/?2 stream failed/i,
  /timed? out|timeout/i,
  // ChatGPT sign-in: usage or user data temporarily unavailable (ai/src/utils/retry.ts).
  /subscription_sharing_(?:usage|user)_unavailable/,
];

/** What Pi's error text says stopped the run, when it names something outside the model's work. */
function piFailure(text: string): RunFailure | null {
  if (PI_LIMIT.some((pattern) => pattern.test(text))) {
    return { kind: 'usage-limit', message: said('The usage limit was reached', text), resetsAt: null };
  }
  if (PI_SIGN_IN.some((pattern) => pattern.test(text))) {
    return { kind: 'sign-in', message: said('Pi is not signed in to its model provider, or its sign-in was refused', text), resetsAt: null };
  }
  if (PI_PROVIDER_ERROR.some((pattern) => pattern.test(text))) {
    return { kind: 'provider-error', message: said('The model provider failed', text), resetsAt: null };
  }
  return null;
}

/** What one assistant message reported as used. Pi reports no per-model figure of its own. */
function piCounts(usage: Record<string, unknown>): TokenCounts {
  const cost = (usage.cost ?? {}) as Record<string, unknown>;
  return {
    inputTokens: num(usage.input),
    outputTokens: num(usage.output),
    cacheReadTokens: num(usage.cacheRead),
    cacheWriteTokens: num(usage.cacheWrite),
    reasoningTokens: num(usage.reasoning),
    costUsd: num(cost.total),
  };
}

/**
 * Pi `--mode json`: a session header, then session events. Usage is counted once per assistant
 * `message_end`, which is the authoritative message: `message_update` repeats the same response's
 * cumulative usage as it streams, and `turn_end` repeats the message it already ended.
 *
 * `agent_settled` is the only ending Pi reports. A stream that stops before it says nothing about
 * how the run ended, and Pi can exit 0 after a provider error, so the last assistant message's
 * stop reason is what decides.
 */
export function createPiParser(): AgentParser {
  const counts = emptyTokenCounts();
  // A map, so a model id Pi reports can never land on an object's prototype.
  const byModel = new Map<string, TokenCounts>();
  let turns = 0;
  let sawUsage = false;
  let costIsEstimate = false;
  let complete = false;
  let sessionId: string | null = null;
  // Pi writes the session file only once it holds a user or assistant message
  // (core/session-manager.ts, _hasConversation), not when it prints the session header.
  let sessionSaved = false;
  let resolvedModel: string | null = null;
  let summary: string | null = null;
  let lastStop: string | null = null;
  let lastError: string | null = null;
  let terminal: Terminal | null = null;
  let failure: RunFailure | null = null;

  function usage(): RunUsage {
    const u = emptyUsage();
    if (sawUsage) Object.assign(u, counts, { turns });
    u.complete = complete;
    u.costIsEstimate = costIsEstimate;
    u.byModel = Object.fromEntries(byModel);
    return u;
  }

  function onAssistant(message: Record<string, unknown>): ParsedEvent[] {
    const content = Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : [];
    const out: ParsedEvent[] = [];
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.push({ kind: 'text', text: block.text });
      } else if (block && block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        out.push({ kind: 'thinking', text: block.thinking });
      }
    }
    // The text of the last assistant message is the model's closing words, even when it has none.
    summary = messageText(message);

    lastStop = typeof message.stopReason === 'string' ? message.stopReason : null;
    lastError =
      typeof message.errorMessage === 'string' && message.errorMessage.trim() ? message.errorMessage : null;
    if (lastStop === 'error') {
      // The latest error is what stopped the run; an earlier one that named a cause does not
      // describe a later failure with words of its own.
      if (lastError) failure = piFailure(lastError);
    } else if (lastStop !== null && lastStop !== 'aborted') {
      // The model answered again, so whatever stopped it earlier is over.
      failure = null;
    }

    const provider = typeof message.provider === 'string' ? message.provider : null;
    const requested = typeof message.model === 'string' ? message.model : null;
    // The provider can serve another snapshot of the model, and says which when it does.
    const served = typeof message.responseModel === 'string' ? message.responseModel : requested;
    const name = served ? (provider ? `${provider}/${served}` : served) : 'unknown';
    if (served) resolvedModel = name;
    turns++;

    if (message.usage && typeof message.usage === 'object') {
      const got = piCounts(message.usage as Record<string, unknown>);
      if (Object.values(got).some((value) => value !== null)) sawUsage = true;
      addCounts(counts, got);
      if (!byModel.has(name)) byModel.set(name, emptyTokenCounts());
      addCounts(byModel.get(name)!, got);
      const cost = ((message.usage as Record<string, unknown>).cost ?? {}) as Record<string, unknown>;
      // Pi says whether its total is the provider's bill or a catalog estimate.
      if (num(cost.total) !== null && cost.totalFromProvider !== true) costIsEstimate = true;
    }
    return out;
  }

  /** Settles the run the way Pi's own print mode reads its last assistant message. */
  function onSettled(event: Record<string, unknown>): ParsedEvent[] {
    complete = true;
    let ok = false;
    let message: string | null = null;
    if (event.aborted === true) {
      message = lastError ?? 'Request aborted';
    } else if (lastStop === 'error') {
      message = lastError ?? 'Request error';
    } else if (lastStop === 'aborted') {
      message = lastError ?? 'Request aborted';
    } else if (lastStop === 'length') {
      message = PI_TRUNCATED;
    } else if (lastStop !== null && PI_NORMAL_STOPS.has(lastStop)) {
      ok = true;
    }
    terminal = { ok, message };
    return ok ? [] : [{ kind: 'error', text: message ?? 'Pi finished without an assistant message', isError: true }];
  }

  return {
    kind: 'pi-json',
    expectsTerminal: true,
    feed(line) {
      const event = parseJson(line);
      if (!event) return line.trim() ? [{ kind: 'text', text: line }] : [];
      switch (event.type) {
        case 'session':
          if (typeof event.id === 'string') sessionId ??= event.id;
          return [];
        case 'message_end': {
          const message = (event.message ?? {}) as Record<string, unknown>;
          if (message.role === 'user' || message.role === 'assistant') sessionSaved = true;
          return message.role === 'assistant' ? onAssistant(message) : [];
        }
        case 'tool_execution_start': {
          const tool = typeof event.toolName === 'string' ? event.toolName : 'tool';
          return [
            {
              kind: 'tool',
              tool,
              text: describeToolInput(tool, event.args),
              detail: truncate(stringify(event.args ?? '')),
            },
          ];
        }
        case 'tool_execution_end': {
          const result = event.result;
          const text = toolResultText(
            result && typeof result === 'object' ? ((result as Record<string, unknown>).content ?? '') : (result ?? '')
          );
          return [
            {
              kind: 'tool-result',
              text: firstLine(text) || '(no output)',
              detail: truncate(text),
              ...(event.isError === true ? { isError: true } : {}),
            },
          ];
        }
        case 'agent_settled':
          return onSettled(event);
        case 'auto_retry_start': {
          // A retry can still succeed, so this says what is happening, not how the run ends.
          const what =
            typeof event.errorMessage === 'string' && event.errorMessage ? firstLine(event.errorMessage) : 'an error';
          const attempt = num(event.attempt);
          const max = num(event.maxAttempts);
          const of = attempt !== null && max !== null ? `, attempt ${attempt} of ${max}` : '';
          return [{ kind: 'status', text: `The model provider answered ${what}; retrying${of}` }];
        }
        case 'auto_retry_end': {
          // The last error Pi retried, when it gave up on it.
          const finalError = typeof event.finalError === 'string' ? event.finalError : null;
          if (event.success === false && finalError) failure = piFailure(finalError);
          return [];
        }
        case 'compaction_end': {
          if (event.result && typeof event.result === 'object') {
            return [{ kind: 'status', text: 'The conversation was compacted' }];
          }
          const error = typeof event.errorMessage === 'string' ? firstLine(event.errorMessage) : null;
          return error ? [{ kind: 'status', text: `The conversation could not be compacted: ${error}` }] : [];
        }
        default:
          // agent_start, turn_start, message_start, message_update, turn_end, agent_end and the
          // other session records say nothing a run log or its totals needs.
          return [];
      }
    },
    finish: () => [],
    usage,
    get sessionId() {
      return sessionId;
    },
    get sessionSaved() {
      return sessionSaved;
    },
    get resolvedModel() {
      return resolvedModel;
    },
    get summary() {
      return summary;
    },
    get terminal() {
      return terminal;
    },
    get failure() {
      return failure;
    },
  };
}

// ───────────────────────────── Plain text ─────────────────────────────

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** Any other command: each line of output is text; the last paragraph is the summary. */
export function createTextParser(): AgentParser {
  const tail: string[] = [];
  return {
    kind: 'text',
    expectsTerminal: false,
    feed(line) {
      const clean = line.replace(ANSI, '').replace(/\r$/, '');
      tail.push(clean);
      if (tail.length > 200) tail.shift();
      return clean.trim() ? [{ kind: 'text', text: clean }] : [];
    },
    finish: () => [],
    usage: () => emptyUsage(),
    sessionId: null,
    sessionSaved: null,
    resolvedModel: null,
    get summary() {
      const lines = [...tail];
      while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
      const lastBlank = lines.map((l) => l.trim()).lastIndexOf('');
      const text = lines.slice(lastBlank + 1).join('\n').trim();
      return text ? truncate(text) : null;
    },
    terminal: null,
    failure: null,
  };
}

export function createParser(kind: ParserKind): AgentParser {
  switch (kind) {
    case 'claude-stream-json':
      return createClaudeParser();
    case 'opencode-json':
      return createOpencodeParser();
    case 'pi-json':
      return createPiParser();
    default:
      return createTextParser();
  }
}

/** Parses a whole output at once. For tests and for re-deriving usage from a stored log. */
export function parseAll(kind: ParserKind, output: string): { parser: AgentParser; events: ParsedEvent[] } {
  const parser = createParser(kind);
  const events: ParsedEvent[] = [];
  for (const line of output.split('\n')) events.push(...parser.feed(line));
  events.push(...parser.finish());
  return { parser, events };
}
