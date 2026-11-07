import { describe, it, expect } from 'vitest';
import { highlightSegments, parseQuery, searchDocument } from '../../lib/search';
import { CardNode, DocumentState } from '../../types';

const card = (id: string, extra: Partial<CardNode> = {}): CardNode => ({
  id,
  title: id,
  body: '',
  status: 'draft',
  parentId: null,
  order: 0,
  links: [],
  ...extra,
});

const doc: DocumentState = {
  title: 'Search fixture',
  mode: 'agentic',
  cards: {
    auth: card('auth', { title: 'Authentication', body: 'Use **JWT** tokens. See [[#db|Database]].', status: 'ready', role: 'spec', order: 0 }),
    db: card('db', { title: 'Database', body: 'Postgres with row-level security.', status: 'done', order: 1, outcome: 'Migrations live in db/migrations.' }),
    tokens: card('tokens', {
      title: 'Token refresh',
      body: 'Rotate refresh tokens.',
      parentId: 'auth',
      status: 'in-progress',
      role: 'task',
      owner: 'agent-1',
      claimExpiresAt: '2999-01-01T00:00:00.000Z',
      acceptance: '- [ ] Old token rejected after rotation',
      log: [{ at: '2026-11-04T10:00:00.000Z', actor: 'agent-1', action: 'noted', note: 'Chose sliding expiry' }],
    }),
  },
};

const ids = (query: string) => searchDocument(doc, query).map((r) => r.card.id);

describe('search', () => {
  it('parses terms, quoted phrases and filters', () => {
    expect(parseQuery('Token "row-level security" status:READY role:task owner:agent-1')).toEqual({
      terms: ['token', 'row-level security'],
      status: 'ready',
      role: 'task',
      owner: 'agent-1',
    });
  });

  it('requires every term and ranks title matches first', () => {
    expect(ids('token')).toEqual(['tokens', 'auth']);
    expect(ids('token rotation')).toEqual(['tokens']);
    expect(ids('nonexistent')).toEqual([]);
    expect(ids('')).toEqual([]);
  });

  it('searches acceptance, outcome and log notes', () => {
    expect(ids('rejected')).toEqual(['tokens']);
    expect(ids('migrations')).toEqual(['db']);
    expect(ids('sliding expiry')).toEqual(['tokens']);
  });

  it('filters by status, role and active owner (filters alone list matches)', () => {
    expect(ids('status:done')).toEqual(['db']);
    expect(ids('role:task')).toEqual(['tokens']);
    expect(ids('owner:agent-1')).toEqual(['tokens']);
    expect(ids('token status:ready')).toEqual(['auth']);
    expect(ids('status:bogus')).toEqual([]);
  });

  it('finds cards by outline number (with descendants) and by exact #id', () => {
    expect(searchDocument(doc, '1')[0]).toMatchObject({ number: '1' });
    expect(ids('1')).toEqual(['auth', 'tokens']);
    expect(ids('1.1')).toEqual(['tokens']);
    expect(ids('2')).toEqual(['db']);
    expect(ids('#db')).toEqual(['db']);
    expect(ids('#db postgres')).toEqual(['db']);
    expect(ids('#db jwt')).toEqual([]);
  });

  it('returns readable snippets without Markdown syntax', () => {
    const [result] = searchDocument(doc, 'jwt');
    expect(result.snippets[0]).toMatchObject({ field: 'body', match: 'JWT' });
    expect(result.snippets[0].after).toBe(' tokens. See Database.');
    expect(result.snippets[0].before).toBe('Use ');
  });

  it('splits text into highlighted segments, case-insensitively', () => {
    expect(highlightSegments('Token refresh tokens', ['token'])).toEqual([
      { text: 'Token', hit: true },
      { text: ' refresh ', hit: false },
      { text: 'token', hit: true },
      { text: 's', hit: false },
    ]);
    expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', hit: false }]);
  });
});
