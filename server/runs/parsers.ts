import { emptyTokenCounts, emptyUsage, type RunEventKind, type RunUsage, type TokenCounts } from '../../src/core/types.ts';
import type { ParserKind } from '../agents.ts';

export interface ParsedEvent {
  kind: RunEventKind;
  text: string;
  tool?: string;
  detail?: string;
  isError?: boolean;
}

interface Terminal {
  ok: boolean;
  message: string | null;
}

interface RunFailure {
  kind: 'usage-limit' | 'sign-in' | 'provider-error';
  message: string;
  resetsAt: string | null;
}

export interface AgentParser {
  readonly kind: ParserKind;
  readonly expectsTerminal: boolean;
  feed(line: string): ParsedEvent[];
  usage(): RunUsage;
  readonly sessionId: string | null;
  readonly sessionSaved: boolean | null;
  readonly resolvedModel: string | null;
  readonly summary: string | null;
  readonly terminal: Terminal | null;
  readonly failure: RunFailure | null;
}

const DETAIL_LIMIT = 4000;
const EVENT_LIMIT = 100_000;
const LINE_LIMIT = 300;

function truncate(text: string, limit = DETAIL_LIMIT): string {
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text;
}

export function firstLine(text: string, limit = LINE_LIMIT): string {
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf('\n', start);
    const line = text.slice(start, end < 0 ? text.length : end);
    if (line.trim()) return line.length > limit ? `${line.slice(0, limit)}…` : line;
    if (end < 0) break;
    start = end + 1;
  }
  return '';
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

const MAX_TIME_MS = 8.64e15;

function said(lead: string, text: string | null): string {
  return text ? `${lead}: ${firstLine(text, 300)}` : `${lead}.`;
}

function isoFromSeconds(value: unknown): string | null {
  const seconds = num(value);
  if (seconds === null || seconds <= 0 || seconds * 1000 >= MAX_TIME_MS) return null;
  return new Date(seconds * 1000).toISOString();
}

