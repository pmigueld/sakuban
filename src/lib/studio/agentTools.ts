import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { CARD_ROLES, CARD_STATUSES, CardRole, CardStatus, DocumentState } from '../../types';
import { StudioHost } from './host';
import { SpecProposal } from './types';

/**
 * Tools the built-in agent uses inside a card's worktree. File paths are relative to the
 * worktree and can't leave it. Shell commands only run after the user approves each one.
 * The spec itself is never edited as a file: changes to it are proposals the user accepts.
 */

const MAX_READ_CHARS = 120_000;
const MAX_LIST = 2000;

export interface ToolContext {
  host: StudioHost;
  worktree: string;
  /** Path of the spec file relative to the repository (protected from file edits). */
  specPath: string | null;
  getDoc: () => DocumentState;
  approveCommand: (command: string) => Promise<boolean>;
  propose: (proposal: Omit<SpecProposal, 'id' | 'state'>) => void;
}

const Path = z.string().min(1).max(1000);
const inputs = {
  list_files: z.object({ path: z.string().optional() }),
  read_file: z.object({ path: Path, offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).optional() }),
  write_file: z.object({ path: Path, content: z.string() }),
  edit_file: z.object({ path: Path, old_text: z.string().min(1), new_text: z.string() }),
  search: z.object({ pattern: z.string().min(1), path: z.string().optional() }),
  run_command: z.object({ command: z.string().min(1).max(4000), timeout_seconds: z.number().int().min(1).max(600).optional() }),
  get_card: z.object({ card_id: z.string().min(1) }),
  propose_spec_change: z.object({
    action: z.enum(['update_card', 'add_child', 'add_note', 'complete_card']),
    card_id: z.string().min(1),
    title: z.string().optional(),
    body: z.string().optional(),
    status: z.enum(CARD_STATUSES as unknown as [CardStatus, ...CardStatus[]]).optional(),
    role: z.enum(CARD_ROLES as unknown as [CardRole, ...CardRole[]]).optional(),
    acceptance: z.string().optional(),
    outcome: z.string().optional(),
    note: z.string().optional(),
    rationale: z.string().min(1),
  }),
} as const;

export type ToolName = keyof typeof inputs;

const str = (description: string) => ({ type: 'string', description });

