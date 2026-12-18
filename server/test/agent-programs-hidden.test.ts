import { describe, expect, it } from 'bun:test';
import { findExecutable, listAgents } from '../agents.ts';
import { makeWorkspace } from './helpers.ts';

describe('the server tests run with no agent program on the path', () => {
  it('finds no claude, codex, opencode, pi or sbx, so no test can start one that is signed in', () => {
    for (const program of ['claude', 'codex', 'opencode', 'pi', 'sbx']) expect(findExecutable(program)).toBeNull();
  });

  it('still finds the programs the tests need', () => {
    for (const program of ['bun', 'git', 'sh']) expect(findExecutable(program)).not.toBeNull();
  });

  it('lists every built-in agent as not installed, as on a machine without them', async () => {
    const ws = makeWorkspace();
    try {
      const agents = await listAgents(ws.ctx);
      const builtIn = agents.filter((agent) => ['claude', 'opencode', 'pi', 'codex'].includes(agent.id));
      expect(builtIn.length).toBeGreaterThan(0);
      for (const agent of builtIn) expect(agent.available).toBe(false);
    } finally {
      ws.cleanup();
    }
  });
});
