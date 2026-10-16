import { setup, assign, fromPromise } from 'xstate';
import { CardNode, CardRole, AgentProviderAdapter, AgentDecompositionResult } from '../../types';
import { compileCardContextSlice } from '../../lib/contextCompiler';

export const DEFAULT_PROVIDERS: AgentProviderAdapter[] = [
  {
    id: 'vercel-ai-claude',
    name: 'Vercel AI SDK (Claude 3.5 Sonnet)',
    description: 'Autonomous decomposition using tool calling and deterministic markdown constraints',
    decomposeCard: async (_xml: string, card: CardNode) => {
      await new Promise((r) => setTimeout(r, 700));
      return [
        {
          title: `${card.title} — Interface & Types`,
          body: `Define strict TypeScript types, schema invariants, and runtime validator for ${card.title}.\nReference: [[#${card.id}|Parent Card]].`,
          role: 'spec' as CardRole,
        },
        {
          title: `${card.title} — Implementation Engine`,
          body: `Core execution logic and edge-case handling for ${card.title}.\nEnsure zero dead clicks and WCAG AA contrast compliance.`,
          role: 'task' as CardRole,
        },
        {
          title: `${card.title} — Invariants & Constraints`,
          body: `Verification tests and memory budget bounds. Must not exceed 15% sticky viewport cap on mobile screens.`,
          role: 'constraint' as CardRole,
        },
      ];
    },
  },
  {
    id: 'google-genai-gemini',
    name: 'Google GenAI SDK (Gemini 2.5 Flash)',
    description: 'High-speed reasoning adapter with deterministic JSON output schema',
    decomposeCard: async (_xml: string, card: CardNode) => {
      await new Promise((r) => setTimeout(r, 650));
      return [
        {
          title: `Step 1: Ingest & Normalize [${card.title}]`,
          body: `Parse incoming data slice deterministically.\nRefers to [[#${card.id}]].`,
          role: 'task' as CardRole,
        },
        {
          title: `Step 2: State Transitions & Events`,
          body: `Map interaction states using XState v5 actors and guards.`,
          role: 'spec' as CardRole,
        },
      ];
    },
  },
];

export interface DecomposeMachineContext {
  targetCard: CardNode;
  allCards: Record<string, CardNode>;
  selectedProviderId: string;
  customPrompt: string;
  generatedCards: AgentDecompositionResult[];
  error: string | null;
}

export type DecomposeMachineEvent =
  | { type: 'SET_PROVIDER'; providerId: string }
  | { type: 'SET_PROMPT'; prompt: string }
  | { type: 'START_DECOMPOSE' }
  | { type: 'UPDATE_SUBCARD'; index: number; field: 'title' | 'body' | 'role'; value: string }
  | { type: 'REMOVE_SUBCARD'; index: number }
  | { type: 'ADD_MANUAL_SUBCARD' }
  | { type: 'RESET' };

export const decomposeMachine = setup({
  types: {
    context: {} as DecomposeMachineContext,
    events: {} as DecomposeMachineEvent,
    input: {} as { targetCard: CardNode; allCards: Record<string, CardNode> },
  },
  actors: {
    runDecomposition: fromPromise(
      async ({ input }: { input: { targetCard: CardNode; allCards: Record<string, CardNode>; providerId: string; prompt: string } }) => {
        const provider =
          DEFAULT_PROVIDERS.find((p) => p.id === input.providerId) || DEFAULT_PROVIDERS[0];
        const slice = compileCardContextSlice(input.targetCard.id, input.allCards);
        const xml = slice ? slice.xmlSlice : '';
        return await provider.decomposeCard(xml, input.targetCard);
      }
    ),
  },
}).createMachine({
  id: 'decompose',
  initial: 'idle',
  context: ({ input }) => ({
    targetCard: input.targetCard,
    allCards: input.allCards,
    selectedProviderId: 'vercel-ai-claude',
    customPrompt: '',
    generatedCards: [],
    error: null,
  }),
  states: {
    idle: {
      on: {
        SET_PROVIDER: {
          actions: assign({
            selectedProviderId: ({ event }) => event.providerId,
          }),
        },
        SET_PROMPT: {
          actions: assign({
            customPrompt: ({ event }) => event.prompt,
          }),
        },
        START_DECOMPOSE: {
          target: 'generating',
        },
      },
    },
    generating: {
      invoke: {
        id: 'runDecompositionActor',
        src: 'runDecomposition',
        input: ({ context }) => ({
          targetCard: context.targetCard,
          allCards: context.allCards,
          providerId: context.selectedProviderId,
          prompt: context.customPrompt,
        }),
        onDone: {
          target: 'reviewing',
          actions: assign({
            generatedCards: ({ event }) => event.output,
            error: null,
          }),
        },
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) =>
              event.error instanceof Error ? event.error.message : 'Decomposition failed',
          }),
        },
      },
    },
    reviewing: {
      on: {
        SET_PROVIDER: {
          actions: assign({
            selectedProviderId: ({ event }) => event.providerId,
          }),
        },
        SET_PROMPT: {
          actions: assign({
            customPrompt: ({ event }) => event.prompt,
          }),
        },
        START_DECOMPOSE: {
          target: 'generating',
        },
        UPDATE_SUBCARD: {
          actions: assign({
            generatedCards: ({ context, event }) => {
              const updated = [...context.generatedCards];
              if (updated[event.index]) {
                updated[event.index] = {
                  ...updated[event.index],
                  [event.field]: event.value,
                };
              }
              return updated;
            },
          }),
        },
        REMOVE_SUBCARD: {
          actions: assign({
            generatedCards: ({ context, event }) =>
              context.generatedCards.filter((_, i) => i !== event.index),
          }),
        },
        ADD_MANUAL_SUBCARD: {
          actions: assign({
            generatedCards: ({ context }) => [
              ...context.generatedCards,
              {
                title: `Sub-task ${context.generatedCards.length + 1}`,
                body: '',
                role: 'task',
              },
            ],
          }),
        },
        RESET: {
          target: 'idle',
          actions: assign({
            generatedCards: [],
            error: null,
          }),
        },
      },
    },
    error: {
      on: {
        START_DECOMPOSE: {
          target: 'generating',
        },
        RESET: {
          target: 'idle',
          actions: assign({
            error: null,
          }),
        },
      },
    },
  },
});
