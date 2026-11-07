// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Git } from '../../lib/studio/git';
import { markdownToTree, treeToMarkdown } from '../../lib/markdownEngine';
import {
  StudioDeps,
  acceptProposal,
  discardSession,
  loadChanges,
  mergeSession,
  parseClaudeCodeLine,
  runClaude,
  runCommand,
  startSession,
} from '../../lib/studio/session';
import { SessionStore } from '../../lib/studio/store';
import { StudioSession } from '../../lib/studio/types';
import { DocumentState } from '../../types';
import { createNodeStudioHost } from '../support/nodeStudioHost';
import { scriptedClient, text, toolUse } from '../support/scriptedClaude';

const SPEC = `---
title: "Calculator"
mode: "agentic"
---

A tiny calculator library.

# Math <!-- card:id="math" status="ready" role="spec" -->
Arithmetic helpers.

## Add numbers <!-- card:id="add" status="ready" role="task" -->
Implement \`add(a, b)\` in src/math.ts.

<!-- card:acceptance -->
- [ ] add(2, 3) === 5
<!-- /card:acceptance -->
`;

const host = createNodeStudioHost();
const git = new Git(host);
let repo: string;
let specPath: string;
let doc: DocumentState;
let labels: string[];
let deps: StudioDeps;

beforeEach(async () => {
  repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'sakuban-studio-'))), 'calc');
  specPath = join(repo, 'SPEC.md');
  await host.writeFile(repo, 'SPEC.md', SPEC);
  await host.writeFile(repo, 'src/math.ts', 'export function add(a: number, b: number) {\n  return 0;\n}\n');
  await git.initRepo(repo);
  doc = markdownToTree(SPEC);
  labels = [];
  deps = {
    host,
    git,
    specPath,
    getDoc: () => doc,
    applyDoc: (next, label) => {
      doc = next;
      labels.push(label);
    },
  };
});

function holder(session: StudioSession) {
  const box = { session };
  return {
    box,
    update: (fn: (s: StudioSession) => StudioSession) => {
      box.session = fn(box.session);
    },
  };
}

