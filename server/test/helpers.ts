import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Run } from '../../src/core/types.ts';
import { createContext, type AgentConfig, type ServerContext } from '../context.ts';

export const FIXTURES = join(import.meta.dirname, 'fixtures');
export const FAKE_AGENT = join(FIXTURES, 'fake-agent.mjs');
export const FAKE_SBX = join(FIXTURES, 'bin', 'fake-sbx');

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
  newContext(): ServerContext;
  cleanup(): void;
}

export interface WorkspaceOptions {
  agents?: Record<string, AgentConfig>;
  runTimeoutMinutes?: number;
  maxParallelRuns?: number;
  files?: Record<string, string>;
  noCommit?: boolean;
  scripts?: { setup?: unknown; check?: unknown };
  sandbox?: { sbx: string };
}

const templateDirs = new Map<string, string>();

function templateFor(signature: string, fill: (root: string, git: (...args: string[]) => string, write: (path: string, content: string) => void) => void): string {
  const cached = templateDirs.get(signature);
  if (cached) return cached;
  const shelf = join(tmpdir(), 'sakuban-templates');
  const dir = join(shelf, createHash('sha256').update(signature).digest('hex').slice(0, 24));
  if (!existsSync(dir)) {
    mkdirSync(shelf, { recursive: true });
    const building = mkdtempSync(join(shelf, 'building-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: building, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).replace(/\n$/, '');
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(building, path)), { recursive: true });
      writeFileSync(join(building, path), content);
    };
    fill(building, git, write);
    try {
      renameSync(building, dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
      rmSync(building, { recursive: true, force: true });
    }
  }
  templateDirs.set(signature, dir);
  return dir;
}

export function makeWorkspace(options: WorkspaceOptions = {}): TestWorkspace {
  const base = mkdtempSync(join(tmpdir(), 'sakuban-test-'));
  const root = join(base, 'workspace');
  const home = join(base, 'home');
  const log = join(base, 'log');
  mkdirSync(home, { recursive: true });
  mkdirSync(log, { recursive: true });

  const files = options.files ?? { 'spec/01-intro.md': INTRO, 'spec/02-other.md': OTHER, 'src/app.txt': 'app\n' };
  const signature = JSON.stringify({ files, noCommit: options.noCommit ?? false, maxParallelRuns: options.maxParallelRuns ?? null });
  const template = templateFor(signature, (_dir, git, write) => {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test Author');
    git('config', 'user.email', 'author@example.com');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'maintenance.auto', 'false');
    git('config', 'gc.auto', '0');
    for (const [path, content] of Object.entries(files)) write(path, content);
    if (options.maxParallelRuns) write('sakuban.config.json', JSON.stringify({ maxParallelRuns: options.maxParallelRuns }));
    if (!options.noCommit) {
      git('add', '-A');
      git('commit', '-q', '-m', 'Initial');
    }
  });
  cpSync(template, root, { recursive: true });
  execFileSync('git', ['update-index', '-q', '--refresh'], { cwd: root, stdio: 'ignore' });

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).replace(/\n$/, '');
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };

  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      runTimeoutMinutes: options.runTimeoutMinutes ?? 5,
      agents: options.agents ?? {
        fake: { label: 'Fake agent', command: [process.execPath, FAKE_AGENT, '{model}'], prompt: 'stdin', parser: 'claude-stream-json', models: ['ok'] },
      },
      ...(options.scripts ? { workspaces: { [root]: options.scripts } } : {}),
      ...(options.sandbox ? { sandbox: options.sandbox } : {}),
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

export function writtenPid(path: string): number | undefined {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  } catch {
    return undefined;
  }
}

export async function waitFor<T>(probe: () => T | Promise<T>, what: string, timeoutMs = 15_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const finished = (run: Run | undefined) => (run && run.status !== 'queued' && run.status !== 'running' ? run : undefined);
