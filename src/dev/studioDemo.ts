/**
 * Dev-only: `?mock-tauri&studio-demo` replaces the agent studio's backend with scripted data
 * so its UI can be designed and reviewed in a browser. Nothing here runs processes; the real
 * studio is covered by tests against real git repositories (studioSession / agentStudioUi).
 */
import { CardNode } from '../types';
import { FileChange, parseChanges } from '../lib/studio/git';
import { item, newId } from '../lib/studio/session';
import { EMPTY_USAGE, StudioSession, TranscriptItem } from '../lib/studio/types';
import type { PendingApproval, StudioApi } from '../features/studio/useStudio';

const PATCH = `diff --git a/src/lib/search.ts b/src/lib/search.ts
index 3f2a1c4..9b7e2d0 100644
--- a/src/lib/search.ts
+++ b/src/lib/search.ts
@@ -88,9 +88,15 @@ export function searchDocument(doc: DocumentState, query: string, limit = 50) {
   const parsed = parseQuery(query);
-  if (parsed.terms.length === 0) return [];
+  if (!parsed.terms.length && !parsed.ids && !parsed.sections) return [];
   const numbers = cardNumbers(doc.cards);
   const results: SearchResult[] = [];
   for (const card of orderedCards(doc)) {
+    const number = numbers[card.id] ?? '';
+    if (parsed.ids && !parsed.ids.every((id) => card.id.toLowerCase() === id)) continue;
+    if (parsed.sections && !parsed.sections.every((sec) => number === sec || number.startsWith(\`\${sec}.\`))) continue;
+
     const fields = fieldsOf(card).map(([field, text]) => [field, text, text.toLowerCase()] as const);
     let score = 0;
diff --git a/src/test/features/search.test.ts b/src/test/features/search.test.ts
new file mode 100644
index 0000000..c0ffee1
--- /dev/null
+++ b/src/test/features/search.test.ts
@@ -0,0 +1,8 @@
+import { describe, it, expect } from 'vitest';
+import { searchDocument } from '../../lib/search';
+
+describe('outline numbers', () => {
+  it('finds a card and its descendants by number', () => {
+    expect(ids('1.1')).toEqual(['tokens']);
+  });
+});
`;
const NUMSTAT = 'src/lib/search.ts\0'.replace(/^/, '7\t1\t') + '8\t0\tsrc/test/features/search.test.ts\0';

function demoTranscript(card: CardNode): TranscriptItem[] {
  return [
    item('system', `Worktree ready on branch \`sakuban/${card.id}\`, starting from main at 85e3620. Uncommitted changes in your main checkout are not included.`),
    item('user', 'Keep the public API unchanged.'),
    item('thinking', 'The card asks for outline numbers in search. Start with the search module and its tests.'),
    item('agent', `I’ll start by reading the search module and how results are ranked.`),
    { ...item('tool', ''), tool: { name: 'read_file', input: { path: 'src/lib/search.ts' }, result: '    1\timport { CARD_ROLES …' } },
    { ...item('tool', ''), tool: { name: 'search', input: { pattern: 'cardNumbers' }, result: 'src/lib/specOps.ts:116:export function cardNumbers(' } },
    { ...item('tool', ''), tool: { name: 'edit_file', input: { path: 'src/lib/search.ts' }, result: 'Edited src/lib/search.ts.' } },
    { ...item('tool', ''), tool: { name: 'write_file', input: { path: 'src/test/features/search.test.ts' }, result: 'Wrote src/test/features/search.test.ts (8 lines).' } },
    { ...item('tool', ''), tool: { name: 'run_command', input: { command: 'bun run test search' }, result: 'exit code 0\n--- stdout ---\n Tests  8 passed (8)' } },
    {
      ...item('tool', ''),
      tool: { name: 'propose_spec_change', input: { action: 'complete_card', card_id: card.id }, result: 'Proposal recorded.' },
    },
    item(
      'agent',
      `Search now understands outline numbers (\`2.1\`) and exact ids (\`#card-id\`).\n\n- **Changed:** \`src/lib/search.ts\` parses both before text terms\n- **Added:** \`src/test/features/search.test.ts\`\n- **Verified:** \`bun run test search\` passes (8 tests)\n\nI proposed marking the card done.`
    ),
  ];
}

