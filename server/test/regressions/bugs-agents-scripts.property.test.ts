// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadUserConfig } from '../../context.ts';
import { startScript, type ScriptStopReason } from '../../runs/scripts.ts';

let base: string;
let sequence = 0;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'sakuban-scripts-'));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function folder(): string {
  const dir = join(base, `sample-${sequence++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function run(code: string, options: { killGraceMs?: number; cwd?: string; onSpawn?: (pid: number) => void } = {}) {
  const dir = options.cwd ?? folder();
  mkdirSync(dir, { recursive: true });
  return startScript({
    config: { command: [process.execPath, '-e', code], timeoutMinutes: 1 },
    cwd: dir,
    env: process.env,
    logFile: join(dir, 'script.log'),
    killGraceMs: options.killGraceMs ?? 100,
    onSpawn: options.onSpawn,
  });
}

const exitCode = fc.integer({ min: 0, max: 7 });
const printed = fc.stringMatching(/^[A-Za-z0-9 ]{0,40}$/);

function program(exit: number, output: string): string {
  return `console.log(${JSON.stringify(output)}); process.exit(${exit})`;
}

describe('hand out the started result as a snapshot, ignore a stop after the end, and refuse a time limit a timer cannot keep (842c9ce)', () => {
  it('never changes what it tells you it was when it started, whatever the command then does', async () => {
    await fc.assert(
      fc.asyncProperty(exitCode, printed, async (exit, output) => {
        const handle = run(program(exit, output));
        const started = handle.started;
        const asGiven = structuredClone(started);
        const result = await handle.done;
        expect(result.finishedAt).not.toBeNull();
        expect(started).toEqual(asGiven);
        expect(handle.started).toEqual(asGiven);
        expect(started).toMatchObject({ finishedAt: null, exitCode: null, passed: false });
      }),
      { numRuns: 12 }
    );
  }, 20_000);

  it('ignores a stop asked for after the end, however often and for whatever reason', async () => {
    const reasons: ScriptStopReason[] = ['cancelled', 'shutdown'];
    await fc.assert(
      fc.asyncProperty(exitCode, fc.array(fc.constantFrom(...reasons), { minLength: 1, maxLength: 4 }), async (exit, asked) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          const handle = run(program(exit, 'done'));
          const result = await handle.done;
          for (const reason of asked) handle.stop(reason);
          expect(result.exitCode).toBe(exit);
          expect(result.finishedAt).not.toBeNull();
          expect(warn).not.toHaveBeenCalled();
        } finally {
          warn.mockRestore();
        }
      }),
      { numRuns: 12 }
    );
  }, 20_000);

  it('keeps a command whose time limit a timer cannot keep out of the settings, whatever the number given', () => {
    const home = join(base, 'home');
    mkdirSync(home, { recursive: true });
    const root = '/tmp/sakuban-time-limit-workspace';
    fc.assert(
      fc.property(fc.double({ min: -10, max: 200_000, noNaN: true, noDefaultInfinity: true }), (minutes) => {
        writeFileSync(
          join(home, 'config.json'),
          JSON.stringify({ workspaces: { [root]: { setup: { command: ['bun', 'install'], timeoutMinutes: minutes } } } })
        );
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          const user = loadUserConfig(home);
          const kept = minutes > 0 && minutes <= 35_791;
          expect(Boolean(user.workspaces[root]?.setup), `timeoutMinutes ${minutes}`).toBe(kept);
          if (kept) expect(user.workspaces[root].setup!.timeoutMinutes).toBe(minutes);
        } finally {
          warn.mockRestore();
        }
      }),
      { numRuns: 40 }
    );
  });
});

describe('end a command only once the group it started is empty (a64ee96)', () => {
  const childCode = (ignore: boolean, interval: number, log: string) =>
    [
      ignore ? "process.on('SIGTERM', () => {});" : '',
      `setInterval(() => require('node:fs').appendFileSync(${JSON.stringify(log)}, 'x'), ${interval});`,
    ].join('\n');

  const leaderCode = (children: number, ignore: boolean, interval: number, log: string, pids: string) =>
    [
      "const { spawn } = require('node:child_process');",
      'const fs = require("node:fs");',
      `const code = ${JSON.stringify(childCode(ignore, interval, log))};`,
      `const made = Array.from({ length: ${children} }, () => spawn(process.execPath, ['-e', code], { stdio: 'ignore' }));`,
      `fs.writeFileSync(${JSON.stringify(pids)}, JSON.stringify(made.map((child) => child.pid)));`,
      'process.exit(0);',
    ].join('\n');

  it('leaves nothing of the group running when it says the command ended, and keeps the command’s own verdict', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 10, max: 40 }), async (interval) => {
        for (const children of [1, 2, 3]) {
          for (const ignore of [false, true]) {
            const dir = folder();
            let leader: number | null = null;
            const written = join(dir, 'written.txt');
            const pidsFile = join(dir, 'pids.json');
            const handle = run(leaderCode(children, ignore, interval, written, pidsFile), {
              cwd: dir,
              killGraceMs: 100,
              onSpawn: (pid) => (leader = pid),
            });
            try {
              const result = await handle.done;
              expect(result.exitCode).toBe(0);
              expect(result.passed).toBe(true);
              expect(result.error).toBeNull();
              const pids = JSON.parse(readFileSync(pidsFile, 'utf8')) as number[];
              for (const pid of pids) expect(() => process.kill(pid, 0), `child ${pid}`).toThrow();
              const size = existsSync(written) ? statSync(written).size : 0;
              await new Promise((resolve) => setTimeout(resolve, interval * 3 + 40));
              expect(existsSync(written) ? statSync(written).size : 0).toBe(size);
            } finally {
              if (leader !== null) {
                try {
                  process.kill(-leader, 'SIGKILL');
                } catch {}
              }
            }
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});
