import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { hashText, type Run, type RunEvent, type RunUsage, type SpecFileData } from '../../src/core';

export interface Size {
  label: 'own' | '20x50' | '100x100';
  words: string;
  chapters: number;
  sectionsPerChapter: number;
}

const ALL_SIZES: readonly Size[] = [
  { label: 'own', words: "Sakuban's own spec (7 chapters, 111 sections)", chapters: 0, sectionsPerChapter: 0 },
  { label: '20x50', words: '20 chapters of 50 sections', chapters: 20, sectionsPerChapter: 50 },
  { label: '100x100', words: '100 chapters of 100 sections', chapters: 100, sectionsPerChapter: 100 },
];

const WANTED = process.env.SAKUBAN_BENCH_SIZES?.split(',').map((label) => label.trim());

export const SIZES: readonly Size[] = ALL_SIZES.filter((candidate) => !WANTED || WANTED.includes(candidate.label));

export function size(label: Size['label']): Size {
  const found = ALL_SIZES.find((candidate) => candidate.label === label);
  if (!found) throw new Error(`no size named ${label}`);
  return found;
}

const SPEC_DIR = join(process.cwd(), 'spec');

export function ownSpecFiles(): SpecFileData[] {
  return readdirSync(SPEC_DIR)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const content = readFileSync(join(SPEC_DIR, name), 'utf8');
      return { path: name, content, hash: hashText(content), mtimeMs: 0 };
    });
}

const CHAPTER_WORDS = ['Vision', 'Document', 'Context', 'Execution', 'Interface', 'Server', 'Desktop', 'Proposals', 'History', 'Isolation', 'Runs', 'Themes', 'Keyboard', 'Columns', 'Journal'];
const TOPIC_WORDS = ['workspace', 'section', 'chapter', 'edit', 'draft', 'marker', 'lineage', 'context', 'index', 'link', 'resolution', 'undo', 'redo', 'selection', 'scroll', 'column', 'card', 'gesture', 'drag', 'drop', 'run', 'event', 'stream', 'journal', 'branch', 'worktree', 'theme', 'palette', 'margin', 'contents', 'switcher', 'find', 'search', 'queue', 'conflict', 'hash', 'parse', 'fence', 'preamble', 'status', 'attribution', 'isolation', 'container', 'sandbox', 'server', 'client', 'snapshot', 'replay', 'checkpoint', 'proposal', 'verdict', 'usage', 'cost'];

function titleOf(chapter: number, section: number): string {
  const one = CHAPTER_WORDS[chapter % CHAPTER_WORDS.length];
  const two = TOPIC_WORDS[(chapter * 7 + section * 3) % TOPIC_WORDS.length];
  const three = TOPIC_WORDS[(chapter * 11 + section * 5 + 1) % TOPIC_WORDS.length];
  return section === 0 ? one : `${two[0].toUpperCase()}${two.slice(1)} and ${three}`;
}

function idOf(chapter: number, section: number): string {
  return `c${chapter}-s${section}`;
}

function levelOf(section: number): number {
  if (section === 0) return 1;
  const pattern = [2, 3, 3, 2, 4, 3, 2, 3, 4, 3];
  return pattern[(section - 1) % pattern.length];
}

function chapterPath(chapter: number): string {
  return `${String(chapter).padStart(2, '0')}-${TOPIC_WORDS[chapter % TOPIC_WORDS.length]}`;
}

function bodyOf(chapter: number, section: number, chapters: number, sectionsPerChapter: number): string {
  const next = (chapter * sectionsPerChapter + section + 1) % Math.max(1, chapters * sectionsPerChapter);
  const nextChapter = Math.floor(next / sectionsPerChapter);
  const nextSection = next % sectionsPerChapter;
  const peer = (chapter + 1) % Math.max(1, chapters);
  const lines = [
    `The ${TOPIC_WORDS[section % TOPIC_WORDS.length]} of chapter ${chapter} is kept in a form that a reader and an agent can both follow, and it names the ${TOPIC_WORDS[(section + 5) % TOPIC_WORDS.length]} it depends on.`,
    '',
    `A paragraph of ordinary prose, long enough to be a real sentence in a real specification, says what this part of the ${TOPIC_WORDS[(section + 2) % TOPIC_WORDS.length]} does and how it fails when it is asked to do more than it can.`,
    '',
    `- one ${TOPIC_WORDS[(section + 3) % TOPIC_WORDS.length]} that matters`,
    `- another ${TOPIC_WORDS[(section + 7) % TOPIC_WORDS.length]}, with \`inline code\` in it`,
    '',
    `The next part is [[${chapterPath(nextChapter >= chapters ? 0 : nextChapter)}#${idOf(nextChapter >= chapters ? 0 : nextChapter, nextSection)}|its neighbour]] and the far part is [[${chapterPath(peer)}#${idOf(peer, 0)}|a chapter opener]].`,
  ];
  if (section % 4 === 0) {
    lines.push('', '```ts', 'export function decide(input: Input): Output {', '  return { ok: input.value > 0, value: input.value };', '}', '```');
  }
  if (section % 9 === 0) {
    lines.push('', '| Key | Meaning |', '| --- | --- |', `| \`${TOPIC_WORDS[section % TOPIC_WORDS.length]}\` | what it says |`);
  }
  return lines.join('\n');
}

