import { describe, it, expect } from 'vitest';
import {
  compileCardContextSlice,
  compileFullDocumentContextSlice,
  calculateBranchTokens,
} from '../../lib/contextCompiler';
import { CardNode, DocumentState } from '../../types';

describe('Context Slice Compiler Features', () => {
  const cards: Record<string, CardNode> = {
    'auth-root': {
      id: 'auth-root',
      title: 'Authentication Subsystem',
      body: 'High-level auth requirements and JWT security posture.',
      status: 'ready',
      role: 'context',
      parentId: null,
      order: 0,
      links: [],
    },
    'oauth-module': {
      id: 'oauth-module',
      title: 'OAuth2 Integration',
      body: 'Google Workspace integration [[#db-postgres|Postgres DB]].',
      status: 'in-progress',
      role: 'spec',
      parentId: 'auth-root',
      order: 0,
      links: ['db-postgres'],
    },
    'token-refresh': {
      id: 'token-refresh',
      title: 'Token Refresh Endpoint',
      body: 'Implements sliding window refresh token rotation.',
      status: 'ready',
      role: 'task',
      parentId: 'oauth-module',
      order: 0,
      links: [],
    },
    'db-postgres': {
      id: 'db-postgres',
      title: 'PostgreSQL Database',
      body: 'Relational schema for credentials and session tokens.',
      status: 'done',
      role: 'constraint',
      parentId: null,
      order: 1,
      links: [],
    },
  };

  describe('compileCardContextSlice', () => {
    it('compiles deterministic ancestor chain and target card', () => {
      const slice = compileCardContextSlice('token-refresh', cards);
      expect(slice).not.toBeNull();
      if (!slice) return;

      expect(slice.targetCard.id).toBe('token-refresh');
      expect(slice.ancestorChain.map((a) => a.id)).toEqual(['auth-root', 'oauth-module']);
    });

    it('collects explicit dependencies from the branch and excludes redundant self/ancestors', () => {
      const slice = compileCardContextSlice('token-refresh', cards);
      expect(slice).not.toBeNull();
      if (!slice) return;

      // oauth-module links to db-postgres
      expect(slice.explicitLinks.map((l) => l.id)).toEqual(['db-postgres']);
    });

    it('formats Markdown slice with ancestor lineage and target sections', () => {
      const slice = compileCardContextSlice('token-refresh', cards);
      expect(slice).not.toBeNull();
      if (!slice) return;

      expect(slice.markdownSlice).toContain('# Project Context: Ancestor Lineage for [Token Refresh Endpoint]');
      expect(slice.markdownSlice).toContain('Authentication Subsystem');
      expect(slice.markdownSlice).toContain('OAuth2 Integration');
      expect(slice.markdownSlice).toContain('# Target Execution Slice');
      expect(slice.markdownSlice).toContain('Token Refresh Endpoint');
    });

    it('generates well-formed XML context slice for LLM agent prompt injection', () => {
      const slice = compileCardContextSlice('token-refresh', cards);
      expect(slice).not.toBeNull();
      if (!slice) return;

      expect(slice.xmlSlice).toContain('<execution_slice id="token-refresh">');
      expect(slice.xmlSlice).toContain('<project_context>');
      expect(slice.xmlSlice).toContain('<ancestor depth="1" id="auth-root"');
      expect(slice.xmlSlice).toContain('<ancestor depth="2" id="oauth-module"');
      expect(slice.xmlSlice).toContain('<target_card id="token-refresh"');
      expect(slice.xmlSlice).toContain('<linked_references count="1">');
      expect(slice.xmlSlice).toContain('<reference id="db-postgres"');
      expect(slice.charCount).toBeGreaterThan(0);
      expect(slice.tokenEstimate).toBe(Math.ceil(slice.charCount / 4));
    });

    it('returns null when card ID does not exist', () => {
      const slice = compileCardContextSlice('non-existent-card', cards);
      expect(slice).toBeNull();
    });
  });

  describe('compileFullDocumentContextSlice', () => {
    it('compiles all cards with hierarchical dot section numbering', () => {
      const doc: DocumentState = {
        title: 'Full Platform Architecture',
        mode: 'agentic',
        cards,
      };

      const fullSlice = compileFullDocumentContextSlice(doc);
      expect(fullSlice.totalCards).toBe(4);
      expect(fullSlice.rootCards.map((r) => r.id)).toEqual(['auth-root', 'db-postgres']);

      // Check XML structure
      expect(fullSlice.xmlSlice).toContain('<execution_slice scope="full_document" total_cards="4">');
      expect(fullSlice.xmlSlice).toContain('<document_meta>');
      expect(fullSlice.xmlSlice).toContain('<title>Full Platform Architecture</title>');
      expect(fullSlice.xmlSlice).toContain('section="1.1.1"');
      expect(fullSlice.tokenEstimate).toBeGreaterThan(0);
    });
  });

  describe('calculateBranchTokens', () => {
    it('estimates token count for target card and all its ancestors', () => {
      const rootTokens = calculateBranchTokens('auth-root', cards);
      const leafTokens = calculateBranchTokens('token-refresh', cards);

      expect(rootTokens).toBeGreaterThan(0);
      expect(leafTokens).toBeGreaterThan(rootTokens);
    });
  });
});

