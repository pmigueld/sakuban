import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { AgentDecompositionResult, CARD_ROLES, CardNode, CardRole } from '../../types';

/**
 * Decomposition providers. Each turns one card (plus its compiled context slice) into
 * proposed sub-cards. Proposals are always reviewed in the UI before they become cards.
 */

export interface DecomposeRequest {
  targetCard: CardNode;
  /** Markdown context slice for the target card (brief, lineage, references, constraints). */
  sliceMarkdown: string;
  /** Optional steering guidance typed by the user. */
  guidance: string;
  signal?: AbortSignal;
}

export interface AgentProviderAdapter {
  id: string;
  name: string;
  description: string;
  requiresApiKey: boolean;
  decomposeCard: (request: DecomposeRequest) => Promise<AgentDecompositionResult[]>;
}

// ---------------------------------------------------------------------------
// API key storage (local to this machine; never written into the spec file)
// ---------------------------------------------------------------------------

const ANTHROPIC_KEY_STORAGE = 'sakuban_anthropic_api_key';

export function getAnthropicApiKey(): string | null {
  try {
    return localStorage.getItem(ANTHROPIC_KEY_STORAGE) || null;
  } catch {
    return null;
  }
}

export function setAnthropicApiKey(key: string | null) {
  if (key?.trim()) localStorage.setItem(ANTHROPIC_KEY_STORAGE, key.trim());
  else localStorage.removeItem(ANTHROPIC_KEY_STORAGE);
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

export const CLAUDE_MODEL = 'claude-opus-5-5';

const SubCardsSchema = z.object({
  cards: z.array(
    z.object({
      title: z.string().describe('Short imperative title for the sub-slice.'),
      body: z.string().describe('Markdown specification of the sub-slice: scope, approach, interfaces.'),
      role: z.enum(CARD_ROLES as unknown as [CardRole, ...CardRole[]]),
      acceptance: z.string().describe('Markdown checklist ("- [ ] ...") that makes the sub-slice verifiably done.'),
      depends_on: z
        .array(z.string())
        .describe('Exact titles of other sub-cards in this list that must be finished first. Empty if independent.'),
    })
  ),
});

export const DECOMPOSE_SYSTEM_PROMPT = `You break one card of a living specification into sub-cards ("slices") that separate agents can work on in parallel.

Each sub-card must be independently executable from its own context slice: state its scope, the interfaces it touches, and how it fits the parent. Prefer 2–6 sub-cards; fewer is better when the card is already small. Use role "task" for implementation work, "spec" for design decisions to settle, "constraint" for rules every sibling must respect, and "context" for background. Give every task an acceptance checklist. Only add depends_on where one sub-card truly needs another's result, so as much work as possible can proceed in parallel. Do not repeat the parent's text; refine it.`;

export function buildDecomposeUserMessage(request: DecomposeRequest): string {
  const parts = [
    `Here is the context slice for the card to decompose (id \`${request.targetCard.id}\`):`,
    '<context_slice>',
    request.sliceMarkdown,
    '</context_slice>',
  ];
  if (request.guidance.trim()) parts.push('', `Guidance from the spec author: ${request.guidance.trim()}`);
  parts.push('', `Propose the sub-cards for "${request.targetCard.title}".`);
  return parts.join('\n');
}

export function createClaudeProvider(
  makeClient: (apiKey: string) => Anthropic = (apiKey) => new Anthropic({ apiKey, dangerouslyAllowBrowser: true })
): AgentProviderAdapter {
  return {
    id: 'claude',
    name: 'Claude (Opus 5.5)',
    description: 'Decomposes the card using its full context slice. Uses your Anthropic API key, stored only on this device.',
    requiresApiKey: true,
    async decomposeCard(request) {
      const apiKey = getAnthropicApiKey();
      if (!apiKey) throw new Error('Add an Anthropic API key to use Claude.');
      const client = makeClient(apiKey);

      let response;
      try {
        response = await client.beta.messages.parse(
          {
            model: CLAUDE_MODEL,
            max_tokens: 16000,
            // If a safety classifier declines, the API retries on a suitable fallback model.
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            output_config: { effort: 'medium', format: betaZodOutputFormat(SubCardsSchema) },
            system: DECOMPOSE_SYSTEM_PROMPT,
            messages: [{ role: 'user', content: buildDecomposeUserMessage(request) }],
          },
          { signal: request.signal }
        );
      } catch (e) {
        throw new Error(describeApiError(e));
      }

      if (response.stop_reason === 'refusal') {
        throw new Error('Claude declined to decompose this card. Try rephrasing the card or the guidance.');
      }
      if (response.stop_reason === 'max_tokens') {
        throw new Error('The proposal was cut off. Try decomposing a smaller card.');
      }
      const parsed = response.parsed_output;
      if (!parsed) throw new Error('Claude returned a response that did not match the expected format.');

      return parsed.cards.map((card) => ({
        title: card.title,
        body: card.body,
        role: card.role,
        acceptance: card.acceptance,
        dependsOnTitles: card.depends_on,
      }));
    },
  };
}

function describeApiError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check it and try again.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to the model.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by the Anthropic API. Wait a moment and retry.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the Anthropic API. Check your connection.';
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status ?? ''}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// Offline outline splitter (no AI)
// ---------------------------------------------------------------------------

/**
 * Splits a card by the structure already written in its body: "##" sub-headings become
 * sub-cards with the text beneath them, otherwise each top-level list item does.
 */
export const outlineProvider: AgentProviderAdapter = {
  id: 'outline',
  name: 'Outline splitter (offline)',
  description: 'No AI. Turns the sub-headings or top-level list items already in the card body into sub-cards.',
  requiresApiKey: false,
  async decomposeCard({ targetCard }) {
    const lines = targetCard.body.split('\n');
    const results: AgentDecompositionResult[] = [];

    const headingIdx = lines.map((l, i) => (/^\s{0,3}#{1,6}\s+\S/.test(l) ? i : -1)).filter((i) => i >= 0);
    if (headingIdx.length > 0) {
      headingIdx.forEach((start, n) => {
        const end = headingIdx[n + 1] ?? lines.length;
        results.push({
          title: lines[start].replace(/^\s*#+\s+/, '').trim(),
          body: lines.slice(start + 1, end).join('\n').trim(),
          role: 'task',
        });
      });
      return results;
    }

    let current: AgentDecompositionResult | null = null;
    for (const line of lines) {
      const item = line.match(/^[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/) ?? line.match(/^\d+\.\s+(.+)$/);
      if (item) {
        current = { title: item[1].trim(), body: '', role: 'task' };
        results.push(current);
      } else if (current && line.trim()) {
        current.body = `${current.body}\n${line.replace(/^\s{2,4}/, '')}`.trim();
      }
    }
    if (results.length === 0) {
      throw new Error('This card has no sub-headings or list items to split. Add some, or use Claude.');
    }
    return results;
  },
};

export const DEFAULT_PROVIDERS: AgentProviderAdapter[] = [createClaudeProvider(), outlineProvider];
