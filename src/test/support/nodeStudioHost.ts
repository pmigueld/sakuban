import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { StudioHost } from '../../lib/studio/host';

/** StudioHost for tests: real processes and files through Node. */
export function createNodeStudioHost(): StudioHost {
  const confine = (root: string, path: string) => {
    const target = resolve(root, path);
    const rel = relative(root, target);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${path} is outside ${root}`);
    return target;
  };
  return {
    async run(program, args, cwd, options = {}) {
      const r = spawnSync(program, args, {
        cwd,
        input: options.stdin,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
        timeout: options.timeoutMs,
        encoding: 'utf8',
      });
      if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Could not run ${program}`);
      return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', timedOut: r.signal === 'SIGTERM' };
    },
    async spawn(program, args, cwd, onLine, options = {}) {
      const child = spawn(program, args, { cwd, env: { ...process.env, ...options.env } });
      const pipe = (stream: NodeJS.ReadableStream, name: 'stdout' | 'stderr') => {
        let buf = '';
        stream.on('data', (chunk) => {
          buf += chunk;
          const lines = buf.split('\n');
          buf = lines.pop()!;
          lines.forEach((l) => onLine(l, name));
        });
        stream.on('end', () => buf && onLine(buf, name));
      };
      pipe(child.stdout!, 'stdout');
      pipe(child.stderr!, 'stderr');
      if (options.stdin !== undefined) child.stdin!.end(options.stdin);
      else child.stdin!.end();
      const done = new Promise<number | null>((r) => child.on('close', (code) => r(code)));
      return { done, kill: async () => void child.kill() };
    },
    async readFile(root, path) {
      const file = confine(root, path);
      return existsSync(file) ? readFileSync(file, 'utf8') : null;
    },
    async writeFile(root, path, text) {
      const file = confine(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
  };
}