export function generatedSpecFiles(chapters: number, sectionsPerChapter: number): SpecFileData[] {
  const files: SpecFileData[] = [];
  for (let chapter = 0; chapter < chapters; chapter++) {
    const path = `${chapterPath(chapter)}.md`;
    const heading = `# ${titleOf(chapter, 0)} <!-- section:id="${idOf(chapter, 0)}" status="done" -->`;
    const parts = ['---', `title: ${titleOf(chapter, 0)}`, '---', '', heading, '', bodyOf(chapter, 0, chapters, sectionsPerChapter)];
    for (let section = 1; section < sectionsPerChapter; section++) {
      const level = levelOf(section);
      parts.push('', `${'#'.repeat(level)} ${titleOf(chapter, section)} <!-- section:id="${idOf(chapter, section)}" status="ready" -->`, '', bodyOf(chapter, section, chapters, sectionsPerChapter));
    }
    parts.push('');
    const content = parts.join('\n');
    files.push({ path, content, hash: hashText(content), mtimeMs: 0 });
  }
  return files;
}

export function specFiles(candidate: Size): SpecFileData[] {
  return candidate.label === 'own' ? ownSpecFiles() : generatedSpecFiles(candidate.chapters, candidate.sectionsPerChapter);
}

export function editedFiles(files: SpecFileData[], target: number, revision = 1): SpecFileData[] {
  return files.map((file, index) => {
    if (index !== target % files.length) return file;
    const marker = 'A paragraph of ordinary prose';
    const changed = `A paragraph of revised prose, revision ${revision}`;
    const content = file.content.includes(marker) ? file.content.replace(marker, changed) : `${file.content}\n\n${changed}.\n`;
    return { path: file.path, content, hash: hashText(content), mtimeMs: revision };
  });
}

const MODEL_LABELS = ['Claude Code', 'Codex', 'opencode', 'Pi'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

function usageOf(index: number): RunUsage {
  return {
    inputTokens: 12_000 + index * 37,
    outputTokens: 3_000 + index * 11,
    cacheReadTokens: 40_000 + index,
    cacheWriteTokens: 1_200,
    reasoningTokens: 900,
    costUsd: 0.12 + index * 0.01,
    turns: 14,
    byModel: {},
    complete: true,
    costIsEstimate: false,
  };
}

export function runsFixture(count: number, refs: string[]): Run[] {
  const base = Date.parse('2026-11-01T09:00:00Z');
  return Array.from({ length: count }, (_, index) => {
    const ref = refs[index % refs.length];
    const agent = MODEL_LABELS[index % MODEL_LABELS.length];
    return {
      id: `run-${index}`,
      sectionRef: ref,
      sectionTitle: `section ${index % refs.length}`,
      scope: index % 3 === 0 ? 'chain' : 'slice',
      coveredRefs: [],
      agentId: agent.toLowerCase().replace(' ', '-'),
      agentLabel: agent,
      agentVersion: '1.0.0',
      model: index % 2 === 0 ? 'sonnet' : 'opus',
      resolvedModel: 'sonnet-4.5',
      effort: EFFORTS[index % EFFORTS.length],
      command: ['claude', '-p'],
      sessionId: `session-${index}`,
      parentRunId: null,
      revision: `revision-${index}`,
      contextChars: 4_000 + index,
      contextTokensEstimate: 900,
      contextParts: [],
      status: index % 5 === 0 ? 'running' : index % 7 === 0 ? 'failed' : 'succeeded',
      endReason: index % 7 === 0 ? 'completed' : null,
      createdAt: new Date(base - index * 3_600_000).toISOString(),
      startedAt: new Date(base - index * 3_600_000 + 60_000).toISOString(),
      finishedAt: index % 5 === 0 ? null : new Date(base - index * 3_600_000 + 240_000).toISOString(),
      startCommit: 'abc123',
      startBranch: 'main',
      baseCommit: 'abc123',
      branch: `run/${index}`,
      worktreePath: `/tmp/run-${index}`,
      worktreeRemoved: false,
      usage: usageOf(index),
      outcome: {
        summary: 'changed two sections',
        commits: [{ sha: 'def456', subject: 'edit the specification' }],
        files: [{ path: 'spec/01-document.md', status: 'modified', added: 12, removed: 4, binary: false }],
        specFiles: [],
        added: 12,
        removed: 4,
        headCommit: 'def456',
      },
      verdict: index % 4 === 0 ? 'adopted' : null,
      error: null,
      exitCode: 0,
    } satisfies Run;
  });
}

export function eventsFixture(count: number, from = 0): RunEvent[] {
  const base = Date.parse('2026-11-01T09:00:00Z');
  return Array.from({ length: count }, (_, index) => ({
    seq: from + index,
    at: new Date(base + (from + index) * 1_000).toISOString(),
    kind: index % 5 === 0 ? ('tool' as const) : index % 7 === 0 ? ('tool-result' as const) : ('text' as const),
    tool: 'Read',
    text: `line ${from + index}: the agent reads section ${index % 40} and says what it found in it, at some length.`,
    detail: 'spec/01-document.md:12',
  }));
}
