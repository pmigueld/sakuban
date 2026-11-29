// @vitest-environment node
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 400 };

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function agentProgram(dir: string, sessionId: string, log: string): string {
  const file = join(dir, 'opencode-lookalike');
  writeFileSync(
    file,
    [
      `#!${process.execPath}`,
      `require('fs').appendFileSync(${JSON.stringify(log)}, 'call ' + process.argv.slice(2).join(' ') + '\\n');`,
      `if (process.argv[2] === 'session') process.exit(0);`,
      `const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');`,
      `emit({ type: 'step_start', sessionID: ${JSON.stringify(sessionId)}, part: {} });`,
      `emit({ type: 'text', sessionID: ${JSON.stringify(sessionId)}, part: { text: 'Done.' } });`,
      `emit({ type: 'step_finish', sessionID: ${JSON.stringify(sessionId)}, part: { reason: 'stop', tokens: { input: 1, output: 2 }, cost: 0 } });`,
      '',
    ].join('\n')
  );
  chmodSync(file, 0o755);
  return file;
}

describe('harden the run engine after review (834f4f6)', () => {
  it('runs a custom agent that prints opencode’s format once, never a second time with opencode’s arguments', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,30}$/), async (sessionId) => {
        const dir = mkdtempSync(join(tmpdir(), 'sakuban-opencode-'));
        cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
        const log = join(dir, 'calls.log');
        const program = agentProgram(dir, sessionId, log);
        const ws: TestWorkspace = makeWorkspace({
          agents: {
            lookalike: { label: 'Lookalike', command: [program], prompt: 'stdin', parser: 'opencode-json', models: ['only'] },
          },
        });
        cleanups.push(ws.cleanup);
        const engine: RunEngine = await createRunEngine(ws.ctx, OPTIONS);
        cleanups.push(() => engine.close());
        const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'lookalike', model: 'only' }] });
        const end = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
        expect(end.status).toBe('succeeded');
        const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toBe('call');
      }),
      { numRuns: 3 }
    );
  }, 30_000);
});
