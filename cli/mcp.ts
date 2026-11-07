import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CARD_ROLES, CARD_STATUSES } from '../src/types';
import { SpecError } from '../src/lib/specOps';
import { SpecFile } from './fileStore';
import { searchDocument } from '../src/lib/search';
import { cardDetail, listCards, mutations, progress, sliceFor } from './commands';

const INSTRUCTIONS = `This server exposes a living specification document shared by several agents and humans.
Workflow: call spec_next (or spec_list with workable=true) to find a slice, spec_claim it, read spec_slice,
do the work, record decisions with spec_note, then spec_complete with an outcome summary.
Break large cards into sub-cards with spec_add_cards instead of doing everything at once.
Pass the card's current "rev" as expected_rev when editing so you never overwrite someone else's change.
Only edit the card you have claimed; sibling cards may be in progress by other agents.`;

const status = z.enum(CARD_STATUSES as unknown as [string, ...string[]]);
const role = z.enum(CARD_ROLES as unknown as [string, ...string[]]);
const agent = z.string().min(1).max(64).optional().describe('Your agent name, used for claims and the log.');

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

const ok = (data: unknown): ToolResult => ({
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
});

async function run(fn: () => unknown): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    const code = e instanceof SpecError ? e.code : 'ERROR';
    return { content: [{ type: 'text', text: `${code}: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }
}

export function createSpecMcpServer(file: SpecFile, defaultActor?: string): McpServer {
  const server = new McpServer({ name: 'sakuban', version: '0.2.0' }, { instructions: INSTRUCTIONS });
  const actorOf = (name?: string) =>
    name || defaultActor || process.env.SAKUBAN_AGENT || server.server.getClientVersion()?.name || 'agent';

  server.registerTool(
    'spec_status',
    {
      title: 'Spec progress',
      description: 'Counts by status, how many cards are workable, and active claims.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(() => progress(file.read().doc))
  );

  server.registerTool(
    'spec_list',
    {
      title: 'List cards',
      description: 'Lists cards in document order with status, revision, owner and blockers.',
      inputSchema: {
        workable: z.boolean().optional().describe('Only cards that are ready, unblocked and unclaimed.'),
        status: status.optional(),
        owner: z.string().optional().describe('Only cards claimed by this agent.'),
        under: z.string().optional().describe('Only this card and its descendants.'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run(() =>
        listCards(file.read().doc, {
          workable: args.workable,
          status: args.status as never,
          owner: args.owner,
          under: args.under,
        })
      )
  );

  server.registerTool(
    'spec_get',
    {
      title: 'Get card',
      description: 'Full card including body, acceptance criteria, outcome, dependencies and log.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    ({ id }) => run(() => cardDetail(file.read().doc, id))
  );

  server.registerTool(
    'spec_search',
    {
      title: 'Search cards',
      description:
        'Full-text search over titles, ids, bodies, acceptance criteria, outcomes and log notes. ' +
        'All terms must match; supports "exact phrases" and filters status:<s>, role:<r>, owner:<agent>.',
      inputSchema: { query: z.string().min(1), limit: z.number().int().positive().max(100).optional() },
      annotations: { readOnlyHint: true },
    },
    ({ query, limit }) =>
      run(() =>
        searchDocument(file.read().doc, query, limit ?? 20).map((r) => ({
          id: r.card.id,
          title: r.card.title,
          status: r.card.status,
          snippets: r.snippets.map((s) => ({ field: s.field, text: `${s.before}${s.match}${s.after}` })),
        }))
      )
  );

  server.registerTool(
    'spec_slice',
    {
      title: 'Context slice',
      description:
        'Compiled context for one card: document brief, ancestor lineage, linked references, dependencies, ' +
        'inherited constraints, sibling/child status and the target with acceptance criteria. Use id "all" for the whole spec.',
      inputSchema: {
        id: z.string(),
        format: z.enum(['markdown', 'xml']).optional(),
        budget_tokens: z.number().int().positive().optional().describe('Trim supporting context to roughly this size.'),
        link_depth: z.union([z.literal(1), z.literal(2)]).optional().describe('2 also includes cards that the linked cards link to.'),
        sibling_bodies: z.boolean().optional().describe('Include sibling cards in full instead of title and status.'),
        child_bodies: z.boolean().optional().describe('Include child cards in full instead of title and status.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ id, format, budget_tokens, link_depth, sibling_bodies, child_bodies }) =>
      run(() =>
        sliceFor(file.read().doc, id, format ?? 'markdown', budget_tokens, {
          linkDepth: link_depth,
          siblingBodies: sibling_bodies,
          childBodies: child_bodies,
        })
      )
  );

  server.registerTool(
    'spec_next',
    {
      title: 'Claim next workable card',
      description: 'Claims the first workable card (optionally within a subtree) and returns it with its slice.',
      inputSchema: {
        agent,
        under: z.string().optional(),
        ttl_minutes: z.number().int().positive().max(24 * 60).optional(),
      },
    },
    ({ agent: name, under, ttl_minutes }) =>
      run(async () => {
        const card = await mutations.claimNext(file, actorOf(name), ttl_minutes, under);
        if (!card) return 'No workable cards right now.';
        return { card, slice: sliceFor(file.read().doc, card.id, 'markdown') };
      })
  );

  server.registerTool(
    'spec_claim',
    {
      title: 'Claim card',
      description: 'Claims a card for you (moves it in-progress). Calling again renews the lease.',
      inputSchema: { id: z.string(), agent, ttl_minutes: z.number().int().positive().max(24 * 60).optional() },
    },
    ({ id, agent: name, ttl_minutes }) => run(() => mutations.claim(file, id, actorOf(name), ttl_minutes))
  );

  server.registerTool(
    'spec_release',
    {
      title: 'Release claim',
      description: 'Gives a card back without completing it, e.g. when blocked. Explain why in note.',
      inputSchema: { id: z.string(), agent, status: status.optional(), note: z.string().optional() },
    },
    ({ id, agent: name, status: s, note }) => run(() => mutations.release(file, id, actorOf(name), s as never, note))
  );

  server.registerTool(
    'spec_update',
    {
      title: 'Update card',
      description:
        'Edits fields of a card. Pass expected_rev (the rev you read) to avoid overwriting concurrent edits; ' +
        'on STALE_REVISION re-read and retry. Setting status "done" requires an outcome.',
      inputSchema: {
        id: z.string(),
        agent,
        expected_rev: z.number().int().nonnegative().optional(),
        title: z.string().optional(),
        body: z.string().optional(),
        status: status.optional(),
        role: role.optional(),
        acceptance: z.string().optional(),
        outcome: z.string().optional(),
        depends_on: z.array(z.string()).optional(),
        note: z.string().optional().describe('Why you made this change; stored in the log.'),
      },
      annotations: { destructiveHint: false },
    },
    (a) =>
      run(() =>
        mutations.update(
          file,
          a.id,
          actorOf(a.agent),
          {
            title: a.title,
            body: a.body,
            status: a.status as never,
            role: a.role as never,
            acceptance: a.acceptance,
            outcome: a.outcome,
            dependsOn: a.depends_on,
          },
          a.expected_rev,
          a.note
        )
      )
  );

  server.registerTool(
    'spec_complete',
    {
      title: 'Complete card',
      description: 'Marks a card done with an outcome summary (what was delivered, where, and anything left open).',
      inputSchema: { id: z.string(), agent, outcome: z.string().min(1), expected_rev: z.number().int().nonnegative().optional() },
    },
    ({ id, agent: name, outcome, expected_rev }) => run(() => mutations.complete(file, id, actorOf(name), outcome, expected_rev))
  );

  server.registerTool(
    'spec_note',
    {
      title: 'Add note',
      description: 'Records a decision, finding or open question in a card log so later agents can see why.',
      inputSchema: { id: z.string(), agent, note: z.string().min(1) },
    },
    ({ id, agent: name, note }) => run(() => mutations.note(file, id, actorOf(name), note))
  );

  server.registerTool(
    'spec_add_cards',
    {
      title: 'Add cards',
      description:
        'Adds cards under a parent (or "root"). Use to decompose a card into sub-slices; ' +
        'depends_on may reference siblings created in the same call by their slug (lowercased, hyphenated title).',
      inputSchema: {
        parent_id: z.string(),
        agent,
        note: z.string().optional(),
        cards: z
          .array(
            z.object({
              title: z.string().min(1),
              body: z.string().optional(),
              role: role.optional(),
              status: status.optional(),
              acceptance: z.string().optional(),
              depends_on: z.array(z.string()).optional(),
            })
          )
          .min(1)
          .max(50),
      },
    },
    ({ parent_id, agent: name, note, cards }) =>
      run(() =>
        mutations.add(
          file,
          parent_id === 'root' ? null : parent_id,
          actorOf(name),
          cards.map((c) => ({
            title: c.title,
            body: c.body,
            role: c.role as never,
            status: c.status as never,
            acceptance: c.acceptance,
            dependsOn: c.depends_on,
          })),
          note
        )
      )
  );

  return server;
}

export async function runMcpServer(file: SpecFile) {
  if (!file.exists()) {
    console.error(`sakuban mcp: no spec at ${file.path}. Run "sakuban init" or set SAKUBAN_SPEC.`);
    process.exit(1);
  }
  const server = createSpecMcpServer(file);
  await server.connect(new StdioServerTransport());
}
