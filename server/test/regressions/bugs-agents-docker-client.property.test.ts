import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';

Bun.plugin({
  name: 'pi-coding-agent',
  setup(build) {
    build.module('@earendil-works/pi-coding-agent', () => ({
      exports: {
        createReadTool: () => ({}),
        createWriteTool: () => ({}),
        createEditTool: () => ({}),
        createBashTool: (cwd: string, options: { operations?: unknown } = {}) => ({ name: 'bash', cwd, operations: options.operations }),
      },
      loader: 'object',
    }));
  },
});

const containerTools = (await import('../../agents/pi-container-tools.ts')).default;

const FAKE_DOCKER = path.join(import.meta.dirname, '..', 'fixtures', 'fake-docker.mjs');
const FIXTURE_BIN = path.join(import.meta.dirname, '..', 'fixtures', 'bin');
const CONTAINER = 'sakuban-client-test';
const WORKSPACE = '/work/repo';
const SAVED = ['SAKUBAN_TOOLS_CONTAINER', 'SAKUBAN_TOOLS_WORKSPACE', 'SAKUBAN_DOCKER', 'PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'];

let base: string;
let root: string;
let hostCwd: string;
let record: string;
let shim: string;
let saved: Record<string, string | undefined>;

function writeShim(): void {
  shim = path.join(base, 'docker');
  writeFileSync(
    shim,
    [
      `#!${process.execPath}`,
      "const fs = require('node:fs')",
      "const { spawnSync } = require('node:child_process')",
      `fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(process.env) + '\\n')`,
      `const ran = spawnSync(process.execPath, [${JSON.stringify(FAKE_DOCKER)}, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, FAKE_DOCKER_ROOT: ${JSON.stringify(root)}, FAKE_DOCKER_CONTAINER: ${JSON.stringify(CONTAINER)} } })`,
      'process.exit(ran.status ?? 1)',
      '',
    ].join('\n')
  );
  chmodSync(shim, 0o755);
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'sakuban-client-env-'));
  root = path.join(base, 'container');
  hostCwd = path.join(base, 'host');
  record = path.join(base, 'client-env.jsonl');
  mkdirSync(hostCwd);
  mkdirSync(path.join(root, 'work', 'repo'), { recursive: true });
  mkdirSync(path.join(root, 'tmp'));
  writeShim();
  saved = Object.fromEntries(SAVED.map((key) => [key, process.env[key]]));
  process.env.SAKUBAN_TOOLS_CONTAINER = CONTAINER;
  process.env.SAKUBAN_TOOLS_WORKSPACE = WORKSPACE;
  process.env.SAKUBAN_DOCKER = shim;
  process.env.PATH = `${saved.PATH ?? ''}${path.delimiter}${FIXTURE_BIN}`;
  vi.spyOn(process, 'cwd').mockReturnValue(hostCwd);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of SAVED) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(base, { recursive: true, force: true });
});

function load() {
  const tools = new Map<string, any>();
  containerTools({ tools, handlers: new Map(), registerTool(tool: { name: string }) { tools.set(tool.name, tool); }, on() {} } as never);
  return tools;
}

const dockerValue = fc.string({ minLength: 1, maxLength: 24 }).map((text) => text.replace(/[\0]/g, 'x'));

describe('give the docker client the same Docker the container is in, and nothing else (ead5e57)', () => {
  it('passes exactly the client variables the host session has, with their values, whatever else is set', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(dockerValue, { nil: undefined }),
        fc.option(dockerValue, { nil: undefined }),
        fc.option(dockerValue, { nil: undefined }),
        fc.dictionary(fc.stringMatching(/^SAKUBAN_TEST_[A-Z0-9]{1,8}$/), dockerValue, { maxKeys: 3 }),
        async (dockerHost, dockerContext, dockerConfig, unrelated) => {
          for (const name of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG']) delete process.env[name];
          if (dockerHost !== undefined) process.env.DOCKER_HOST = dockerHost;
          if (dockerContext !== undefined) process.env.DOCKER_CONTEXT = dockerContext;
          if (dockerConfig !== undefined) process.env.DOCKER_CONFIG = dockerConfig;
          for (const [name, value] of Object.entries(unrelated)) process.env[name] = value;
          rmSync(record, { force: true });

          const tools = load();
          const exec = tools.get('bash').operations.exec as (command: string, cwd: string, options: object) => Promise<{ exitCode: number | null }>;
          const result = await exec('true', hostCwd, { onData: () => {} });
          expect(result.exitCode).toBe(0);

          const expected: Record<string, string> = {};
          for (const name of ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG']) {
            const value = process.env[name];
            if (value !== undefined) expected[name] = value;
          }
          const seen = readFileSync(record, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, string>);
          expect(seen.length).toBeGreaterThan(0);
          for (const env of seen) {
            delete env.__CF_USER_TEXT_ENCODING;
            expect(env).toEqual(expected);
            for (const name of Object.keys(unrelated)) expect(env).not.toHaveProperty(name);
          }
        }
      ),
      { numRuns: 5 }
    );
  }, 30_000);
});
