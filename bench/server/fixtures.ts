import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptyUsage, type Run } from '../../src/core/types.ts';
import { createContext, type ServerContext } from '../../server/context.ts';
import { RunStore } from '../../server/runs/store.ts';
import { makeWorkspace, type TestWorkspace, type WorkspaceOptions } from '../../server/test/helpers.ts';

export type SpecSize = 'own' | 'medium' | 'large';

export const SIZES: readonly SpecSize[] = ['own', 'medium', 'large'];

const REPOSITORY_SPEC = resolve(import.meta.dirname, '../../spec');

const SHAPES = {
  medium: { chapters: 20, sections: 50 },
  large: { chapters: 100, sections: 100 },
} as const;

const SESSION = '11111111-1111-4111-8111-111111111111';

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

const chapterKeyOfNumber = (chapter: number) => `${pad(chapter)}-chapter-${pad(chapter)}`;

const sectionId = (chapter: number, section: number) => `ch${pad(chapter)}-s${pad(section)}`;

function chapterMarkdown(chapter: number, chapters: number, sections: number): string {
  const bodies = sections - 1;
  const lines: string[] = [
    '---',
    `title: Chapter ${chapter}`,
    '---',
    '',
    `# Chapter ${chapter} <!-- section:id="ch${pad(chapter)}" status="done" -->`,
    '',
    `Chapter ${chapter} explains one part of the system in a paragraph an agent can act on without asking back. It proves the point with a small code sample and one worked example.`,
    '',
  ];
  for (let section = 1; section <= bodies; section++) {
    const level = section % 10 === 0 ? '###' : '##';
    const linkChapter = (chapter % chapters) + 1;
    const linkSection = ((chapter * section) % bodies) + 1;
    lines.push(`${level} Section ${chapter}.${section} <!-- section:id="${sectionId(chapter, section)}" status="done" -->`, '');
    lines.push(`Section ${section} states one rule, the reason it holds and the case it protects, so a reader can tell when it applies and when it does not.`);
    if (section % 3 === 0) {
      lines.push('', `It connects to [[${chapterKeyOfNumber(linkChapter)}#${sectionId(linkChapter, linkSection)}|a section in the next chapter]].`);
    } else if (section % 3 === 1) {
      const next = section === bodies ? 1 : section + 1;
      lines.push('', `It comes before [[#${sectionId(chapter, next)}|the section after it]].`);
    }
    if (section % 5 === 0) {
      lines.push('', '```ts', `export const knob${chapter}x${section} = ${chapter} * ${section};`, '```');
    }
    if (section === 1) lines.push('', 'The first section, revision 0.');
    lines.push('');
  }
  return lines.join('\n');
}

export function specFiles(size: SpecSize): Record<string, string> {
  const files: Record<string, string> = { 'src/app.txt': 'app\n' };
  if (size === 'own') {
    for (const name of readdirSync(REPOSITORY_SPEC)) {
      if (name.endsWith('.md')) files[`spec/${name}`] = readFileSync(join(REPOSITORY_SPEC, name), 'utf8');
    }
    return files;
  }
  const { chapters, sections } = SHAPES[size];
  for (let chapter = 1; chapter <= chapters; chapter++) {
    files[`spec/${chapterKeyOfNumber(chapter)}.md`] = chapterMarkdown(chapter, chapters, sections);
  }
  return files;
}

export function specWorkspace(size: SpecSize, options: WorkspaceOptions = {}): TestWorkspace {
  return makeWorkspace({ ...options, files: specFiles(size) });
}

export function targetPath(size: SpecSize): string {
  return size === 'own' ? 'spec/00-vision.md' : 'spec/03-chapter-03.md';
}

export function targetSpecPath(size: SpecSize): string {
  return size === 'own' ? '00-vision.md' : '03-chapter-03.md';
}

export function targetRef(size: SpecSize): string {
  return size === 'own' ? '00-vision#sakuban' : '03-chapter-03#ch03-s01';
}