describe('Collaboration-aware slices', () => {
  const c = (id: string, extra: Partial<CardNode> = {}): CardNode => ({
    id,
    title: id.toUpperCase(),
    body: `${id} body`,
    status: 'ready',
    parentId: null,
    order: 0,
    links: [],
    ...extra,
  });
  const cards: Record<string, CardNode> = {
    root: c('root'),
    'no-secrets': c('no-secrets', { role: 'constraint', order: 1, body: 'Never log tokens.' }),
    api: c('api', { parentId: 'root', order: 0, status: 'done', outcome: 'REST endpoints shipped.' }),
    ui: c('ui', {
      parentId: 'root',
      order: 1,
      dependsOn: ['api'],
      acceptance: '- [ ] renders list',
      owner: 'agent-7',
      claimExpiresAt: '2999-01-01T00:00:00.000Z',
      rev: 3,
    }),
    docs: c('docs', { parentId: 'root', order: 2, body: 'see [[#ui|UI]]', links: ['ui'] }),
    'ui-list': c('ui-list', { parentId: 'ui', status: 'draft' }),
  };

  it('includes brief, dependencies, constraints, awareness and acceptance', () => {
    const slice = compileCardContextSlice('ui', cards, { preamble: 'Build a todo app.' })!;
    expect(slice.dependencies.map((d) => d.id)).toEqual(['api']);
    expect(slice.constraints.map((d) => d.id)).toEqual(['no-secrets']);
    expect(slice.siblings.map((s) => s.id)).toEqual(['api', 'docs']);
    expect(slice.children.map((s) => s.id)).toEqual(['ui-list']);
    expect(slice.backlinks.map((s) => s.id)).toEqual(['docs']);

    expect(slice.markdownSlice).toContain('# Document Brief\nBuild a todo app.');
    expect(slice.markdownSlice).toContain('**Outcome:** REST endpoints shipped.');
    expect(slice.markdownSlice).toContain('Never log tokens.');
    expect(slice.markdownSlice).toContain('### Acceptance Criteria\n- [ ] renders list');
    expect(slice.markdownSlice).toContain('- Claimed by: agent-7');
    expect(slice.xmlSlice).toContain('<target_card id="ui" status="ready" rev="3" owner="agent-7" depends_on="api">');
    expect(slice.xmlSlice).toContain('<dependency id="api" status="done">');
    expect(slice.xmlSlice).toContain('<constraint id="no-secrets" status="ready" role="constraint">');
    expect(slice.xmlSlice).toContain('<card id="docs" status="ready">DOCS</card>');
    // Sibling bodies are never included, only titles/status.
    expect(slice.markdownSlice).not.toContain('docs body');
  });

  it('trims supporting bodies to fit a token budget, farthest context first', () => {
    const big = { ...cards, root: { ...cards.root, body: 'x'.repeat(5000) } };
    const full = compileCardContextSlice('ui', big)!;
    const budgeted = compileCardContextSlice('ui', big, { budgetTokens: 600 })!;
    expect(budgeted.truncated).toEqual(['root']);
    expect(budgeted.tokenEstimate).toBeLessThan(full.tokenEstimate);
    expect(budgeted.markdownSlice).toContain('trimmed to fit the token budget');
    expect(budgeted.markdownSlice).toContain('ui body');
  });
});

describe('slice options', () => {
  const c = (id: string, parentId: string | null, order: number, body = `${id} body`, links: string[] = []): CardNode => ({
    id,
    title: id,
    body,
    status: 'ready',
    parentId,
    order,
    links,
  });
  const cards: Record<string, CardNode> = {
    root: c('root', null, 0),
    target: c('target', 'root', 0, 'see [[#ref|ref]]', ['ref']),
    sib: c('sib', 'root', 1, 'sibling detail'),
    kid: c('kid', 'target', 0, 'child detail'),
    ref: c('ref', null, 1, 'ref body, see [[#far|far]]', ['far']),
    far: c('far', null, 2, 'far body'),
  };

  it('follows links a second hop when linkDepth is 2', () => {
    expect(compileCardContextSlice('target', cards)!.indirectLinks).toEqual([]);
    const slice = compileCardContextSlice('target', cards, { linkDepth: 2 })!;
    expect(slice.indirectLinks.map((x) => x.id)).toEqual(['far']);
    expect(slice.xmlSlice).toContain('<indirect_references count="1">');
    expect(slice.markdownSlice).toContain('far body');
  });

  it('includes full sibling and child bodies on request', () => {
    const summary = compileCardContextSlice('target', cards)!;
    expect(summary.markdownSlice).not.toContain('sibling detail');
    const full = compileCardContextSlice('target', cards, { siblingBodies: true, childBodies: true })!;
    expect(full.markdownSlice).toContain('sibling detail');
    expect(full.markdownSlice).toContain('child detail');
    expect(full.xmlSlice).toContain('<immediate_siblings count="1">');
    expect(full.xmlSlice).toContain('<immediate_children count="1">');
  });

  it('reports when a slice is still over its budget', () => {
    expect(compileCardContextSlice('target', cards, { budgetTokens: 10 })!.overBudget).toBe(true);
    expect(compileCardContextSlice('target', cards, { budgetTokens: 10_000 })!.overBudget).toBe(false);
    expect(compileCardContextSlice('target', cards)!.overBudget).toBe(false);
  });
});
