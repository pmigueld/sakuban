import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Run } from '../../src/core/types.ts';
import { createContext, type AgentConfig, type ServerContext } from '../context.ts';

export const FIXTURES = join(import.meta.dirname, 'fixtures');
export const FAKE_AGENT = join(FIXTURES, 'fake-agent.mjs');

export const INTRO = [
  '---',
  'title: Introduction',
  '---',
  '',
  '# Intro <!-- section:id="intro" -->',
  '',
  'The product in one line.',
  '',
  '## Goals <!-- section:id="goals" -->',
  '',
  'Build a feature. See [[02-other#detail]].',
  '',
  '## Non-goals',
  '',
  'Nothing else.',
  '',
].join('\n');

export const OTHER = ['# Other <!-- section:id="other" -->', '', 'Other chapter.', '', '## Detail <!-- section:id="detail" -->', '', 'Details.', ''].join(
  '\n'
);

export interface TestWorkspace {
  root: string;
  home: string;
  log: string;
  ctx: ServerContext;
  git(...args: string[]): string;
  write(path: string, content: string): void;
  read(path: string): string;
  /** A fresh context on the same folders, as a restarted server would have. */
  newContext(): ServerContext;
  cleanup(): void;
}

export interface WorkspaceOptions {
  agents?: Record<string, AgentConfig>;
  runTimeoutMinutes?: number;
  maxParallelRuns?: number;
  files?: Record<string, string>;
  /** Create the repository without any commit. */
  noCommit?: boolean;
  /** This workspace's setup and check commands, as the author's settings give them. */
  scripts?: { setup?: unknown; check?: unknown };
}

export function makeWorkspace(options: WorkspaceOptions = {}): TestWorkspace {
  const base = mkdtempSync(join(tmpdir(), 'sakuban-test-'));
  const root = join(base, 'workspace');
  const home = join(base, 'home');
  const log = join(base, 'log');
  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(log, { recursive: true });

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).replace(/\n$/, '');
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test Author');
  git('config', 'user.email', 'author@example.com');
  git('config', 'commit.gpgsign', 'false');
  const files = options.files ?? { 'spec/01-intro.md': INTRO, 'spec/02-other.md': OTHER, 'src/app.txt': 'app\n' };
  for (const [path, content] of Object.entries(files)) write(path, content);
  if (options.maxParallelRuns) write('sakuban.config.json', JSON.stringify({ maxParallelRuns: options.maxParallelRuns }));
  if (!options.noCommit) {
    git('add', '-A');
    git('commit', '-q', '-m', 'Initial');
  }

  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      runTimeoutMinutes: options.runTimeoutMinutes ?? 5,
      agents: options.agents ?? {
        fake: { label: 'Fake agent', command: [process.execPath, FAKE_AGENT, '{model}'], prompt: 'stdin', parser: 'claude-stream-json', models: ['ok'] },
      },
      ...(options.scripts ? { workspaces: { [root]: options.scripts } } : {}),
    })
  );
  process.env.FAKE_AGENT_LOG = log;

  const newContext = () => createContext(root, { home });
  return {
    root,
    home,
    log,
    ctx: newContext(),
    git,
    write,
    read: (path) => readFileSync(join(root, path), 'utf8'),
    newContext,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

/** Installs a fake `claude` on PATH. Returns a function that restores PATH. */
export function installFakeClaude(): () => void {
  const bin = mkdtempSync(join(tmpdir(), 'sakuban-bin-'));
  const launcher = join(bin, 'claude');
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${join(FIXTURES, 'fake-claude.mjs')}" "$@"\n`);
  chmodSync(launcher, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}:${previous}`;
  return () => {
    process.env.PATH = previous;
    rmSync(bin, { recursive: true, force: true });
  };
}

export async function waitFor<T>(probe: () => T | Promise<T>, what: string, timeoutMs = 15_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

export const finished = (run: Run | undefined) => (run && run.status !== 'queued' && run.status !== 'running' ? run : undefined);
