import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, RunsAvailability, SpecFileData } from '../../core';
import { hashText } from '../../core';

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  runs: vi.fn(),
  agents: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('../../api/client', async (original) => {
  const real = await original<typeof import('../../api/client')>();
  return {
    ...real,
    api: { ...real.api, workspace: mocks.workspace, runs: mocks.runs, agents: mocks.agents },
    subscribeToServer: mocks.subscribe,
  };
});

import { loadRunsAndAgents, loadWorkspace, resetSession } from '../../store/actions';
import { RunsTab } from '../../features/margin/RunsTab';
import { getState, resetState, setFiles, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const SPEC = ['# Engine', '', '## Runs <!-- section:id="runs" -->', '', 'A run is one model.', ''].join('\n');
const REF = '01-engine#runs';

const agent = (id: string, label: string): AgentInfo => ({
  id,
  label,
  available: true,
  version: '1.0.0',
  reason: null,
  models: [{ id: 'model-a', label: 'model-a' }],
  efforts: [],
  defaultModel: null,
  isolation: 'off',
  isolationModes: ['off'],
  billingNote: null,
});

function snapshot(agents: AgentInfo[]) {
  return { name: 'ws', root: '/ws', specDir: 'spec', files: getState().files, git: null, runs: { available: true, reason: null }, runMode: 'execute' as const, agents };
}

beforeEach(() => {
  localStorage.clear();
  resetSession();
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' }, runMode: 'execute' });
  setFiles([file('01-engine.md', SPEC)]);
  mocks.runs.mockResolvedValue([]);
  mocks.subscribe.mockReturnValue(() => {});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('four faults between a new card and its first run (9ad3b30)', () => {
  it('is a state of the session with its reason, not “Looking for agents…” for ever', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z .:-]{3,60}$/), async (reason) => {
        resetSession();
        mocks.workspace.mockResolvedValueOnce({ ...snapshot([]), agents: undefined });
        mocks.agents.mockRejectedValueOnce(new Error(reason));
        await loadWorkspace();
        expect(getState().agentDiscovery).toEqual({ status: 'failed', reason });
      }),
      { numRuns: 3 }
    );
  });

  it('distinguishes an empty agent list from a failed lookup', async () => {
    resetSession();
    mocks.workspace.mockResolvedValueOnce({ ...snapshot([]), agents: undefined });
    mocks.agents.mockResolvedValueOnce([]);
    await loadWorkspace();
    expect(getState().agentDiscovery).toEqual({ status: 'empty' });
  });
});

describe('read the repository when it changes, and keep found agents on screen (8cf1ac6)', () => {
  it('keeps the agents already found when a later lookup fails in the background', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.stringMatching(/^[a-z]{3,8}$/), { minLength: 1, maxLength: 3 }), fc.stringMatching(/^[a-z][a-z .:-]{3,50}$/), async (ids, reason) => {
        resetSession();
        const found = ids.map((id, i) => agent(id, `Agent ${i}`));
        mocks.workspace.mockResolvedValueOnce({ ...snapshot([]), agents: undefined });
        mocks.agents.mockResolvedValueOnce(found);
        await loadWorkspace();
        expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: found });
        mocks.agents.mockRejectedValueOnce(new Error(reason));
        await loadRunsAndAgents();
        expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: found });
      }),
      { numRuns: 3 }
    );
  });
});

describe('read the repository when it changes, and keep found agents on screen (8cf1ac6)', () => {
  it('offers History to make a first checkpoint only when a missing first commit is what blocks runs', () => {
    const blockers: NonNullable<RunsAvailability['blocker']>[] = ['no-commits', 'no-repository', 'operation', 'other-server', 'read-only'];
    fc.assert(
      fc.property(fc.constantFrom(...blockers), fc.integer({ min: 0, max: 2 }), (blocker, dirty) => {
        setState({
          agentDiscovery: { status: 'ready', agents: [agent('claude', 'Claude Code')] },
          runsAvailable: { available: false, reason: 'Runs cannot start yet.', blocker },
          git: { head: null, branch: 'main', dirtySpecFiles: Array.from({ length: dirty }, (_, i) => `0${i + 1}.md`) },
        });
        const view = render(<RunsTab section={getState().spec.sectionByRef.get(REF)!} readOnly={false} />);
        const button = view.queryByRole('button', { name: 'Open History to make a checkpoint' });
        expect(Boolean(button)).toBe(blocker === 'no-commits' && dirty > 0);
        view.unmount();
      }),
      { numRuns: 10 }
    );
  });
});
