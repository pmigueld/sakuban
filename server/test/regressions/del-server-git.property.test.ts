// @vitest-environment node
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../../git.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

interface Result {
  stdout: string;
  stderr: string;
  code: number;
}

function closeStdin(stdin: Writable | null | undefined, input: string | undefined): void {
  if (!stdin) return;
  stdin.on('error', () => undefined);
  if (input === undefined || input === '') stdin.end();
  else stdin.end(input);
}

function gitBefore(cwd: string, args: string[], input?: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' },
      },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'string') {
          reject(error);
          return;
        }
        resolve({ stdout, stderr, code: error ? ((error as { code?: number }).code ?? 1) : 0 });
      }
    );
    closeStdin(child.stdin, input);
  });
}

let ws: TestWorkspace;

beforeAll(() => {
  ws = makeWorkspace();
  writeFileSync(join(ws.root, 'spec', '03-notes with space.md'), '# Notes\n');
});

afterAll(() => ws.cleanup());

const invocation: fc.Arbitrary<string[]> = fc.constantFrom(
  ['rev-parse', '--is-inside-work-tree'],
  ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
  ['rev-parse', '--verify', '--quiet', 'refs/heads/missing'],
  ['config', '--get', 'user.name'],
  ['config', '--get', 'no.such.key'],
  ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
  ['log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s'],
  ['--literal-pathspecs', 'diff', '--name-status', '-z', 'HEAD', 'HEAD'],
  ['show', '--stat', '--oneline', 'HEAD'],
  ['cat-file', '--batch-check'],
  ['ls-files', '-z']
);

describe('a git call', () => {
  it('answers the same stdout, stderr and exit code however its output is read', async () => {
    await fc.assert(
      fc.asyncProperty(invocation, fc.string({ maxLength: 40 }), async (args, input) => {
        const before = await gitBefore(ws.root, args, input);
        const after = await git(ws.root, args, input);
        expect(after).toEqual(before);
      }),
      { numRuns: 22 }
    );
  });
});