export function createStudioDemo(): StudioApi {
  const sessions = new Map<string, StudioSession>();
  let approvals: PendingApproval[] = [];
  let listeners: Array<() => void> = [];
  const changed = () => listeners.forEach((l) => l());
  const changes: FileChange[] = parseChanges(NUMSTAT, PATCH);

  const make = (card: CardNode, status: StudioSession['status']): StudioSession => ({
    version: 1,
    cardId: card.id,
    cardTitle: card.title,
    repoRoot: '/Users/demo/projects/sakuban',
    baseBranch: 'main',
    baseCommit: '85e3620',
    branch: `sakuban/${card.id}`,
    worktreePath: `/Users/demo/projects/.sakuban-worktrees/sakuban/${card.id}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status,
    agent: { kind: 'claude', model: 'claude-opus-5-5', effort: 'high' },
    agentName: `claude:${card.id}`,
    transcript: demoTranscript(card),
    apiMessages: [],
    proposals: [
      {
        id: newId('proposal'),
        action: 'complete_card',
        cardId: card.id,
        outcome: 'Outline numbers and `#id` work in the palette, sidebar, CLI and MCP search; covered by `search.test.ts`.',
        rationale: 'The acceptance criteria are met and the tests pass.',
        state: 'pending',
      },
      {
        id: newId('proposal'),
        action: 'add_note',
        cardId: card.id,
        note: 'Section numbers are computed per query; cache them if documents grow past a few thousand cards.',
        rationale: 'A performance limit worth recording for later.',
        state: 'pending',
      },
    ],
    usage: { ...EMPTY_USAGE, inputTokens: 18_400, cacheReadTokens: 96_000, outputTokens: 4_200, costUsd: 0.21 },
  });

  const api: StudioApi & { subscribe: (l: () => void) => () => void; seed: (card: CardNode) => void } = {
    repo: { kind: 'ready', repo: { root: '/Users/demo/projects/sakuban', branch: 'main', head: '85e3620' } },
    summaries: {},
    session: (id) => sessions.get(id) ?? null,
    isRunning: () => false,
    get approvals() {
      return approvals;
    },
    autoApprove: new Set(),
    setAutoApprove: () => {},
    loadSession: async () => {},
    initRepository: async () => {},
    start: async (cardId, agent) => {
      const s = sessions.get(cardId);
      if (s) sessions.set(cardId, { ...s, agent, status: 'review' });
      changed();
    },
    send: async (cardId, message) => {
      const s = sessions.get(cardId);
      if (!s) return;
      sessions.set(cardId, { ...s, transcript: [...s.transcript, item('user', message), item('agent', 'Done. I also updated the snippet tests.')] });
      changed();
    },
    stop: () => {},
    changes: async () => changes,
    discardFile: async () => {},
    merge: async (cardId) => {
      const s = sessions.get(cardId);
      if (s) sessions.set(cardId, { ...s, status: 'merged', mergedCommit: '4be91d2a' });
      changed();
      return { ok: true, message: 'Merged as 4be91d2' };
    },
    close: async (cardId) => {
      sessions.delete(cardId);
      changed();
    },
    setProposalState: (cardId, proposalId, state) => {
      const s = sessions.get(cardId);
      if (s) sessions.set(cardId, { ...s, proposals: s.proposals.map((p) => (p.id === proposalId ? { ...p, state } : p)) });
      changed();
      return null;
    },
    reveal: async () => {},
    subscribe: (l) => {
      listeners.push(l);
      return () => (listeners = listeners.filter((x) => x !== l));
    },
    seed: (card) => {
      if (sessions.has(card.id)) return;
      sessions.set(card.id, make(card, 'review'));
      approvals = [
        {
          id: 'demo-approval',
          cardId: card.id,
          command: 'bun run test search',
          resolve: () => {
            approvals = [];
            changed();
          },
        },
      ];
      api.summaries = { ...api.summaries, [card.id]: { cardId: card.id, status: 'review', branch: `sakuban/${card.id}`, updatedAt: new Date().toISOString() } };
      changed();
    },
  };
  return api;
}
