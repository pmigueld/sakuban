import Anthropic from '@anthropic-ai/sdk';
import { AGENT_TOOLS, ToolContext, ToolInputError, runTool } from './agentTools';
import { CLAUDE_MODELS, ClaudeModelId, Effort, SessionUsage } from './types';

/**
 * The built-in agent: a streaming tool-use loop with Claude, running the worktree tools.
 * The conversation (`messages`) is append-only and stored with the session, so a later turn
 * continues with everything the agent already read and did.
 */

export const AGENT_SYSTEM_PROMPT = `You are a software engineer working on one card of a living specification managed with Sakuban.

The spec is a tree of cards. You are given a context slice for your card: the document brief, the cards above it, linked cards, dependencies, constraints, and the status of related work. Other agents may be working on sibling cards in parallel, each in their own branch.

You work in a git worktree on a branch dedicated to your card. Change code only through the file tools, staying inside the scope of your card. The user reviews your diff and decides whether to merge it.

How to work:
- Start by looking around: list and read the files relevant to your card before changing anything.
- Make focused changes that satisfy the card's acceptance criteria. Follow the existing code style.
- Verify your work with run_command (tests, type checks, build) when the project has them. The user approves each command.
- Keep the spec accurate through propose_spec_change, never by editing the spec file: record important decisions or findings with add_note, add follow-up work you discovered with add_child, and when the acceptance criteria are met, propose complete_card with an outcome that says what you delivered, where it lives and how you verified it.
- If something blocks you (missing information, a dependency that isn't done, a command you can't run), say so plainly and stop rather than guessing.

When you finish, reply with a short summary: what changed (files), how you verified it, and anything left open.`;

export interface AgentCallbacks {
  onBlockStart?: (kind: 'text' | 'thinking') => void;
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
  onToolStart?: (id: string, name: string, input: Record<string, unknown>) => void;
  onToolResult?: (id: string, result: string, isError: boolean) => void;
  onUsage?: (usage: SessionUsage) => void;
}

export interface AgentTurnRequest {
  apiKey: string;
  model: ClaudeModelId;
  effort: Effort;
  /** Conversation so far (Anthropic message params). The new user message is appended. */
  messages: Anthropic.Beta.BetaMessageParam[];
  userMessage: string;
  tools: ToolContext;
  callbacks: AgentCallbacks;
  signal?: AbortSignal;
  maxSteps?: number;
  /** For tests: supply a client. */
  client?: Anthropic;
}

export interface AgentTurnResult {
  messages: Anthropic.Beta.BetaMessageParam[];
  stopReason: string;
  /** Final text of the last assistant message. */
  summary: string;
}

export function usageCost(model: ClaudeModelId, u: Anthropic.Beta.BetaUsage): SessionUsage {
  const [inPrice, outPrice] = CLAUDE_MODELS.find((m) => m.id === model)?.price ?? [4, 20];
  const input = u.input_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const cost = (input * inPrice + cacheWrite * inPrice * 1.25 + cacheRead * inPrice * 0.1 + output * outPrice) / 1_000_000;
  return { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, costUsd: cost };
}

export function addUsage(a: SessionUsage, b: SessionUsage): SessionUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    costUsd: a.costUsd + b.costUsd,
  };
}

export function describeAgentError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check it in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to the selected model.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by the Anthropic API. Wait a moment and continue.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the Anthropic API. Check your connection.';
  if (e instanceof Anthropic.APIUserAbortError) return 'Stopped.';
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status ?? ''}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

export async function runAgentTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
  const client = req.client ?? new Anthropic({ apiKey: req.apiKey, dangerouslyAllowBrowser: true });
  const messages: Anthropic.Beta.BetaMessageParam[] = [...req.messages, { role: 'user', content: req.userMessage }];
  const maxSteps = req.maxSteps ?? 60;
  let jsonRetries = 0;
  let summary = '';
  // Haiku has no server-side refusal fallback; Opus and Sonnet retry a declined turn on a fallback model.
  const fallback = req.model === 'claude-haiku-5-5' ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };

  for (let step = 0; step < maxSteps; step++) {
    const stream = client.beta.messages.stream(
      {
        model: req.model,
        max_tokens: 64000,
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: req.effort },
        // Cache the frozen system prompt and tools plus the growing conversation prefix.
        cache_control: { type: 'ephemeral' },
        system: AGENT_SYSTEM_PROMPT,
        tools: AGENT_TOOLS,
        messages,
        ...fallback,
      },
      { signal: req.signal }
    );

    stream.on('streamEvent', (event) => {
      if (event.type === 'content_block_start') {
        const block = event.content_block;
        if (block.type === 'text') req.callbacks.onBlockStart?.('text');
        else if (block.type === 'thinking') req.callbacks.onBlockStart?.('thinking');
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') req.callbacks.onText?.(event.delta.text);
        else if (event.delta.type === 'thinking_delta') req.callbacks.onThinking?.(event.delta.thinking);
      }
    });

    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await stream.finalMessage();
      jsonRetries = 0;
    } catch (e) {
      // With eager input streaming an unparseable tool input rejects the stream; re-issue the turn.
      if (e instanceof Anthropic.APIError || req.signal?.aborted || jsonRetries++ >= 2) throw e;
      continue;
    }
    req.callbacks.onUsage?.(usageCost(req.model, message.usage));

    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (text) summary = text;

    if (message.stop_reason === 'refusal') {
      messages.push({ role: 'assistant', content: message.content });
      return { messages, stopReason: 'refusal', summary: summary || 'Claude declined to continue with this request.' };
    }
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }
    const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (toolUses.length === 0) {
      messages.push({ role: 'assistant', content: message.content });
      return { messages, stopReason: message.stop_reason ?? 'end_turn', summary };
    }
    if (message.stop_reason === 'max_tokens') {
      // A tool input cut off mid-way can still look valid; don't run it.
      messages.push({ role: 'assistant', content: message.content });
      messages.push({
        role: 'user',
        content: toolUses.map((t) => ({
          type: 'tool_result' as const,
          tool_use_id: t.id,
          is_error: true,
          content: 'Your output was cut off before this tool call finished. Make smaller changes per call.',
        })),
      });
      continue;
    }

    messages.push({ role: 'assistant', content: message.content });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const tool of toolUses) {
      const input = (tool.input ?? {}) as Record<string, unknown>;
      req.callbacks.onToolStart?.(tool.id, tool.name, input);
      try {
        const result = await runTool(tool.name, input, req.tools);
        req.callbacks.onToolResult?.(tool.id, result, false);
        results.push({ type: 'tool_result', tool_use_id: tool.id, content: result });
      } catch (e) {
        const error = e instanceof ToolInputError ? e.message : `Error: ${e instanceof Error ? e.message : String(e)}`;
        req.callbacks.onToolResult?.(tool.id, error, true);
        results.push({ type: 'tool_result', tool_use_id: tool.id, content: error, is_error: true });
      }
      if (req.signal?.aborted) break;
    }
    // Every tool_use must get a result, in one user message.
    for (const tool of toolUses.slice(results.length)) {
      results.push({ type: 'tool_result', tool_use_id: tool.id, content: 'Stopped by the user.', is_error: true });
    }
    messages.push({ role: 'user', content: results });
    if (req.signal?.aborted) return { messages, stopReason: 'aborted', summary };
  }
  return { messages, stopReason: 'max_steps', summary: summary || 'Stopped after the maximum number of steps.' };
}
