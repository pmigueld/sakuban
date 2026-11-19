/**
 * `sakuban context`: the same compiler the interface uses, on the command line. It lets any agent
 * session, not only a Sakuban run, be handed exactly the slice of the specification it should read.
 */
import { compileContext } from '../src/core/context.ts';
import { buildWorkspace } from '../src/core/workspace.ts';
import { createContext, workspaceFor } from './context.ts';
import { listSpecFiles } from './workspace.ts';

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

/**
 * Prints the context for a section, or every section's ref when none is named. Exported so the
 * desktop helper, which carries no script beside it, can answer `context` too.
 */
export async function runContextCommand(args: string[]): Promise<void> {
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

/** Runs the command and reports a failure the way a command line does. */
export function contextCommandMain(args: string[]): void {
  runContextCommand(args).catch((error) => {
    console.error(`sakuban: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
}

// Run directly (`sakuban context`), not when the desktop helper imports it.
if (process.argv[1] && /[\\/]cli\.(ts|js|mjs)$/.test(process.argv[1])) contextCommandMain(process.argv.slice(2));
