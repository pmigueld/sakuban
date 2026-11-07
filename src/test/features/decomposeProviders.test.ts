import { describe, it, expect, beforeEach, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { createActor } from 'xstate';
import {
  CLAUDE_MODEL,
  createClaudeProvider,
  outlineProvider,
  setAnthropicApiKey,
} from '../../features/agentic/providers';
import { workspaceMachine } from '../../machines/workspaceMachine';
import { CardNode, DocumentState } from '../../types';

const card: CardNode = { id: 'auth', title: 'Auth', body: 'Login flow', status: 'ready', parentId: null, order: 0, links: [] };
const request = { targetCard: card, sliceMarkdown: '# Target Execution Slice\n## Auth', guidance: 'Keep it small' };

function fakeClient(response: unknown) {
  const parse = vi.fn(async () => response);
  const client = { beta: { messages: { parse } } } as unknown as Anthropic;
  return { client, parse };
}

describe('Claude decomposition provider', () => {
  beforeEach(() => localStorage.clear());

  it('requires an API key', async () => {
    const { client } = fakeClient({});
    await expect(createClaudeProvider(() => client).decomposeCard(request)).rejects.toThrow(/API key/);
  });

  it('sends the slice with structured output and refusal fallback, and maps the result', async () => {
    setAnthropicApiKey('sk-ant-test');
    const { client, parse } = fakeClient({
      stop_reason: 'end_turn',
      parsed_output: {
        cards: [
          { title: 'Schema', body: 'Users table', role: 'task', acceptance: '- [ ] migration', depends_on: [] },
          { title: 'Login API', body: 'POST /login', role: 'task', acceptance: '- [ ] 200 on success', depends_on: ['Schema'] },
        ],
      },
    });
    const makeClient = vi.fn(() => client);
    const result = await createClaudeProvider(makeClient).decomposeCard(request);

    expect(makeClient).toHaveBeenCalledWith('sk-ant-test');
    const [params] = parse.mock.calls[0] as unknown as [Record<string, any>];
    expect(params.model).toBe(CLAUDE_MODEL);
    expect(params.fallbacks).toBe('default');
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(params.output_config.format).toBeDefined();
    expect(params.tool_choice).toBeUndefined();
    expect(params.messages[0].content).toContain('<context_slice>\n# Target Execution Slice');
    expect(params.messages[0].content).toContain('Guidance from the spec author: Keep it small');
    expect(result[1]).toEqual({
      title: 'Login API',
      body: 'POST /login',
      role: 'task',
      acceptance: '- [ ] 200 on success',
      dependsOnTitles: ['Schema'],
    });
  });

  it('reports refusals and unparseable output clearly', async () => {
    setAnthropicApiKey('sk-ant-test');
    const refused = fakeClient({ stop_reason: 'refusal', parsed_output: null });
    await expect(createClaudeProvider(() => refused.client).decomposeCard(request)).rejects.toThrow(/declined/);
    const garbled = fakeClient({ stop_reason: 'end_turn', parsed_output: null });
    await expect(createClaudeProvider(() => garbled.client).decomposeCard(request)).rejects.toThrow(/expected format/);
  });

  it('translates authentication errors', async () => {
    setAnthropicApiKey('sk-ant-bad');
    const client = {
      beta: {
        messages: {
          parse: async () => {
            throw new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', new Headers());
          },
        },
      },
    } as unknown as Anthropic;
    await expect(createClaudeProvider(() => client).decomposeCard(request)).rejects.toThrow(/key was rejected/);
  });
});

describe('Outline splitter', () => {
  it('splits by sub-headings when present', async () => {
    const result = await outlineProvider.decomposeCard({
      ...request,
      targetCard: { ...card, body: 'Intro\n## Schema\nTables\n## API\nEndpoints' },
    });
    expect(result.map((r) => [r.title, r.body])).toEqual([
      ['Schema', 'Tables'],
      ['API', 'Endpoints'],
    ]);
  });

  it('explains when there is nothing to split', async () => {
    await expect(outlineProvider.decomposeCard(request)).rejects.toThrow(/no sub-headings or list items/);
  });
});

describe('Applying proposals', () => {
  it('creates sub-cards with acceptance and resolves dependencies by title', () => {
    const doc: DocumentState = { title: 'T', mode: 'agentic', cards: { auth: card } };
    const actor = createActor(workspaceMachine, { input: { doc } });
    actor.start();
    actor.send({
      type: 'DECOMPOSE_APPLY',
      parentId: 'auth',
      source: 'Claude (Opus 5.5)',
      subCards: [
        { title: 'Schema', body: '', role: 'task', acceptance: '- [ ] migration' },
        { title: 'Login API', body: '', role: 'task', dependsOnTitles: ['schema', 'Unknown'] },
      ],
    });
    const cards = actor.getSnapshot().context.doc.cards;
    expect(cards.schema).toMatchObject({ parentId: 'auth', acceptance: '- [ ] migration', status: 'draft' });
    expect(cards['login-api'].dependsOn).toEqual(['schema']);
    expect(cards['login-api'].log?.[0].note).toBe('Accepted Claude (Opus 5.5) proposal for "Auth"');
  });
});
