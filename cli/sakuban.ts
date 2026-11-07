#!/usr/bin/env bun
/**
 * sakuban — work on a living spec from the terminal or from an agent.
 *
 * The spec is a Markdown file (default ./SPEC.md, or $SAKUBAN_SPEC, or --file).
 * Identify yourself with --as <name> or $SAKUBAN_AGENT so claims and logs are attributed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { CardPatch, SpecError, findDependencyCycles } from '../src/lib/specOps';
import { parseSpecMarkdown, treeToMarkdown } from '../src/lib/markdownEngine';
import { SpecFile, resolveSpecPath } from './fileStore';
import { searchDocument } from '../src/lib/search';
import {
  cardDetail,
  formatListing,
  formatProgress,
  listCards,
  mutations,
  newSpecMarkdown,
  parseRole,
  parseStatus,
  progress,
  sliceFor,
} from './commands';


const HELP = `sakuban — living spec documents for humans and agents

Usage: sakuban <command> [args] [--file SPEC.md] [--as agent-name] [--json]

Reading
  status                         Progress summary and active claims
  list [--workable] [--status S] [--owner NAME] [--under ID]
                                 Card tree (or filtered list)
  show <id>                      One card with metadata, acceptance, outcome and log
  slice <id|all> [--format markdown|xml] [--budget TOKENS] [--links 1|2] [--siblings] [--children]
                                 Compiled context slice to hand to an agent
  search <query...>              Full-text search (titles, bodies, acceptance, outcomes, notes);
                                 supports "phrases", status:S, role:R, owner:NAME
  validate                       Check parse warnings, dependencies and round-trip safety

Working a slice
  next [--claim] [--under ID] [--ttl MIN]
                                 First workable card; with --claim, claim it and print its slice
  claim <id> [--ttl MIN]         Claim a card (default 30 min lease, re-run to renew)
  release <id> [--status S] [--note TEXT]
  update <id> [--title T] [--body TEXT|-] [--body-file F] [--status S] [--role R]
              [--acceptance TEXT] [--depends a,b] [--rev N] [--note TEXT] [--force]
  done <id> --outcome TEXT [--rev N]
                                 Mark done with a required outcome summary
  note <id> <text...>            Record a decision, finding or question in the card log
  add <parent-id|root> --title T [--body TEXT] [--role R] [--acceptance TEXT] [--depends a,b]
                                 Add a card (e.g. propose a sub-task)

Setup
  init [--title T] [--brief TEXT]
                                 Create a new spec file
  mcp                            Run the MCP server on stdio (for agent clients)

Environment: SAKUBAN_SPEC (spec path), SAKUBAN_AGENT (actor name)
`;

const OPTIONS = {
  file: { type: 'string', short: 'f' },
  as: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  workable: { type: 'boolean' },
  status: { type: 'string' },
  owner: { type: 'string' },
  under: { type: 'string' },
  format: { type: 'string' },
  budget: { type: 'string' },
  links: { type: 'string' },
  siblings: { type: 'boolean' },
  children: { type: 'boolean' },
  claim: { type: 'boolean' },
  ttl: { type: 'string' },
  title: { type: 'string' },
  body: { type: 'string' },
  'body-file': { type: 'string' },
  role: { type: 'string' },
  acceptance: { type: 'string' },
  depends: { type: 'string' },
  rev: { type: 'string' },
  note: { type: 'string' },
  outcome: { type: 'string' },
  force: { type: 'boolean' },
  brief: { type: 'string' },
} as const;

// node:util parseArgs rejects option values that start with "-" (e.g. "- [ ] checklist").
// Join "--opt value" into "--opt=value" for string options so any value is accepted.
function normalizeArgv(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg.startsWith('--') ? arg.slice(2) : '';
    const opt = (OPTIONS as Record<string, { type: string }>)[name];
    if (opt?.type === 'string' && i + 1 < argv.length && !arg.includes('=')) {
      out.push(`${arg}=${argv[++i]}`);
    } else {
      out.push(arg);
    }
  }
  return out;
}

const { values: flags, positionals } = parseArgs({
  args: normalizeArgv(process.argv.slice(2)),
  allowPositionals: true,
  options: OPTIONS,
});

const [command, ...args] = positionals;
const actor = flags.as || process.env.SAKUBAN_AGENT || 'agent';
const asInt = (v: string | undefined, name: string) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new SpecError('INVALID', `--${name} must be a non-negative integer.`);
  return n;
};
const need = (v: string | undefined, what: string) => {
  if (!v) throw new SpecError('INVALID', `Missing ${what}. Run "sakuban --help".`);
  return v;
};
const deps = (v: string | undefined) =>
  v === undefined ? undefined : v.split(',').map((d) => d.trim()).filter(Boolean);

function print(data: unknown, text: () => string) {
  console.log(flags.json ? JSON.stringify(data, null, 2) : text());
}

function readBody(): string | undefined {
  if (flags['body-file']) return readFileSync(flags['body-file'], 'utf8');
  if (flags.body === '-') return readFileSync(0, 'utf8');
  return flags.body;
}

async function main() {
  if (!command || flags.help || command === 'help') {
    console.log(HELP);
    return;
  }

  const file = new SpecFile(resolveSpecPath(flags.file));

  if (command === 'mcp') {
    const { runMcpServer } = await import('./mcp');
    await runMcpServer(file);
    return;
  }

  if (command === 'init') {
    if (file.exists()) throw new SpecError('INVALID', `${file.path} already exists.`);
    writeFileSync(file.path, newSpecMarkdown(flags.title || 'Untitled Specification', flags.brief), { flag: 'wx' });
    console.log(`Created ${file.path}`);
    return;
  }

  if (!file.exists()) {
    throw new SpecError('NOT_FOUND', `No spec at ${file.path}. Use --file, set SAKUBAN_SPEC, or run "sakuban init".`);
  }

  switch (command) {
    case 'status': {
      const p = progress(file.read().doc);
      return print(p, () => formatProgress(p));
    }
    case 'list': {
      const rows = listCards(file.read().doc, {
        workable: flags.workable,
        status: parseStatus(flags.status),
        owner: flags.owner,
        under: flags.under,
      });
      return print(rows, () => formatListing(rows));
    }
    case 'show': {
      const card = cardDetail(file.read().doc, need(args[0], 'card id'));
      return print(card, () => formatCard(card));
    }
    case 'slice': {
      const id = need(args[0], 'card id (or "all")');
      const format = flags.format === 'xml' ? 'xml' : 'markdown';
      const text = sliceFor(file.read().doc, id, format, asInt(flags.budget, 'budget'), {
        linkDepth: flags.links === '2' ? 2 : 1,
        siblingBodies: !!flags.siblings,
        childBodies: !!flags.children,
      });
      return print({ id, format, slice: text }, () => text);
    }
    case 'next': {
      const ttl = asInt(flags.ttl, 'ttl');
      if (flags.claim) {
        const card = await mutations.claimNext(file, actor, ttl, flags.under);
        if (!card) return print(null, () => 'No workable cards right now.');
        const text = sliceFor(file.read().doc, card.id, flags.format === 'xml' ? 'xml' : 'markdown');
        return print({ card, slice: text }, () => `Claimed ${card.id} as ${actor} (rev ${card.rev}).\n\n${text}`);
      }
      const rows = listCards(file.read().doc, { workable: true, under: flags.under });
      return print(rows[0] ?? null, () => (rows[0] ? formatListing([rows[0]]) : 'No workable cards right now.'));
    }
    case 'claim': {
      const card = await mutations.claim(file, need(args[0], 'card id'), actor, asInt(flags.ttl, 'ttl'));
      return print(card, () => `Claimed ${card.id} as ${actor} until ${card.claimExpiresAt} (rev ${card.rev}).`);
    }
    case 'release': {
      const card = await mutations.release(file, need(args[0], 'card id'), actor, parseStatus(flags.status), flags.note);
      return print(card, () => `Released ${card.id} (${card.status}).`);
    }
    case 'update': {
      const patch: CardPatch = {
        title: flags.title,
        body: readBody(),
        status: parseStatus(flags.status),
        role: parseRole(flags.role),
        acceptance: flags.acceptance,
        outcome: flags.outcome,
        dependsOn: deps(flags.depends),
      };
      const card = await mutations.update(
        file,
        need(args[0], 'card id'),
        actor,
        patch,
        asInt(flags.rev, 'rev'),
        flags.note,
        flags.force
      );
      return print(card, () => `Updated ${card.id} (rev ${card.rev ?? 0}).`);
    }
    case 'done': {
      const card = await mutations.complete(file, need(args[0], 'card id'), actor, need(flags.outcome, '--outcome'), asInt(flags.rev, 'rev'));
      return print(card, () => `Completed ${card.id} (rev ${card.rev}).`);
    }
    case 'note': {
      const card = await mutations.note(file, need(args[0], 'card id'), actor, need(args.slice(1).join(' ') || flags.note, 'note text'));
      return print(card, () => `Noted on ${card.id}.`);
    }
    case 'add': {
      const parent = need(args[0], 'parent id (or "root")');
      const created = await mutations.add(
        file,
        parent === 'root' ? null : parent,
        actor,
        [
          {
            title: need(flags.title, '--title'),
            body: readBody(),
            role: parseRole(flags.role),
            acceptance: flags.acceptance,
            dependsOn: deps(flags.depends),
            status: parseStatus(flags.status),
          },
        ],
        flags.note
      );
      return print(created, () => created.map((c) => `Added ${c.id} under ${parent}.`).join('\n'));
    }
    case 'search': {
      const query = need(args.join(' '), 'search query');
      const results = searchDocument(file.read().doc, query, 50).map((r) => ({
        id: r.card.id,
        title: r.card.title,
        status: r.card.status,
        snippets: r.snippets.map((sn) => ({ field: sn.field, text: `${sn.before}${sn.match}${sn.after}` })),
      }));
      return print(results, () =>
        results.length === 0
          ? 'No matches.'
          : results
              .map((r) => [`${r.id}  [${r.status}]  ${r.title}`, ...r.snippets.filter((sn) => sn.field !== 'title').map((sn) => `    ${sn.field}: ${sn.text}`)].join('\n'))
              .join('\n')
      );
    }
    case 'validate': {
      const text = file.readText();
      const { doc, warnings } = parseSpecMarkdown(text);
      const cycles = findDependencyCycles(doc);
      const reparsed = treeToMarkdown(parseSpecMarkdown(treeToMarkdown(doc)).doc);
      const stable = reparsed === treeToMarkdown(doc);
      const problems = [
        ...warnings.map((w) => (w.line ? `line ${w.line}: ${w.message}` : w.message)),
        ...cycles.map((c) => `dependency cycle: ${c.join(' → ')}`),
        ...(stable ? [] : ['serializing this spec is not stable (please report this as a bug)']),
      ];
      print({ ok: problems.length === 0, cards: Object.keys(doc.cards).length, problems }, () =>
        problems.length ? problems.join('\n') : `OK — ${Object.keys(doc.cards).length} cards, no problems.`
      );
      if (problems.length) process.exitCode = 1;
      return;
    }
    default:
      throw new SpecError('INVALID', `Unknown command "${command}". Run "sakuban --help".`);
  }
}

function formatCard(card: ReturnType<typeof cardDetail>): string {
  const lines = [
    `${card.title}  [${card.id}]`,
    `status: ${card.status}${card.role ? `  role: ${card.role}` : ''}  rev: ${card.rev ?? 0}${card.updatedAt ? `  updated: ${card.updatedAt}` : ''}`,
  ];
  if (card.owner) lines.push(`claimed by: ${card.owner} until ${card.claimExpiresAt ?? 'released'}`);
  if (card.dependsOn?.length) lines.push(`depends on: ${card.dependsOn.join(', ')}${card.blockedBy.length ? `  (waiting on ${card.blockedBy.join(', ')})` : ''}`);
  lines.push('', card.body || '(empty)');
  if (card.acceptance) lines.push('', 'Acceptance:', card.acceptance);
  if (card.outcome) lines.push('', 'Outcome:', card.outcome);
  if (card.log?.length) {
    lines.push('', 'Log:');
    for (const e of card.log) lines.push(`  ${e.at}  ${e.actor}: ${e.action}${e.note ? ` — ${e.note}` : ''}`);
  }
  return lines.join('\n');
}

main().catch((e) => {
  const code = e instanceof SpecError ? e.code : 'ERROR';
  if (flags.json) console.error(JSON.stringify({ error: code, message: e.message }));
  else console.error(`sakuban: ${e.message}`);
  process.exitCode = e instanceof SpecError && e.code === 'STALE_REVISION' ? 3 : e instanceof SpecError && e.code === 'CLAIMED_BY_OTHER' ? 4 : 1;
});
