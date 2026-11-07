// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSpecMarkdown, treeToMarkdown } from '../../lib/markdownEngine';
import { findDependencyCycles, orderedCards } from '../../lib/specOps';
import { getSampleDocument } from '../../lib/sampleDocument';
import { CARD_ROLES, CARD_STATUSES } from '../../types';

/**
 * SPEC.md is Sakuban's own living specification and the app's sample document.
 * These tests fail when the code grows a public surface the spec does not describe.
 */
const root = resolve(import.meta.dirname, '../../..');
const specText = readFileSync(resolve(root, 'SPEC.md'), 'utf8');
const { doc, warnings } = parseSpecMarkdown(specText);
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('SPEC.md (living specification)', () => {
  it('parses without warnings, has no dependency cycles and round-trips exactly', () => {
    expect(warnings).toEqual([]);
    expect(findDependencyCycles(doc)).toEqual([]);
    expect(treeToMarkdown(parseSpecMarkdown(treeToMarkdown(doc)).doc)).toBe(treeToMarkdown(doc));
    // The file on disk is already in canonical form, so app saves don't create noise diffs.
    expect(treeToMarkdown(doc)).toBe(specText);
  });

  it('is the sample document', () => {
    expect(getSampleDocument()).toEqual(doc);
    expect(doc.preamble).toMatch(/rebuild Sakuban from scratch/);
  });

  it('documents every CLI command', () => {
    const commands = [...read('cli/sakuban.ts').matchAll(/case '([a-z]+)':/g)].map((m) => m[1]);
    const extra = ['init', 'mcp']; // handled before the switch
    expect(commands.length).toBeGreaterThan(8);
    for (const cmd of [...commands, ...extra]) expect(specText, `CLI command "${cmd}"`).toContain(`\`${cmd}`);
  });

  it('documents every MCP tool', () => {
    const tools = [...read('cli/mcp.ts').matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(tools.length).toBeGreaterThan(8);
    for (const tool of tools) expect(specText, `MCP tool "${tool}"`).toContain(`\`${tool}\``);
  });

  it('documents every desktop (Tauri) command', () => {
    const rust = read('src-tauri/src/lib.rs');
    const handler = rust.slice(rust.indexOf('generate_handler!['), rust.indexOf('])', rust.indexOf('generate_handler![')));
    const commands = handler
      .replace('generate_handler![', '')
      .split(',')
      .map((c) => c.trim().replace(/^\w+::/, '')) // commands in submodules are registered as module::name
      .filter(Boolean);
    expect(commands.length).toBeGreaterThan(8);
    for (const cmd of commands) expect(specText, `Tauri command "${cmd}"`).toContain(`\`${cmd}`);
  });

  it('documents every status, role and keyboard shortcut panel', () => {
    for (const s of CARD_STATUSES) expect(specText).toContain(`\`${s}\``);
    for (const r of CARD_ROLES) expect(specText).toContain(`\`${r}\``);
    for (const keys of ['⌘K', '⌘⇧F', '⌘B', '⌘I', '⌘O']) expect(specText).toContain(keys);
  });

  it('says where every implemented top-level section lives', () => {
    const topLevel = orderedCards(doc).filter((c) => c.parentId === null && c.status === 'done' && c.id !== 'product');
    expect(topLevel.length).toBeGreaterThan(4);
    for (const card of topLevel) {
      const text = `${card.body}\n${card.outcome ?? ''}`;
      expect(text, `card "${card.id}"`).toMatch(/`(src|cli|src-tauri)\//);
    }
  });

  it('gives every ready task acceptance criteria', () => {
    const ready = Object.values(doc.cards).filter((c) => c.status === 'ready' && c.role === 'task' && !Object.values(doc.cards).some((k) => k.parentId === c.id));
    for (const card of ready) expect(card.acceptance, `card "${card.id}"`).toMatch(/- \[ \]/);
  });
});
