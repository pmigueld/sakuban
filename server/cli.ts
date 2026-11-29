import { readFile } from 'node:fs/promises';
import { compileContext } from '../src/core/context.ts';
import { buildWorkspace } from '../src/core/workspace.ts';
import { createContext, workspaceFor } from './context.ts';
import { enqueueIncoming } from './incoming/queue.ts';
import { listSpecFiles, readSpecFile, resolveInsideSpec, safeSpecPath } from './workspace.ts';

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

async function runContextCommand(args: string[]): Promise<void> {
  const root = option(args, '--root') ?? process.env.SAKUBAN_ROOT ?? process.cwd();
  const scope = args.includes('--chain') ? 'chain' : 'slice';
  const ref = args.find((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--root');

  const ctx = createContext(workspaceFor(root));
  const spec = buildWorkspace(await listSpecFiles(ctx));
  if (spec.sections.length === 0) {
    throw new Error(`No specification found in ${ctx.specPath}`);
  }

  if (!ref) {
    for (const section of spec.sections) {
      process.stdout.write(`${section.ref}\t${'  '.repeat(section.depth)}${section.title}\n`);
    }
    return;
  }

  const context = compileContext(spec, ref, scope, { specDir: ctx.specDir });
  if (!context) {
    const id = ref.includes('#') ? ref.slice(ref.indexOf('#') + 1) : ref;
    const near = spec.sections.filter((s) => s.id === id || s.ref.includes(ref)).slice(0, 5);
    const hint = near.length > 0 ? ` Did you mean: ${near.map((s) => s.ref).join(', ')}?` : ' Run `sakuban context` with no ref to list them.';
    throw new Error(`There is no section "${ref}".${hint}`);
  }
  process.stdout.write(context.text);
}

interface ProposeRequest {
  chapter: string;
  file: string | null;
  root: string | undefined;
  from: string | undefined;
}

function parsePropose(args: string[]): ProposeRequest {
  const positional: string[] = [];
  let root: string | undefined;
  let from: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--root') {
      root = args[++i];
      continue;
    }
    if (arg === '--from') {
      from = args[++i];
      continue;
    }
    if (arg.startsWith('--')) throw new Error(`sakuban propose: unknown option ${arg}`);
    positional.push(arg);
  }
  if (positional.length === 0 || positional.length > 2) {
    throw new Error('usage: sakuban propose <chapter.md> [file] [--from <label>] [--root <folder>]');
  }
  return { chapter: positional[0], file: positional[1] ?? null, root, from };
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(chunks).toString('utf8');
}

async function runProposeCommand(args: string[]): Promise<void> {
  const request = parsePropose(args);
  const who = request.from === undefined ? 'a program' : request.from;
  if (request.from !== undefined && request.from.trim() === '') throw new Error('--from needs a label');
  const ctx = createContext(workspaceFor(request.root ?? process.env.SAKUBAN_ROOT ?? process.cwd()));
  const path = safeSpecPath(request.chapter);
  await resolveInsideSpec(ctx, path);
  const proposed = request.file === null ? await readStdin() : await readFile(request.file, 'utf8');
  const current = await readSpecFile(ctx, path);
  const entry = enqueueIncoming(ctx, { path, base: current?.content ?? null, proposed, who });
  process.stdout.write(`Queued ${entry.path} for review in Sakuban, from ${entry.who}.\n`);
}

function fail(error: unknown): void {
  console.error(`sakuban: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

export function contextCommandMain(args: string[]): void {
  runContextCommand(args).catch(fail);
}

export function proposeCommandMain(args: string[]): void {
  runProposeCommand(args).catch(fail);
}

export function cliMain(args: string[]): void {
  if (args[0] === 'propose') {
    proposeCommandMain(args.slice(1));
    return;
  }
  contextCommandMain(args[0] === 'context' ? args.slice(1) : args);
}

if (process.argv[1] && /[\\/]cli\.(ts|js|mjs)$/.test(process.argv[1])) cliMain(process.argv.slice(2));
