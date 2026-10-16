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