function latestReset(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

const WINDOWS: Record<string, string> = {
  five_hour: 'five-hour',
  seven_day: 'seven-day',
  seven_day_opus: 'seven-day Opus',
  seven_day_sonnet: 'seven-day Sonnet',
  seven_day_overage_included: 'seven-day',
  overage: 'overage',
};

function windowPhrase(type: unknown): string {
  const name = typeof type === 'string' ? WINDOWS[type] : undefined;
  return name ? ` (${name} window)` : '';
}

function overageAllowed(info: Record<string, unknown>): boolean {
  return (
    info.overageStatus === 'allowed' ||
    info.overageStatus === 'allowed_warning' ||
    info.isUsingOverage === true ||
    info.overageInUse === true
  );
}

function blockedLimit(info: Record<string, unknown>): { type: unknown; resetsAt: string | null } | null {
  if (info.status !== 'rejected' || overageAllowed(info)) return null;
  return { type: info.rateLimitType, resetsAt: isoFromSeconds(info.resetsAt) };
}

const LIMIT_TEXT = /^You['’]ve hit your [^\n·]*\blimit\b/;
const LIMIT_RESET = /\bResets at (\d{4}-\d\d-\d\dT[\d:.]+Z)\.?\s*$/;

function limitWording(text: string): { resetsAt: string | null } | null {
  if (!LIMIT_TEXT.test(text.trim())) return null;
  const found = LIMIT_RESET.exec(text);
  const parsed = found ? Date.parse(found[1]) : NaN;
  const resetsAt = Number.isFinite(parsed) && parsed > 0 && parsed < MAX_TIME_MS ? new Date(parsed).toISOString() : null;
  return { resetsAt };
}

function resultText(event: Record<string, unknown>): string | null {
  if (typeof event.result === 'string' && event.result.trim()) return event.result;
  const errors = Array.isArray(event.errors)
    ? (event.errors as unknown[]).filter((error): error is string => typeof error === 'string' && error.trim() !== '')
    : [];
  return errors.length > 0 ? errors.join('\n') : null;
}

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

function describeToolInput(tool: string, input: unknown): string {
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>;
    for (const key of ['command', 'file_path', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
      if (typeof o[key] === 'string' && o[key]) return `${tool}: ${firstLine(o[key] as string)}`;
    }
  }
  return tool;
}

function toolEvent(tool: string, input: unknown, detail: string = stringify(input)): ParsedEvent {
  return { kind: 'tool', tool, text: describeToolInput(tool, input), detail: truncate(detail) };
}

function toolResultEvent(text: string, isError: boolean): ParsedEvent {
  return { kind: 'tool-result', text: firstLine(text) || '(no output)', detail: truncate(text), ...(isError ? { isError: true } : {}) };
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

export function createClaudeParser(): AgentParser {
  const messages = new Map<string, { model: string; counts: TokenCounts }>();
  let final: RunUsage | null = null;
  let costIsEstimate = false;
  let sessionId: string | null = null;
  let sessionSaved = false;
  let resolvedModel: string | null = null;
  let summary: string | null = null;
  let terminal: Terminal | null = null;
  let anonymous = 0;
  let failure: RunFailure | null = null;
  let limitWindow: string | null = null;
  let resetAt: string | null = null;

  function noteLimit(type: unknown, resetsAt: string | null): void {
    if (typeof type === 'string') limitWindow = type;
    resetAt = latestReset(resetAt, resetsAt);
  }

  function forgetFailure(): void {
    failure = null;
    limitWindow = null;
    resetAt = null;
  }

  function usageLimitFailure(text: string | null): RunFailure {
    const lead = `Claude's usage limit was reached${windowPhrase(limitWindow)}`;
    return { kind: 'usage-limit', message: said(lead, text && !limitWording(text) ? text : null), resetsAt: resetAt };
  }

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

  const totals = emptyUsage();
  const perModel = new Map<string, TokenCounts>();

  function liveUsage(): RunUsage {
    const usage = { ...totals, costIsEstimate };
    usage.byModel = Object.fromEntries(Array.from(perModel, ([model, counts]) => [model, { ...counts }]));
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
      if (!previous) {
        messages.set(id, { model, counts });
        addCounts(totals, counts);
        const subtotal = perModel.get(model);
        if (subtotal) addCounts(subtotal, counts);
        else perModel.set(model, { ...counts });
      } else {
        const subtotal = perModel.get(previous.model)!;
        for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
          const old = previous.counts[key];
          const next = counts[key];
          if (next === null || (old !== null && next <= old)) continue;
          const delta = next - (old ?? 0);
          previous.counts[key] = next;
          totals[key] = add(totals[key], delta);
          subtotal[key] = add(subtotal[key], delta);
        }
      }
    }
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content as Array<Record<string, unknown>>) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.push({ kind: 'text', text: truncate(block.text, EVENT_LIMIT) });
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        out.push({ kind: 'thinking', text: truncate(block.thinking, EVENT_LIMIT) });
      } else if (block.type === 'tool_use') {
        const tool = typeof block.name === 'string' ? block.name : 'tool';
        out.push(toolEvent(tool, block.input));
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
      out.push(toolResultEvent(toolResultText(block.content), block.is_error === true));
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
      const words = resultText(event);
      const status = num(event.api_error_status);
      const reason = typeof event.terminal_reason === 'string' ? event.terminal_reason : null;
      const wording = words ? limitWording(words) : null;
      if (status === 429 || reason === 'blocking_limit') {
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
      Object.assign(usage, liveUsage());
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
      if (!event) return line.trim() ? [{ kind: 'text', text: truncate(line, EVENT_LIMIT) }] : [];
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
            forgetFailure();
            return [];
          }
          if (info.status === undefined) return [];
          if (info.status === 'rejected') {
            const limit = blockedLimit(info);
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

export interface OpencodeParser extends AgentParser {
  applyExport(exported: unknown, sinceMs: number | null): boolean;
}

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
    u.costIsEstimate = true;
    return u;
  }

  const parser: OpencodeParser = {
    kind: 'opencode-json',
    expectsTerminal: false,
    feed(line) {
      const event = parseJson(line);
      if (!event) return line.trim() ? [{ kind: 'text', text: truncate(line, EVENT_LIMIT) }] : [];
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
          return [{ kind: 'text', text: truncate(text, EVENT_LIMIT) }];
        }
        case 'reasoning': {
          const text = typeof part.text === 'string' ? part.text : '';
          return text.trim() ? [{ kind: 'thinking', text: truncate(text, EVENT_LIMIT) }] : [];
        }
        case 'tool_use': {
          const tool = typeof part.tool === 'string' ? part.tool : 'tool';
          const state = (part.state ?? {}) as Record<string, unknown>;
          const out: ParsedEvent[] = [toolEvent(tool, state.input, stringify(state.input ?? ''))];
          if (state.status === 'completed' || state.status === 'error') {
            const result = stringify(state.status === 'error' ? (state.error ?? state.output ?? '') : (state.output ?? ''));
            out.push(toolResultEvent(result, state.status === 'error'));
          }
          return out;
        }
        case 'step_finish': {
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
          const name = typeof error.name === 'string' ? error.name : null;
          const status = num(data.statusCode);
          if (name === 'APIError' && status === 429) {
            failure = { kind: 'usage-limit', message: said('The usage limit was reached', message), resetsAt: null };
          } else if (name === 'ProviderAuthError' || (name === 'APIError' && (status === 401 || status === 403))) {
            failure = { kind: 'sign-in', message: said('opencode is not signed in, or its sign-in was refused', message), resetsAt: null };
          } else if (name === 'APIError' && status !== null && status >= 500 && status <= 599) {
            failure = { kind: 'provider-error', message: said('The model provider failed', message), resetsAt: null };
          } else {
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

const PI_NORMAL_STOPS = new Set(['stop', 'toolUse', 'deferred']);

const PI_TRUNCATED = 'Response was truncated: the model reached its output token limit.';

const PI_LIMIT = [
  /usage_limit_reached|usage_not_included|rate_limit_exceeded/i,
  /you have hit your chatgpt usage limit/i,
  /you've reached your chatgpt workspace's usage limit/i,
  /monthly usage limit reached/i,
  /subscription_sharing_usage_limit_exceeded|subscription_sharing_workplace_individual_usage_limit_exceeded/,
  /GoUsageLimitError|FreeUsageLimitError|insufficient_quota|out of budget|quota exceeded|available balance|billing/i,
  /"code"\s*:\s*"?1308(?!\d)/,
  /you've hit your [^\n·]*\blimit\b/i,
];

const PI_SIGN_IN = [
  /no api key found for/i,
  /no api key for /i,
  /authentication failed for "/i,
  /run '\/login .*' to re-authenticate/i,
  /^(?:401|403)\b/,
  /authentication_error|invalid_api_key|invalid x-api-key|unauthorized/i,
];

const PI_PROVIDER_ERROR = [
  /\bAPI error \(\d{3}\):/i,
  /^(?:429|5\d\d):\s/,
  /^(?:429|5\d\d)\s*\{/,
  /^provider stopped with: /i,
  /^provider finish_reason: /i,
  /fetch failed|connection error|connection refused|connection lost|socket hang up|network error|getaddrinfo|ENOTFOUND|EAI_AGAIN|other side closed|reset before headers|upstream.?connect/i,
  /stream ended without|stream disconnected before completion|stream was interrupted|http\/?2 stream failed/i,
  /timed? out|timeout/i,
  /subscription_sharing_(?:usage|user)_unavailable/,
];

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

export function createPiParser(): AgentParser {
  const counts = emptyTokenCounts();
  const byModel = new Map<string, TokenCounts>();
  let turns = 0;
  let sawUsage = false;
  let costIsEstimate = false;
  let complete = false;
  let sessionId: string | null = null;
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
        out.push({ kind: 'text', text: truncate(block.text, EVENT_LIMIT) });
      } else if (block && block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        out.push({ kind: 'thinking', text: truncate(block.thinking, EVENT_LIMIT) });
      }
    }
    summary = messageText(message);

    lastStop = typeof message.stopReason === 'string' ? message.stopReason : null;
    lastError =
      typeof message.errorMessage === 'string' && message.errorMessage.trim() ? message.errorMessage : null;
    if (lastStop === 'error') {
      if (lastError) failure = piFailure(lastError);
    } else if (lastStop !== null && lastStop !== 'aborted') {
      failure = null;
    }

    const provider = typeof message.provider === 'string' ? message.provider : null;
    const requested = typeof message.model === 'string' ? message.model : null;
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
      if (num(cost.total) !== null && cost.totalFromProvider !== true) costIsEstimate = true;
    }
    return out;
  }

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
      if (!event) return line.trim() ? [{ kind: 'text', text: truncate(line, EVENT_LIMIT) }] : [];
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
          return [toolEvent(tool, event.args, stringify(event.args ?? ''))];
        }
        case 'tool_execution_end': {
          const result = event.result;
          const text = toolResultText(
            result && typeof result === 'object' ? ((result as Record<string, unknown>).content ?? '') : (result ?? '')
          );
          return [toolResultEvent(text, event.isError === true)];
        }
        case 'agent_settled':
          return onSettled(event);
        case 'auto_retry_start': {
          const what =
            typeof event.errorMessage === 'string' && event.errorMessage ? firstLine(event.errorMessage) : 'an error';
          const attempt = num(event.attempt);
          const max = num(event.maxAttempts);
          const of = attempt !== null && max !== null ? `, attempt ${attempt} of ${max}` : '';
          return [{ kind: 'status', text: `The model provider answered ${what}; retrying${of}` }];
        }
        case 'auto_retry_end': {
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
          return [];
      }
    },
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

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function createTextParser(): AgentParser {
  const tail: string[] = [];
  return {
    kind: 'text',
    expectsTerminal: false,
    feed(line) {
      const clean = line.replace(ANSI, '').replace(/\r$/, '');
      tail.push(clean);
      if (tail.length > 200) tail.shift();
      return clean.trim() ? [{ kind: 'text', text: truncate(clean, EVENT_LIMIT) }] : [];
    },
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
    case 'codex-json':
      return createCodexParser();
    case 'pi-json':
      return createPiParser();
    default:
      return createTextParser();
  }
}

export function parseAll(kind: ParserKind, output: string): { parser: AgentParser; events: ParsedEvent[] } {
  const parser = createParser(kind);
  const events: ParsedEvent[] = [];
  for (const line of output.split('\n')) events.push(...parser.feed(line));
  return { parser, events };
}

type CodexUsage = Record<string, unknown>;

export function codexCounts(last: CodexUsage, baseline?: CodexUsage): TokenCounts {
  function delta(key: string) {
    const value = num(last[key]);
    return value === null ? null : Math.max(0, value - (num(baseline?.[key]) ?? 0));
  }
  const input = delta('input_tokens');
  const cached = delta('cached_input_tokens');
  return {
    inputTokens: input === null ? null : Math.max(0, input - (cached ?? 0)),
    cacheReadTokens: cached,
    cacheWriteTokens: delta('cache_write_input_tokens'),
    outputTokens: delta('output_tokens'),
    reasoningTokens: delta('reasoning_output_tokens'),
    costUsd: null,
  };
}

export interface CodexParser extends AgentParser {
  applySessionRecord(record: { counts: TokenCounts | null; turns: number; model: string | null }): void;
  forgetUsage(): void;
}

export function createCodexParser(): CodexParser {
  let sessionId: string | null = null;
  let saved = false;
  let model: string | null = null;
  let answer: string | null = null;
  let latest: string | null = null;
  let terminal: Terminal | null = null;
  let failure: RunFailure | null = null;
  let usage = emptyUsage();

  function itemEvents(item: Record<string, unknown>, started: boolean): ParsedEvent[] {
    if (item.type === 'command_execution') {
      return [started ? toolEvent('shell', { command: item.command }) : toolResultEvent(String(item.aggregated_output ?? ''), item.exit_code !== 0)];
    }
    if (item.type === 'mcp_tool_call') {
      if (started) return [toolEvent(`${item.server}.${item.tool}`, item.arguments)];
      return [toolResultEvent(stringify(item.error ?? item.result), !!item.error || item.status === 'failed')];
    }
    if (started) return [];
    const text = typeof item.text === 'string' ? item.text : '';
    switch (item.type) {
      case 'agent_message':
        if (!text.trim()) return [];
        failure = null;
        latest = text;
        if (item.phase === 'final_answer') answer = text;
        return [{ kind: 'text', text }];
      case 'reasoning':
        return text.trim() ? [{ kind: 'thinking', text }] : [];
      case 'file_change': {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const paths = changes.map((change) => `${change?.kind} ${change?.path}`).join('\n');
        return [toolEvent('edit', { path: paths }, paths)];
      }
      case 'web_search':
        return [toolEvent('web_search', { query: item.query })];
      case 'todo_list': {
        const tasks = Array.isArray(item.items) ? item.items : [];
        return [{ kind: 'text', text: tasks.map((task) => `[${task?.completed ? 'x' : ' '}] ${task?.text}`).join('\n') }];
      }
      case 'error':
        return [{ kind: 'text', text: String(item.message ?? ''), isError: true }];
      default:
        return [];
    }
  }

  return {
    kind: 'codex-json',
    expectsTerminal: true,
    feed(line) {
      const event = parseJson(line);
      if (!event) return line.trim() ? [{ kind: 'text', text: line }] : [];
      switch (event.type) {
        case 'thread.started':
          if (typeof event.thread_id === 'string') sessionId = event.thread_id;
          break;
        case 'turn.started':
          saved = true;
          terminal = null;
          break;
        case 'item.started':
        case 'item.completed': {
          const item = event.item as Record<string, unknown>;
          if (!item?.type) return [];
          return itemEvents(item, event.type === 'item.started');
        }
        case 'turn.completed':
          failure = null;
          usage = { ...emptyUsage(), ...codexCounts((event.usage ?? {}) as CodexUsage), complete: true };
          terminal = { ok: true, message: null };
          break;
        case 'turn.failed': {
          const error = event.error as Record<string, unknown>;
          const message = String(error?.message ?? 'Codex failed');
          terminal = { ok: false, message };
          const limit = limitWording(message);
          failure = limit ? { kind: 'usage-limit', message, resetsAt: limit.resetsAt } : null;
          return [{ kind: 'error', text: message, isError: true }];
        }
        case 'error':
          return [{ kind: 'text', text: String(event.message ?? ''), isError: true }];
      }
      return [];
    },
    applySessionRecord(record) {
      model = record.model;
      if (!record.counts) {
        usage = emptyUsage();
        return;
      }
      usage = { ...emptyUsage(), ...record.counts, turns: record.turns, complete: true };
      if (model) usage.byModel[model] = record.counts;
    },
    forgetUsage() {
      usage = emptyUsage();
    },
    usage: () => usage,
    get sessionId() { return sessionId; },
    get sessionSaved() { return saved; },
    get resolvedModel() { return model; },
    get summary() { return answer ?? latest; },
    get terminal() { return terminal; },
    get failure() { return failure; },
  };
}
