import { setup, assign, fromPromise } from 'xstate';
import { CardNode, AgentDecompositionResult } from '../../types';
import { compileCardContextSlice } from '../../lib/contextCompiler';
import { AgentProviderAdapter, DEFAULT_PROVIDERS, getAnthropicApiKey } from './providers';

export { DEFAULT_PROVIDERS };

export interface DecomposeMachineInput {
  targetCard: CardNode;
  allCards: Record<string, CardNode>;
  preamble?: string;
  /** Override for tests or alternative providers. */
  providers?: AgentProviderAdapter[];
}

export interface DecomposeMachineContext {
  targetCard: CardNode;
  allCards: Record<string, CardNode>;
  preamble?: string;
  providers: AgentProviderAdapter[];
  selectedProviderId: string;
  customPrompt: string;
  generatedCards: AgentDecompositionResult[];
  error: string | null;
}

export type SubCardField = 'title' | 'body' | 'role' | 'acceptance';

export type DecomposeMachineEvent =
  | { type: 'SET_PROVIDER'; providerId: string }
  | { type: 'SET_PROMPT'; prompt: string }
  | { type: 'START_DECOMPOSE' }
  | { type: 'CANCEL' }
  | { type: 'UPDATE_SUBCARD'; index: number; field: SubCardField; value: string }
  | { type: 'REMOVE_SUBCARD'; index: number }
  | { type: 'ADD_MANUAL_SUBCARD' }
  | { type: 'RESET' };

function defaultProviderId(providers: AgentProviderAdapter[]): string {
  const claude = providers.find((p) => p.id === 'claude');
  if (claude && getAnthropicApiKey()) return claude.id;
  return providers.find((p) => !p.requiresApiKey)?.id ?? providers[0]?.id ?? '';
}

const editing = {
  SET_PROVIDER: { actions: 'setProvider' },
  SET_PROMPT: { actions: 'setPrompt' },
} as const;

export const decomposeMachine = setup({
  types: {
    context: {} as DecomposeMachineContext,
    events: {} as DecomposeMachineEvent,
    input: {} as DecomposeMachineInput,
  },
  actions: {
    setProvider: assign({
      selectedProviderId: ({ context, event }) =>
        event.type === 'SET_PROVIDER' ? event.providerId : context.selectedProviderId,
    }),
    setPrompt: assign({
      customPrompt: ({ context, event }) => (event.type === 'SET_PROMPT' ? event.prompt : context.customPrompt),
    }),
  },
  actors: {
    runDecomposition: fromPromise(
      async ({
        input,
        signal,
      }: {
        input: { context: DecomposeMachineContext };
        signal: AbortSignal;
      }) => {
        const { context } = input;
        const provider = context.providers.find((p) => p.id === context.selectedProviderId);
        if (!provider) throw new Error('Choose a decomposition provider.');
        const slice = compileCardContextSlice(context.targetCard.id, context.allCards, {
          preamble: context.preamble,
        });
        const cards = await provider.decomposeCard({
          targetCard: context.targetCard,
          sliceMarkdown: slice?.markdownSlice ?? '',
          guidance: context.customPrompt,
          signal,
        });
        if (cards.length === 0) throw new Error('The provider did not propose any sub-cards.');
        return cards;
      }
    ),
  },
}).createMachine({
  id: 'decompose',
  initial: 'idle',
  context: ({ input }) => {
    const providers = input.providers ?? DEFAULT_PROVIDERS;
    return {
      targetCard: input.targetCard,
      allCards: input.allCards,
      preamble: input.preamble,
      providers,
      selectedProviderId: defaultProviderId(providers),
      customPrompt: '',
      generatedCards: [],
      error: null,
    };
  },
  states: {
    idle: {
      on: { ...editing, START_DECOMPOSE: { target: 'generating' } },
    },
    generating: {
      invoke: {
        id: 'runDecompositionActor',
        src: 'runDecomposition',
        input: ({ context }) => ({ context }),
        onDone: {
          target: 'reviewing',
          actions: assign({ generatedCards: ({ event }) => event.output, error: null }),
        },
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) => (event.error instanceof Error ? event.error.message : 'Decomposition failed'),
          }),
        },
      },
      on: { CANCEL: { target: 'idle' } },
    },
    reviewing: {
      on: {
        ...editing,
        START_DECOMPOSE: { target: 'generating' },
        UPDATE_SUBCARD: {
          actions: assign({
            generatedCards: ({ context, event }) =>
              context.generatedCards.map((card, i) => (i === event.index ? { ...card, [event.field]: event.value } : card)),
          }),
        },
        REMOVE_SUBCARD: {
          actions: assign({
            generatedCards: ({ context, event }) => context.generatedCards.filter((_, i) => i !== event.index),
          }),
        },
        ADD_MANUAL_SUBCARD: {
          actions: assign({
            generatedCards: ({ context }) => [
              ...context.generatedCards,
              { title: `Sub-task ${context.generatedCards.length + 1}`, body: '', role: 'task' as const },
            ],
          }),
        },
        RESET: { target: 'idle', actions: assign({ generatedCards: [], error: null }) },
      },
    },
    error: {
      on: {
        ...editing,
        START_DECOMPOSE: { target: 'generating' },
        RESET: { target: 'idle', actions: assign({ error: null }) },
      },
    },
  },
});
