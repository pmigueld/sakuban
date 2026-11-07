// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SpecFile } from '../../../cli/fileStore';
import { listCards, mutations, newSpecMarkdown, sliceFor } from '../../../cli/commands';
import { createSpecMcpServer } from '../../../cli/mcp';
import { SpecError } from '../../lib/specOps';

let dir: string;
let file: SpecFile;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sakuban-cli-'));
  file = new SpecFile(join(dir, 'SPEC.md'));
  writeFileSync(file.path, newSpecMarkdown('Test Spec', 'Shared brief.'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('SpecFile', () => {
  it('serializes concurrent claims so every card is claimed exactly once', async () => {
    const tasks = Array.from({ length: 6 }, (_, i) => ({ title: `Task ${i + 1}`, status: 'ready' as const }));
    await mutations.add(file, null, 'setup', tasks);

    const results = await Promise.all(
      Array.from({ length: 9 }, (_, i) => mutations.claimNext(file, `agent-${i}`))
    );
    const claimed = results.filter(Boolean).map((c) => c!.id);
    expect(claimed).toHaveLength(6);
    expect(new Set(claimed).size).toBe(6);
    expect(readdirSync(dir)).toEqual(['SPEC.md']); // no stray lock or temp files
  });

  it('breaks a stale lock left by a crashed process', async () => {
    writeFileSync(file.lockPath, '{}');
    const old = new Date(Date.now() - 60_000);
    const { utimesSync } = await import('node:fs');
    utimesSync(file.lockPath, old, old);
    const added = await mutations.add(file, null, 'agent', [{ title: 'After crash' }]);
    expect(added[0].id).toBe('after-crash');
  });

  it('does not rewrite the file when an operation changes nothing', async () => {
    const before = file.readText();
    await file.mutate((doc) => ({ doc, result: null }));
    expect(file.readText()).toBe(before);
  });

  it('releases expired claims before applying a mutation', async () => {
    await mutations.add(file, null, 'setup', [{ title: 'Job', status: 'ready' }]);
    await mutations.claim(file, 'job', 'agent-a', 1);
    // Rewrite the claim so it expired in the past.
    writeFileSync(file.path, file.readText().replace(/claim-until="[^"]+"/, 'claim-until="2000-01-01T00:00:00.000Z"'));
    const card = await mutations.claim(file, 'job', 'agent-b');
    expect(card.owner).toBe('agent-b');
    expect(card.log?.some((e) => e.action === 'claim by agent-a expired')).toBe(true);
  });
});

describe('commands', () => {
  it('rejects edits to a card claimed by someone else', async () => {
    await mutations.add(file, null, 'setup', [{ title: 'Job', status: 'ready' }]);
    await mutations.claim(file, 'job', 'agent-a');
    await expect(mutations.update(file, 'job', 'agent-b', { body: 'mine' })).rejects.toMatchObject({
      code: 'CLAIMED_BY_OTHER',
    });
    await expect(mutations.update(file, 'job', 'agent-b', { body: 'override' }, undefined, 'human override', true)).resolves.toMatchObject({
      body: 'override',
    });
  });

  it('lists subtrees and produces slices with the brief', async () => {
    await mutations.add(file, null, 'setup', [{ title: 'Area', status: 'ready' }]);
    await mutations.add(file, 'area', 'setup', [{ title: 'Leaf', status: 'ready' }]);
    const doc = file.read().doc;
    expect(listCards(doc, { under: 'area' }).map((r) => [r.id, r.depth])).toEqual([
      ['area', 0],
      ['leaf', 1],
    ]);
    expect(listCards(doc, { workable: true }).map((r) => r.id)).toEqual(['leaf']);
    expect(sliceFor(doc, 'leaf', 'markdown')).toContain('# Document Brief\nShared brief.');
    expect(() => sliceFor(doc, 'missing', 'xml')).toThrow(SpecError);
  });
});

describe('MCP server', () => {
  it('exposes the workflow as tools and attributes work to the client', async () => {
    const server = createSpecMcpServer(file);
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const text = async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: result.content[0].text, isError: !!result.isError };
    };

    await text('spec_add_cards', { parent_id: 'root', cards: [{ title: 'Build', status: 'ready' }] });
    const next = JSON.parse((await text('spec_next', {})).text);
    expect(next.card).toMatchObject({ id: 'build', owner: 'test-agent' });
    expect(next.slice).toContain('# Target Execution Slice');

    const stale = await text('spec_update', { id: 'build', body: 'x', expected_rev: 0 });
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(/^STALE_REVISION/);

    const done = await text('spec_complete', { id: 'build', outcome: 'Built it.' });
    expect(JSON.parse(done.text).status).toBe('done');
    await client.close();
  });
});