export function seedHistory(ws: TestWorkspace, size: SpecSize, edits = 20): void {
  const path = targetPath(size);
  for (let edit = 1; edit <= edits; edit++) {
    const before = ws.read(path);
    const after =
      size === 'own'
        ? edit === 1
          ? before.replace('living specification that agents', 'living specification, revision 1, that agents')
          : before.replace(`revision ${edit - 1},`, `revision ${edit},`)
        : before.replace(`revision ${edit - 1}`, `revision ${edit}`);
    ws.write(path, after);
    ws.git('add', '-A');
    ws.git('commit', '-q', '-m', `Section revision ${edit}`);
  }
}

export function recordedRunId(index: number): string {
  return `20260101-120000000-a${String(index).padStart(5, '0')}`;
}

export function recordedRun(index: number): Run {
  const createdAt = new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
  return {
    id: recordedRunId(index),
    sectionRef: '01-intro#goals',
    sectionTitle: 'Goals',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'fake',
    agentLabel: 'Fake agent',
    agentVersion: null,
    model: 'ok',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    continuation: null,
    revision: 'revision',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: 'completed',
    createdAt,
    startedAt: createdAt,
    finishedAt: createdAt,
    startCommit: 'a'.repeat(40),
    startBranch: 'main',
    baseCommit: 'a'.repeat(40),
    branch: null,
    worktreePath: null,
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: 0,
  };
}

export function fillRuns(ws: TestWorkspace, count: number): ServerContext {
  const ctx = createContext(ws.root, { home: ws.home, runMode: 'read-only' });
  const store = new RunStore(join(ctx.dataDir, 'runs'), { worktreeDir: ctx.worktreeDir, stateDir: ctx.stateDir });
  store.ensureDir();
  for (let index = 0; index < count; index++) store.save(recordedRun(index));
  return createContext(ws.root, { home: ws.home, runMode: 'read-only' });
}

export function claudeLines(count: number): string[] {
  const lines: string[] = [
    JSON.stringify({
      type: 'system',
      subtype: 'init',
      session_id: SESSION,
      model: 'claude-sonnet-5-5',
      permissionMode: 'auto',
      apiKeySource: 'none',
      claude_code_version: '2.0.0',
    }),
  ];
  let index = 0;
  while (lines.length < count - 1) {
    index += 1;
    lines.push(
      JSON.stringify({
        type: 'assistant',
        message: {
          id: `msg_${index}`,
          model: 'claude-sonnet-5-5',
          content:
            index % 3 === 0
              ? [{ type: 'tool_use', id: `tool_${index}`, name: 'Bash', input: { command: 'git status --short' } }]
              : [{ type: 'text', text: `Step ${index}: the file now holds the change the section asks for.` }],
          usage: { input_tokens: 3, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 },
        },
        parent_tool_use_id: null,
        session_id: SESSION,
      })
    );
    if (lines.length < count - 1) {
      lines.push(
        JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: `tool_${index}`, content: `output line ${index}`, is_error: false }],
          },
          session_id: SESSION,
        })
      );
    }
  }
  lines.push(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: index,
      result: 'Built the change and read it back.',
      total_cost_usd: 0.5,
      usage: { input_tokens: 10, output_tokens: 20 },
      session_id: SESSION,
    })
  );
  return lines;
}

export function piLines(count: number): string[] {
  const lines: string[] = [JSON.stringify({ type: 'session', id: SESSION })];
  let index = 0;
  while (lines.length < count - 1) {
    index += 1;
    lines.push(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          provider: 'fake',
          model: 'pi-1',
          content: [{ type: 'text', text: `Step ${index}: the change is in place.` }],
          stopReason: 'stop',
          usage: { input: 3, output: 10, cacheRead: 100, cacheWrite: 50, cost: { total: 0.001 } },
        },
      })
    );
    if (lines.length < count - 1) {
      lines.push(
        JSON.stringify({
          type: 'tool_execution_end',
          toolName: 'bash',
          isError: false,
          result: { content: [{ type: 'text', text: `output line ${index}` }] },
        })
      );
    }
  }
  lines.push(JSON.stringify({ type: 'agent_settled', aborted: false }));
  return lines;
}

export function textLines(count: number): string[] {
  const lines: string[] = [];
  for (let index = 1; index <= count; index++) lines.push(`line ${index}: the agent said something plain about the work.`);
  return lines;
}

export async function waitUntil(probe: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