export const AGENT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'list_files',
    description: 'List files in the worktree (tracked and new, ignoring .gitignored files). Optionally limit to a folder.',
    input_schema: { type: 'object', properties: { path: str('Folder relative to the worktree root. Omit for all files.') } },
  },
  {
    name: 'read_file',
    description: 'Read a text file from the worktree. Returns numbered lines. Use offset/limit (1-based lines) for large files.',
    input_schema: {
      type: 'object',
      properties: {
        path: str('Path relative to the worktree root.'),
        offset: { type: 'integer', description: 'First line to return (1-based).' },
        limit: { type: 'integer', description: 'Maximum number of lines.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a text file in the worktree with the full new content.',
    input_schema: {
      type: 'object',
      properties: { path: str('Path relative to the worktree root.'), content: str('Complete file content.') },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace one exact occurrence of old_text with new_text in a file. old_text must match exactly once; include enough surrounding lines to make it unique.',
    input_schema: {
      type: 'object',
      properties: { path: str('Path relative to the worktree root.'), old_text: str('Exact text to replace.'), new_text: str('Replacement text.') },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'search',
    description: 'Search file contents in the worktree with a regular expression (git grep). Returns matching lines with file and line number.',
    input_schema: {
      type: 'object',
      properties: { pattern: str('Extended regular expression.'), path: str('Optional folder or file to limit the search to.') },
      required: ['pattern'],
    },
  },
  {
    name: 'run_command',
    description:
      'Run a shell command in the worktree root, e.g. tests, type checks or a build. The user approves every command before it runs and may decline. Returns exit code and output.',
    input_schema: {
      type: 'object',
      properties: {
        command: str('Shell command (run with sh -c).'),
        timeout_seconds: { type: 'integer', description: 'Time limit, default 120, max 600.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'get_card',
    description: 'Read any card of the live spec by id, including ones outside your slice (title, status, body, acceptance, outcome, children).',
    input_schema: { type: 'object', properties: { card_id: str('Card id.') }, required: ['card_id'] },
  },
  {
    name: 'propose_spec_change',
    description:
      'Propose a change to the live spec for the user to accept: update_card (any of title/body/status/role/acceptance), add_child (new card under card_id), add_note (a decision or finding for other agents), or complete_card (outcome required: what was delivered and where). Never edit the spec file directly.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['update_card', 'add_child', 'add_note', 'complete_card'] },
        card_id: str('Card to change, or the parent for add_child.'),
        title: str('New title (update_card) or the new card title (add_child).'),
        body: str('Markdown body.'),
        status: { type: 'string', enum: [...CARD_STATUSES] },
        role: { type: 'string', enum: [...CARD_ROLES] },
        acceptance: str('Markdown checklist, e.g. "- [x] done item".'),
        outcome: str('For complete_card: what was delivered, where it lives, how it was verified.'),
        note: str('For add_note.'),
        rationale: str('One sentence on why.'),
      },
      required: ['action', 'card_id', 'rationale'],
    },
  },
].map((tool) => ({ ...tool, eager_input_streaming: true }) as Anthropic.Tool);

function normalize(path: string) {
  return path.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
}

function clip(text: string, max = MAX_READ_CHARS) {
  return text.length > max ? `${text.slice(0, max)}\n…(${text.length - max} more characters)` : text;
}

export class ToolInputError extends Error {}

/** Runs one tool call. Returns the text for the tool_result; throws on failure. */
export async function runTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<string> {
  const schema = inputs[name as ToolName];
  if (!schema) throw new ToolInputError(`Unknown tool ${name}.`);
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ToolInputError(`Invalid input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  const input = parsed.data as Record<string, any>;
  const { host, worktree } = ctx;
  const git = (args: string[]) => host.run('git', args, worktree, { timeoutMs: 60_000 });
  const guardSpec = (path: string) => {
    if (ctx.specPath && normalize(path) === normalize(ctx.specPath)) {
      throw new Error(`${path} is the live spec. Use propose_spec_change instead of editing it.`);
    }
  };

  switch (name as ToolName) {
    case 'list_files': {
      const args = ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate'];
      if (input.path) args.push('--', normalize(input.path));
      const out = await git(args);
      if (out.code !== 0) throw new Error(out.stderr.trim() || 'git ls-files failed');
      const files = out.stdout.split('\n').filter(Boolean);
      return files.length > MAX_LIST
        ? `${files.slice(0, MAX_LIST).join('\n')}\n…and ${files.length - MAX_LIST} more. Narrow with path.`
        : files.join('\n') || '(no files)';
    }
    case 'read_file': {
      const text = await host.readFile(worktree, normalize(input.path));
      if (text === null) throw new Error(`${input.path} does not exist.`);
      const lines = text.split('\n');
      const start = (input.offset ?? 1) - 1;
      const end = input.limit ? start + input.limit : lines.length;
      const body = lines
        .slice(start, end)
        .map((l, i) => `${String(start + i + 1).padStart(5)}\t${l}`)
        .join('\n');
      const more = end < lines.length ? `\n…(${lines.length - end} more lines; continue with offset ${end + 1})` : '';
      return clip(body) + more;
    }
    case 'write_file': {
      guardSpec(input.path);
      await host.writeFile(worktree, normalize(input.path), input.content);
      return `Wrote ${input.path} (${input.content.split('\n').length} lines).`;
    }
    case 'edit_file': {
      guardSpec(input.path);
      const path = normalize(input.path);
      const text = await host.readFile(worktree, path);
      if (text === null) throw new Error(`${input.path} does not exist.`);
      const count = text.split(input.old_text).length - 1;
      if (count === 0) throw new Error('old_text was not found. Read the file again and copy the text exactly.');
      if (count > 1) throw new Error(`old_text matches ${count} places. Include more surrounding lines.`);
      await host.writeFile(worktree, path, text.replace(input.old_text, () => input.new_text));
      return `Edited ${input.path}.`;
    }
    case 'search': {
      const args = ['grep', '-n', '-I', '-E', '--untracked', '-e', input.pattern];
      if (input.path) args.push('--', normalize(input.path));
      const out = await git(args);
      if (out.code === 1) return 'No matches.';
      if (out.code !== 0) throw new Error(out.stderr.trim() || 'git grep failed');
      const lines = out.stdout.split('\n').filter(Boolean);
      return clip(lines.slice(0, 300).join('\n') + (lines.length > 300 ? `\n…${lines.length - 300} more matches` : ''), 40_000);
    }
    case 'run_command': {
      const approved = await ctx.approveCommand(input.command);
      if (!approved) return 'The user declined to run this command. Continue without it or explain what you need.';
      const result = await host.run('sh', ['-c', input.command], worktree, { timeoutMs: (input.timeout_seconds ?? 120) * 1000 });
      const status = result.timedOut ? 'timed out' : `exit code ${result.code}`;
      return clip(`${status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`, 40_000);
    }
    case 'get_card': {
      const doc = ctx.getDoc();
      const card = doc.cards[input.card_id];
      if (!card) throw new Error(`No card with id ${input.card_id}.`);
      const children = Object.values(doc.cards)
        .filter((c) => c.parentId === card.id)
        .sort((a, b) => a.order - b.order)
        .map((c) => `- ${c.id}: ${c.title} [${c.status}]`);
      return [
        `# ${card.title} (${card.id}) [status: ${card.status}${card.role ? `, role: ${card.role}` : ''}]`,
        card.body,
        card.acceptance ? `## Acceptance\n${card.acceptance}` : '',
        card.outcome ? `## Outcome\n${card.outcome}` : '',
        children.length ? `## Children\n${children.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    case 'propose_spec_change': {
      const doc = ctx.getDoc();
      if (!doc.cards[input.card_id]) throw new Error(`No card with id ${input.card_id}.`);
      if (input.action === 'complete_card' && !input.outcome?.trim()) throw new Error('complete_card needs an outcome.');
      if (input.action === 'add_note' && !input.note?.trim()) throw new Error('add_note needs a note.');
      ctx.propose({
        action: input.action,
        cardId: input.card_id,
        title: input.title,
        body: input.body,
        status: input.status,
        role: input.role,
        acceptance: input.acceptance,
        outcome: input.outcome,
        note: input.note,
        rationale: input.rationale,
      });
      return 'Proposal recorded. The user will review it; continue with your work.';
    }
  }
}
