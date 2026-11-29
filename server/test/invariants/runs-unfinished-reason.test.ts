// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RunEndReason, RunStatus } from '../../../src/core/types.ts';
import { unfinishedReason } from '../../runs/continuation.ts';

const STATUSES: RunStatus[] = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];
const REASONS: Array<RunEndReason | null> = [
  'completed',
  'agent-error',
  'usage-limit',
  'sign-in',
  'provider-error',
  'setup-failed',
  'cancelled',
  'timeout',
  'interrupted',
  'spawn-failed',
  'bring-out-failed',
  null,
];

interface Ending {
  status: RunStatus;
  endReason: RunEndReason | null;
  error: string | null;
}

function beforeTheMap(run: Ending): string | null {
  if (run.status !== 'failed' && run.status !== 'cancelled') return null;
  switch (run.endReason) {
    case 'usage-limit':
      return 'the account behind you reached its usage limit';
    case 'sign-in':
      return 'your sign-in failed';
    case 'provider-error':
      return 'the model provider failed';
    case 'timeout':
      return 'it ran past its time limit';
    case 'cancelled':
      return 'the author stopped it';
    case 'interrupted':
      return 'the machine or Sakuban stopped while you were working';
    case 'bring-out-failed':
      return 'Sakuban could not bring your work out of your container or sandbox, where it still is, as you left it';
    case 'agent-error': {
      const error = (run.error ?? '').replace(/\s+/g, ' ').trim();
      return error ? `it ended with an error: "${error.length > 300 ? `${error.slice(0, 300)}…` : error}"` : 'it ended with an error';
    }
    default:
      return 'it did not finish';
  }
}

const errorText = fc.oneof(
  fc.constant(null),
  fc.string({ maxLength: 400 }),
  fc.string({ unit: fc.constantFrom(' ', '\n', '\t', 'a', 'b', '…'), maxLength: 400 })
);

describe('the reason a run did not finish', () => {
  it('says exactly what the switch it replaced said, whatever ending it is given', () => {
    fc.assert(
      fc.property(fc.constantFrom(...STATUSES), fc.constantFrom(...REASONS), errorText, (status, endReason, error) => {
        const run = { status, endReason, error };
        expect(unfinishedReason(run)).toBe(beforeTheMap(run));
      }),
      { numRuns: 300 }
    );
  });

  it('quotes an agent error of any length at most 300 characters long, followed by an ellipsis', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{301,600}$/), (error) => {
        expect(unfinishedReason({ status: 'failed', endReason: 'agent-error', error })).toBe(
          `it ended with an error: "${error.slice(0, 300)}…"`
        );
      }),
      { numRuns: 50 }
    );
  });
});
