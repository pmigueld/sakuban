import { describe, it, expect, beforeEach } from 'vitest';
import React, { useCallback, useRef, useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentStudio } from '../../features/studio/AgentStudio';
import { useStudio } from '../../features/studio/useStudio';
import { setAnthropicApiKey } from '../../features/agentic/providers';
import { Git } from '../../lib/studio/git';
import { markdownToTree } from '../../lib/markdownEngine';
import { DocumentState } from '../../types';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createNodeStudioHost } from '../support/nodeStudioHost';
import { scriptedClient, text, toolUse } from '../support/scriptedClaude';

/**
 * The agent studio UI end to end: real git repository and worktree (through Node), a scripted
 * Claude, and the real panel driven by clicks.
 */

const SPEC = `---
title: "Calculator"
---

# Add numbers <!-- card:id="add" status="ready" role="task" -->
Implement \`add(a, b)\` in src/math.ts.
`;

const host = createNodeStudioHost();
let repo: string;
let latestDoc: DocumentState;

function Harness({ specPath }: { specPath: string }) {
  const [doc, setDoc] = useState(() => markdownToTree(SPEC));
  const docRef = useRef(doc);
  latestDoc = docRef.current;
  const getDoc = useCallback(() => docRef.current, []);
  const applyDoc = useCallback((next: DocumentState) => {
    docRef.current = next;
    latestDoc = next;
    setDoc(next);
  }, []);
  const makeClient = useCallback(
    () =>
      scriptedClient(
        [
          [text('Reading the file.'), toolUse('a', 'read_file', { path: 'src/math.ts' })],
          [
            toolUse('b', 'edit_file', { path: 'src/math.ts', old_text: 'return 0;', new_text: 'return a + b;' }),
            toolUse('c', 'run_command', { command: 'grep -c "a + b" src/math.ts' }),
            toolUse('d', 'propose_spec_change', { action: 'complete_card', card_id: 'add', outcome: 'add() returns a + b.', rationale: 'Acceptance met' }),
          ],
          [text('Implemented **add()** in src/math.ts.')],
        ],
        []
      ),
    []
  );
  const studio = useStudio({ specPath, getDoc, applyDoc, onError: (m) => console.error(m), host, makeClient });
  return (
    <TooltipProvider>
      <AgentStudio
        card={doc.cards.add}
        doc={doc}
        studio={studio}
        onSelectCard={() => {}}
        onOpenSettings={() => {}}
        confirm={async () => true}
        notify={() => {}}
      />
    </TooltipProvider>
  );
}

beforeEach(async () => {
  repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'sakuban-ui-'))), 'calc');
  await host.writeFile(repo, 'SPEC.md', SPEC);
  await host.writeFile(repo, 'src/math.ts', 'export function add(a: number, b: number) {\n  return 0;\n}\n');
  await new Git(host).initRepo(repo);
  localStorage.clear();
  setAnthropicApiKey('test-key');
});

describe('agent studio UI', () => {
  it('starts an agent, approves its command, reviews the diff, applies its proposal and merges', async () => {
    const user = userEvent.setup();
    render(<Harness specPath={join(repo, 'SPEC.md')} />);

    await screen.findByText('Hand this card to an agent');
    await user.type(screen.getByPlaceholderText(/Anything the agent should know/), 'Keep it simple.');
    await user.click(screen.getByRole('button', { name: /Start agent/ }));

    // The agent stops at the command and waits for approval.
    await screen.findByText('The agent wants to run a command', {}, { timeout: 5000 });
    expect(screen.getByText('grep -c "a + b" src/math.ts')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Run$/ }));

    await screen.findByText('Ready for review', {}, { timeout: 5000 });
    expect(screen.getByText('Keep it simple.')).toBeInTheDocument();
    expect(screen.getByText('Read src/math.ts')).toBeInTheDocument();
    expect(screen.getByText('Edited src/math.ts')).toBeInTheDocument();
    expect(screen.getByText(/Implemented/)).toBeInTheDocument();
    // The card was claimed during the run and released when it ended.
    expect(latestDoc.cards.add.owner).toBeUndefined();
    expect(latestDoc.cards.add.log?.map((e) => e.action)).toContain('claimed');

    await user.click(screen.getByRole('radio', { name: /Changes/ }));
    await screen.findByText('return a + b;');
    expect(screen.getAllByText('src/math.ts').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('radio', { name: /Spec/ }));
    const proposal = (await screen.findByText(/Mark “Add numbers” done/)).closest('div.rounded-lg') as HTMLElement;
    await user.click(within(proposal).getByRole('button', { name: /Apply/ }));
    expect(latestDoc.cards.add.status).toBe('done');
    expect(latestDoc.cards.add.outcome).toBe('add() returns a + b.');

    await user.click(screen.getByRole('radio', { name: /Changes/ }));
    await user.click(await screen.findByRole('button', { name: /Merge into/ }));
    await waitFor(() => expect(readFileSync(join(repo, 'src/math.ts'), 'utf8')).toContain('return a + b;'), { timeout: 5000 });
    expect((await screen.findAllByText('Merged')).length).toBe(2);
  }, 20000);
});
