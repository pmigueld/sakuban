import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';

Bun.plugin({
  name: 'pi-coding-agent',
  setup(build) {
    build.module('@earendil-works/pi-coding-agent', () => ({
      exports: { createReadTool: () => ({}), createWriteTool: () => ({}), createEditTool: () => ({}), createBashTool: () => ({}) },
      loader: 'object',
    }));
  },
});

const { RUN_COMMAND, stopCommand } = await import('../../agents/pi-container-tools.ts');

const FIXTURE_BIN = path.join(import.meta.dirname, '..', 'fixtures', 'bin');
const savedPath = process.env.PATH;

let base: string;
const children: number[] = [];

function sample(): string {
  return mkdtempSync(path.join(base, 'sample-'));
}

function runScript(script: string, pidFile: string, command: string, cwd: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync('sh', ['-c', script, 'sh', pidFile, command], { cwd, encoding: 'utf8', env });
}

function leftovers(pidFile: string): string[] {
  return readdirSync(path.dirname(pidFile)).filter((name) => name.startsWith(path.basename(pidFile)));
}

const marker = fc.record({
  name: fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/).map((name) => `${name}.txt`),
  word: fc.stringMatching(/^[A-Za-z0-9_.-]{1,16}$/),
});

function commandFor(got: { name: string; word: string }): string {
  return `echo ${got.word} > ${got.name}`;
}

function pidFileName(): fc.Arbitrary<string> {
  return fc.stringMatching(/^[a-z][a-z0-9-]{0,6}( [a-z]{1,5})?\.pid$/);
}

beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), 'sakuban-claim-'));
  process.env.PATH = `${savedPath ?? ''}${path.delimiter}${FIXTURE_BIN}`;
});

afterAll(() => {
  process.env.PATH = savedPath;
  rmSync(base, { recursive: true, force: true });
});

afterEach(() => {
  for (const pid of children.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
});

describe('a stop that arrives before its command starts stops it (e08f524)', () => {
  it('leaves the command unrun and nothing behind, whatever the command would have written', () => {
    fc.assert(
      fc.property(marker, pidFileName(), (got, pidName) => {
        const dir = sample();
        const pidFile = path.join(dir, pidName);
        const stop = runScript(stopCommand(), pidFile, 'true', dir);
        const run = runScript(RUN_COMMAND, pidFile, commandFor(got), dir);
        expect(stop.status).toBe(0);
        expect(run.status).toBe(130);
        expect(existsSync(path.join(dir, got.name))).toBe(false);
        expect(leftovers(pidFile)).toEqual([]);
      }),
      { numRuns: 25 }
    );
  });
});

describe('a container command that is stopped takes what it started with it (4c9220e)', () => {
  it('refuses an image without setsid before running any command, and the command leaves nothing', () => {
    const bare = mkdtempSync(path.join(base, 'bare-'));
    spawnSync('ln', ['-s', '/bin/sh', path.join(bare, 'sh')]);
    fc.assert(
      fc.property(marker, pidFileName(), (got, pidName) => {
        const dir = sample();
        const env = { ...process.env, PATH: bare };
        const run = runScript(RUN_COMMAND, path.join(dir, pidName), commandFor(got), dir, env);
        expect(run.status).toBe(126);
        expect(run.stderr).toContain('sakuban: this container image has no setsid');
        expect(existsSync(path.join(dir, got.name))).toBe(false);
      }),
      { numRuns: 25 }
    );
  });

  it('never calls a command that is no group’s leader stopped, whichever of the group’s members is recorded', async () => {
    await fc.assert(
      fc.asyncProperty(pidFileName(), async (pidName) => {
        for (const count of [1, 2, 3]) {
          for (let pick = 0; pick < count; pick++) {
            const dir = sample();
            const pidFile = path.join(dir, pidName);
            const running = Array.from({ length: count }, () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }));
            for (const child of running) if (child.pid) children.push(child.pid);
            const chosen = running[pick % running.length];
            writeFileSync(pidFile, String(chosen.pid));
            mkdirSync(`${pidFile}.claim`);
            const stop = runScript(stopCommand(), pidFile, 'true', dir);
            expect(stop.status).toBe(1);
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 60_000);
});
