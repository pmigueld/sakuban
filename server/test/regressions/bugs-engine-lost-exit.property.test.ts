import { afterEach, describe, expect, it } from 'bun:test';
import { createRunEngine } from '../../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const OPTIONS = { pollMs: 10, killGraceMs: 200 };

function wrapper(linger: boolean): string[] {
  const after = linger ? 'exec sleep 30' : 'exit "$code"';
  return [
    '/bin/sh',
    '-c',
    `exit_file="$1"; shift; "$@"; code=$?; printf '{"code":%d,"signal":null}' "$code" > "$exit_file.tmp"; mv "$exit_file.tmp" "$exit_file"; ${after}`,
    'sakuban-wrapper',
  ];
}

describe("a run ends when its wrapper has recorded the agent's exit, even if Bun never reports the wrapper's own (6e9116f)", () => {
  it('ends a run as its wrapper recorded, whether or not the wrapper’s own exit is ever reported', async () => {
    for (const code of [0, 3]) {
      for (const linger of [false, true]) {
        const ws: TestWorkspace = makeWorkspace({
          agents: { agent: { label: 'Agent', command: ['/bin/sh', '-c', `echo said-${code}; exit ${code}`], prompt: 'stdin', parser: 'text', models: ['only'] } },
        });
        cleanups.push(ws.cleanup);
        const engine = await createRunEngine(ws.ctx, { ...OPTIONS, wrapper: wrapper(linger) });
        cleanups.push(() => engine.close());
        const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'agent', model: 'only' }] });
        const end = await waitFor(() => finished(engine.get(run.id)), `the run to end (code ${code}, wrapper ${linger ? 'lingering' : 'exiting'})`, 8000);
        expect(end.status).toBe(code === 0 ? 'succeeded' : 'failed');
        expect(end.exitCode).toBe(code);
        expect(engine.events(run.id).map((event) => event.text).join('\n')).toContain(`said-${code}`);
      }
    }
  }, 60_000);
});
