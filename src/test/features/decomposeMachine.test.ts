import { describe, it, expect, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { decomposeMachine } from '../../features/agentic/decomposeMachine';
import { AgentProviderAdapter, outlineProvider } from '../../features/agentic/providers';
import { CardNode } from '../../types';

const targetCard: CardNode = {
  id: 'test-card',
  title: 'Test Card',
  body: 'Card body for decomposition.\n\n- Build schema\n- Add API\n  with pagination',
  status: 'ready',
  role: 'spec',
  parentId: null,
  order: 0,
  links: [],
};

const stub = (fn: AgentProviderAdapter['decomposeCard']): AgentProviderAdapter => ({
  id: 'stub',
  name: 'Stub',
  description: 'test',
  requiresApiKey: false,
  decomposeCard: fn,
});

const start = (providers: AgentProviderAdapter[], preamble?: string) => {
  const actor = createActor(decomposeMachine, {
    input: { targetCard, allCards: { [targetCard.id]: targetCard }, providers, preamble },
  });
  actor.start();
  return actor;
};

describe('Decompose machine', () => {
  it('starts idle with the first provider that needs no key', () => {
    const actor = start([{ ...stub(async () => []), id: 'keyed', requiresApiKey: true }, stub(async () => [])]);
    expect(actor.getSnapshot().value).toBe('idle');
    expect(actor.getSnapshot().context.selectedProviderId).toBe('stub');
  });

  it('passes the context slice, brief and guidance to the provider', async () => {
    const decompose = vi.fn<AgentProviderAdapter['decomposeCard']>(async () => [{ title: 'A', body: '', role: 'task' }]);
    const actor = start([stub(decompose)], 'Project brief');
    actor.send({ type: 'SET_PROMPT', prompt: 'Focus on tests' });
    actor.send({ type: 'START_DECOMPOSE' });
    await waitFor(actor, (s) => s.matches('reviewing'));
    const request = decompose.mock.calls[0][0];
    expect(request.guidance).toBe('Focus on tests');
    expect(request.targetCard.id).toBe('test-card');
    expect(request.sliceMarkdown).toContain('# Document Brief\nProject brief');
    expect(request.sliceMarkdown).toContain('# Target Execution Slice');
  });

  it('lets the user edit, add and remove proposals during review', async () => {
    const actor = start([outlineProvider]);
    actor.send({ type: 'SET_PROVIDER', providerId: 'outline' });
    actor.send({ type: 'START_DECOMPOSE' });
    await waitFor(actor, (s) => s.matches('reviewing'));
    expect(actor.getSnapshot().context.generatedCards.map((c) => [c.title, c.body])).toEqual([
      ['Build schema', ''],
      ['Add API', 'with pagination'],
    ]);
    actor.send({ type: 'UPDATE_SUBCARD', index: 0, field: 'acceptance', value: '- [ ] migrations' });
    actor.send({ type: 'ADD_MANUAL_SUBCARD' });
    actor.send({ type: 'REMOVE_SUBCARD', index: 1 });
    const cards = actor.getSnapshot().context.generatedCards;
    expect(cards.map((c) => c.title)).toEqual(['Build schema', 'Sub-task 3']);
    expect(cards[0].acceptance).toBe('- [ ] migrations');
  });

  it('surfaces provider errors and can retry', async () => {
    let fail = true;
    const actor = start([
      stub(async () => {
        if (fail) throw new Error('Add an Anthropic API key to use Claude.');
        return [{ title: 'Ok', body: '', role: 'task' }];
      }),
    ]);
    actor.send({ type: 'START_DECOMPOSE' });
    await waitFor(actor, (s) => s.matches('error'));
    expect(actor.getSnapshot().context.error).toBe('Add an Anthropic API key to use Claude.');
    fail = false;
    actor.send({ type: 'START_DECOMPOSE' });
    await waitFor(actor, (s) => s.matches('reviewing'));
    expect(actor.getSnapshot().context.error).toBeNull();
  });

  it('can cancel an in-flight request', async () => {
    let aborted = false;
    const actor = start([
      stub(
        ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
          })
      ),
    ]);
    actor.send({ type: 'START_DECOMPOSE' });
    actor.send({ type: 'CANCEL' });
    expect(actor.getSnapshot().value).toBe('idle');
    expect(aborted).toBe(true);
  });
});