describe('agent studio session', () => {
  it('runs the built-in agent in a worktree, then merges its work and applies its proposal', async () => {
    const session = await startSession(deps, 'add', { kind: 'claude', model: 'claude-opus-5-5', effort: 'high' });
    expect(session.branch).toBe('sakuban/add');
    expect(doc.cards.add.log?.at(-1)?.note).toContain('sakuban/add');

    const requests: any[] = [];
    const approvals: string[] = [];
    const client = scriptedClient(
      [
        [text('Looking at the code.'), toolUse('t1', 'list_files', {}), toolUse('t2', 'read_file', { path: 'src/math.ts' })],
        [
          toolUse('t3', 'edit_file', { path: 'src/math.ts', old_text: 'return 0;', new_text: 'return a + b;' }),
          toolUse('t4', 'write_file', { path: 'SPEC.md', content: 'hijacked' }),
          toolUse('t5', 'run_command', { command: 'grep -c "a + b" src/math.ts' }),
          toolUse('t6', 'propose_spec_change', {
            action: 'complete_card',
            card_id: 'add',
            outcome: 'add() in src/math.ts returns a + b; checked with grep.',
            rationale: 'Acceptance met',
          }),
        ],
        [text('Implemented add() in src/math.ts.')],
      ],
      requests
    );
    const h = holder(session);
    await runClaude(deps, session, '', 'test-key', {
      update: h.update,
      approveCommand: async (c) => {
        approvals.push(c);
        return true;
      },
      signal: new AbortController().signal,
    }, client);

    const s = h.box.session;
    expect(s.status).toBe('review');
    // The first request carries the context slice; the loop sends tool results back.
    expect(requests[0].messages[0].content).toContain('<context_slice>');
    expect(requests[0].messages[0].content).toContain('add(2, 3) === 5');
    expect(requests[0].thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(requests[0].fallbacks).toBe('default');
    expect(requests[1].messages.at(-1).content.map((r: any) => r.tool_use_id)).toEqual(['t1', 't2']);
    expect(requests[1].messages.at(-1).content[1].content).toContain('return 0;');
    const results = requests[2].messages.at(-1).content;
    expect(results[1]).toMatchObject({ is_error: true });
    expect(results[1].content).toContain('live spec');
    expect(results[2].content).toContain('exit code 0');
    expect(approvals).toEqual(['grep -c "a + b" src/math.ts']);

    expect(s.transcript.some((t) => t.kind === 'agent' && t.text.includes('Implemented add()'))).toBe(true);
    expect(s.transcript.filter((t) => t.kind === 'tool')).toHaveLength(6);
    expect(s.usage.inputTokens).toBe(3000);
    expect(s.usage.costUsd).toBeGreaterThan(0);
    expect(s.apiMessages.length).toBe(6);
    // The claim was taken for the run and released afterwards.
    expect(labels).toContain('Agent claims card');
    expect(doc.cards.add.owner).toBeUndefined();
    // Its changes wait for review, so the card stays in progress rather than open to other agents.
    expect(doc.cards.add.status).toBe('in-progress');

    const changes = await loadChanges(deps, s);
    expect(changes.map((c) => c.path)).toEqual(['src/math.ts']);
    expect(readFileSync(join(repo, 'src/math.ts'), 'utf8')).toContain('return 0;');

    expect(s.proposals).toHaveLength(1);
    expect(acceptProposal(deps, s, s.proposals[0])).toBeNull();
    expect(doc.cards.add.status).toBe('done');
    expect(doc.cards.add.outcome).toContain('a + b');

    // The live spec changes in the main checkout (as the app would save it) don't block the merge.
    writeFileSync(specPath, treeToMarkdown(doc));
    const merged = await mergeSession(deps, s, { removeWorktree: true });
    expect(merged.ok).toBe(true);
    expect(readFileSync(join(repo, 'src/math.ts'), 'utf8')).toContain('return a + b;');
    expect(readFileSync(specPath, 'utf8')).toContain('status="done"');
    expect(doc.cards.add.log?.at(-1)?.note).toMatch(/^Merged sakuban\/add \(1 commit\) as [0-9a-f]{7}$/);
    const log = (await host.run('git', ['log', '-1', '--format=%B', 'HEAD^2'], repo)).stdout;
    expect(log).toContain('Sakuban-Card: add');
  });

  it('runs an external agent command with the slice on stdin', async () => {
    const script = 'cat > prompt.txt; echo "export const ok = true;" > src/ok.ts; echo "working"; echo "oops" >&2';
    const session = await startSession(deps, 'add', { kind: 'command', preset: 'custom', program: 'sh', args: ['-c', script] });
    const h = holder(session);
    await runCommand(deps, session, 'Keep it short.', { update: h.update, approveCommand: async () => true, signal: new AbortController().signal });
    const s = h.box.session;
    expect(s.status).toBe('review');
    const output = s.transcript.filter((t) => t.kind === 'output').map((t) => t.text).join('\n');
    expect(output).toContain('working');
    expect(output).toContain('oops');
    expect(s.transcript.at(-1)?.text).toBe('The agent finished.');
    const prompt = readFileSync(join(s.worktreePath, 'prompt.txt'), 'utf8');
    expect(prompt).toContain('Keep it short.');
    expect(prompt).toContain('Do not edit SPEC.md');
    expect((await loadChanges(deps, s)).map((c) => c.path).sort()).toEqual(['prompt.txt', 'src/ok.ts']);

    expect(doc.cards.add.status).toBe('in-progress');
    await discardSession(deps, s, true);
    expect(await git.branchExists(repo, 'sakuban/add')).toBe(false);
    expect(doc.cards.add.status).toBe('ready');
  });

  it('reverts spec edits made in the branch before merging', async () => {
    const session = await startSession(deps, 'add', { kind: 'command', preset: 'custom', program: 'sh', args: ['-c', 'echo junk >> SPEC.md; echo x > src/x.ts'] });
    const h = holder(session);
    await runCommand(deps, session, '', { update: h.update, approveCommand: async () => true, signal: new AbortController().signal });
    const merged = await mergeSession(deps, h.box.session, { removeWorktree: false });
    expect(merged).toMatchObject({ ok: true, revertedSpec: true });
    expect(readFileSync(specPath, 'utf8')).not.toContain('junk');
  });

  it('parses Claude Code stream-json output', () => {
    const assistant = parseClaudeCodeLine(
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } }] } })
    );
    expect(assistant?.items.map((i) => i.kind)).toEqual(['agent', 'tool']);
    const result = parseClaudeCodeLine(JSON.stringify({ type: 'result', total_cost_usd: 0.02, usage: { input_tokens: 5, output_tokens: 7 } }));
    expect(result?.usage).toMatchObject({ inputTokens: 5, outputTokens: 7, costUsd: 0.02 });
    expect(parseClaudeCodeLine('not json')).toBeNull();
  });

  it('stores sessions beside the spec, ignored by git', async () => {
    const session = await startSession(deps, 'add', { kind: 'claude', model: 'claude-haiku-5-5', effort: 'low' });
    const store = new SessionStore(host, repo);
    await store.save({ ...session, status: 'working' });
    expect((await store.load('add'))?.status).toBe('review');
    expect((await store.list()).map((s) => s.cardId)).toEqual(['add']);
    expect((await host.run('git', ['status', '--porcelain'], repo)).stdout).toBe('');
  });
});
