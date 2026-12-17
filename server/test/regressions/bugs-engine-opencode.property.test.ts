import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import { listAgents } from '../../agents.ts';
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

function opencodeOnPath(dir: string, log: string): void {
  const file = join(dir, 'opencode');
  writeFileSync(
    file,
    [
      `#!${process.execPath}`,
      `const args = process.argv.slice(2);`,
      `require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ call: args[0] ?? '', off: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null }) + '\\n');`,
      `if (args[0] === '--version') { console.log('2.4.5'); process.exit(0); }`,
      `if (args[0] === 'models') { console.log('provider/model'); process.exit(0); }`,
      `if (args[0] === 'session') { console.log(JSON.stringify({ info: { id: 'ses_x' }, messages: [] })); process.exit(0); }`,
      `const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');`,
      `emit({ type: 'step_start', sessionID: 'ses_x', part: {} });`,
      `emit({ type: 'step_finish', sessionID: 'ses_x', part: { reason: 'stop', tokens: { input: 1, output: 2 }, cost: 0 } });`,
      '',
    ].join('\n')
  );
  chmodSync(file, 0o755);
}

describe("opencode never reads a project's own configuration, so a repository's MCP servers never start on the author's machine (9c86d44)", () => {
  it('turns a project’s configuration off for every opencode process, whatever the author’s environment says', async () => {
    const previousPath = process.env.PATH;
    const previousOff = process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
    cleanups.push(() => {
      process.env.PATH = previousPath;
      if (previousOff === undefined) delete process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
      else process.env.OPENCODE_DISABLE_PROJECT_CONFIG = previousOff;
    });
    for (const authors of [undefined, '0', '', 'false']) {
      const dir = mkdtempSync(join(tmpdir(), 'sakuban-opencode-config-'));
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
      const log = join(dir, 'calls.log');
      opencodeOnPath(dir, log);
      process.env.PATH = `${dir}:${previousPath}`;
      if (authors === undefined) delete process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
      else process.env.OPENCODE_DISABLE_PROJECT_CONFIG = authors;
      const ws: TestWorkspace = makeWorkspace();
      cleanups.push(ws.cleanup);
      const agents = await listAgents(ws.ctx);
      expect(agents.find((agent) => agent.id === 'opencode')?.available).toBe(true);
      const engine: RunEngine = await createRunEngine(ws.ctx, OPTIONS);
      cleanups.push(() => engine.close());
      const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'opencode', model: 'provider/model' }] });
      const end = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
      expect(end.status).toBe('succeeded');
      const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { call: string; off: string | null });
      expect(new Set(calls.map((c) => c.call))).toEqual(new Set(['--version', 'models', 'run', 'session']));
      for (const call of calls) expect(call).toEqual({ call: call.call, off: '1' });
    }
  }, 60_000);
});
