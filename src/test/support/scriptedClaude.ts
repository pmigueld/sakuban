import type Anthropic from '@anthropic-ai/sdk';

/** Scripted stand-in for the Anthropic client: replays one assistant message per request. */
export function scriptedClient(turns: Array<Anthropic.Beta.BetaContentBlock[]>, requests: unknown[]) {
  let i = 0;
  return {
    beta: {
      messages: {
        stream(params: unknown) {
          requests.push(structuredClone(params));
          const content = turns[i++];
          const listeners: Array<(e: unknown) => void> = [];
          return {
            on(_event: string, cb: (e: unknown) => void) {
              listeners.push(cb);
              return this;
            },
            async finalMessage() {
              for (const block of content) {
                listeners.forEach((l) => l({ type: 'content_block_start', content_block: block }));
                if (block.type === 'text') {
                  listeners.forEach((l) => l({ type: 'content_block_delta', delta: { type: 'text_delta', text: block.text } }));
                }
              }
              return {
                content,
                stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
                usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
              };
            },
          };
        },
      },
    },
  } as unknown as Anthropic;
}

export const toolUse = (id: string, name: string, input: Record<string, unknown>) =>
  ({ type: 'tool_use', id, name, input }) as Anthropic.Beta.BetaToolUseBlock;
export const text = (t: string) => ({ type: 'text', text: t, citations: null }) as Anthropic.Beta.BetaTextBlock;

