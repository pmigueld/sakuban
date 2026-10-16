import { describe, it, expect } from 'vitest';
import { createActor } from 'xstate';
import { decomposeMachine } from '../../features/agentic/decomposeMachine';
import { CardNode } from '../../types';

describe('Decompose Machine', () => {
  const sampleCard: CardNode = {
    id: 'test-card',
    title: 'Authentication Subsystem',
    body: 'Must implement OAuth 2.0 PKCE flow with JWT token refresh.',
    status: 'draft',
    role: 'spec',
    parentId: null,
    order: 0,
    links: [],
  };

  const sampleCards: Record<string, CardNode> = {
    'test-card': sampleCard,
  };

  it('initializes in idle state with given input context', () => {
    const actor = createActor(decomposeMachine, {
      input: { targetCard: sampleCard, allCards: sampleCards },
    }).start();

    const snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe('idle');
    expect(snapshot.context.targetCard.id).toBe('test-card');
    expect(snapshot.context.selectedProviderId).toBe('vercel-ai-claude');
    expect(snapshot.context.generatedCards).toEqual([]);

    actor.stop();
  });

  it('allows provider and custom prompt updates in idle state', () => {
    const actor = createActor(decomposeMachine, {
      input: { targetCard: sampleCard, allCards: sampleCards },
    }).start();

    actor.send({ type: 'SET_PROVIDER', providerId: 'google-genai-gemini' });
    expect(actor.getSnapshot().context.selectedProviderId).toBe('google-genai-gemini');

    actor.send({ type: 'SET_PROMPT', prompt: 'Include rate limiting specs' });
    expect(actor.getSnapshot().context.customPrompt).toBe('Include rate limiting specs');

    actor.stop();
  });

  it('runs decomposition and transitions to reviewing state with generated subcards', async () => {
    const actor = createActor(decomposeMachine, {
      input: { targetCard: sampleCard, allCards: sampleCards },
    }).start();

    actor.send({ type: 'START_DECOMPOSE' });
    expect(actor.getSnapshot().value).toBe('generating');

    // Wait for the async decomposition actor to finish
    await new Promise<void>((resolve) => {
      actor.subscribe((snapshot) => {
        if (snapshot.value === 'reviewing') {
          resolve();
        }
      });
    });

    const snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe('reviewing');
    expect(snapshot.context.generatedCards.length).toBeGreaterThan(0);

    // Test updating a generated subcard
    actor.send({
      type: 'UPDATE_SUBCARD',
      index: 0,
      field: 'title',
      value: 'Customized Title',
    });
    expect(actor.getSnapshot().context.generatedCards[0].title).toBe('Customized Title');

    // Test adding a manual subcard
    const initialCount = actor.getSnapshot().context.generatedCards.length;
    actor.send({ type: 'ADD_MANUAL_SUBCARD' });
    expect(actor.getSnapshot().context.generatedCards.length).toBe(initialCount + 1);

    // Test removing a subcard
    actor.send({ type: 'REMOVE_SUBCARD', index: 0 });
    expect(actor.getSnapshot().context.generatedCards.length).toBe(initialCount);

    actor.stop();
  });
});
