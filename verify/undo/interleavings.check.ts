/**
 * Exhaustive interleaving check of chapter edits, undo and redo, run against the real store code
 * (src/store/actions.ts, src/store/history.ts, the session machine) with only the network replaced.
 *
 * A fake server stands where `api.writeFile` and the event stream are. It holds one chapter on
 * "disk", accepts a write only if its baseHash matches the disk (as server/workspace.ts
 * writeSpecFile does), and announces every change on an ordered event stream, as the watcher does.
 * Serving a write and the page receiving its answer are separate steps (see `Transport`).
 * Nothing happens by itself: every server answer, every event delivery, every author action and
 * the one write by another program is a step this checker chooses. It tries every order of steps
 * (stateless depth-first search, rerunning the real code from the start for each order) and checks
 * these properties in each:
 *
 *  P1 OthersTextSurvives: once another program's text is on disk, no write from the page removes it.
 *  P2 AskOrderWins:       with no other program writing, the chapter ends exactly as if each action
 *                         had been done alone, one after another, in the order the author asked.
 *                         And the author is told of no conflict, because there was none.
 *  P3 Converges:          when everything has settled, the page shows what is on disk.
 *  P4 Finishes:           every action the author asked for settles; nothing waits forever.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ServerEvent, SpecFileData, WorkspaceSnapshot, WriteFileRequest } from '../../src/core';
import { hashText } from '../../src/core';

const mocks = vi.hoisted(() => ({
  writeFile: vi.fn(),
  workspace: vi.fn(),
  runs: vi.fn(),
  agents: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('../../src/api/client', async (original) => {
  const real = await original<typeof import('../../src/api/client')>();
  return {
    ...real,
    api: { ...real.api, writeFile: mocks.writeFile, workspace: mocks.workspace, runs: mocks.runs, agents: mocks.agents },
    subscribeToServer: mocks.subscribe,
  };
});

import { ApiError } from '../../src/api/client';
import { connect, loadWorkspace, redo, resetSession, setStatus, undo } from '../../src/store/actions';
import { getState, resetState } from '../../src/store/store';

const PATH = '01-one.md';
const KEY = '01-one';
const SEED = [
  '# One <!-- section:id="one" -->',
  '',
  'First.',
  '',
  '## Two <!-- section:id="two" -->',
  '',
  'Second.',
  '',
  '# Three <!-- section:id="three" -->',
  '',
  'Third.',
].join('\n');
/** What another program (an editor, an agent, git) adds to the chapter. */
const OTHERS = '\n\nWritten by another program.';

const file = (content: string): SpecFileData => ({ path: PATH, content, hash: hashText(content), mtimeMs: 0 });

export type Op =
  | { kind: 'status'; ref: string; status: 'ready' | 'done' | 'draft' }
  | { kind: 'undo' }
  | { kind: 'redo' };

type Step = 'issue' | 'serve' | 'respond' | 'deliver' | 'others';

/**
 * How the page's two connections to the server may order what they carry.
 * - `ordered`: the server publishes a write's event before it answers the write (the route awaits
 *   `watcher.flush()`), and the page receives events and answers in the order the server sent them,
 *   as if both came down one connection. This is what server/app.ts guarantees
 *   when nothing between the server and the page reorders the event stream against the response.
 * - `reorder`: the event stream and the write's response are separate connections, and nothing in
 *   the page's code assumes one arrives before the other, so the event may arrive later.
 */
export type Transport = 'ordered' | 'reorder';

interface World {
  disk: string;
  pending: Array<{ body: WriteFileRequest; resolve: (v: { file: SpecFileData }) => void; reject: (e: unknown) => void }>;
  /** Writes the server has done or refused, whose answer the page has not received yet. */
  answers: Array<{ deliver: () => void; eventsBefore: number }>;
  events: string[];
  eventsSent: number;
  eventsDelivered: number;
  transport: Transport;
  othersLeft: number;
  ops: Op[];
  issued: number;
  settled: number;
  violations: string[];
  trace: string[];
  emit: ((event: ServerEvent) => void) | null;
}

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function enabled(w: World): Step[] {
  const steps: Step[] = [];
  if (w.issued < w.ops.length) steps.push('issue');
  const next = w.answers[0];
  if (w.pending.length > 0) steps.push('serve');
  if (next && (w.transport === 'reorder' || w.eventsDelivered >= next.eventsBefore)) steps.push('respond');
  // Ordered: an event published after an answer was sent cannot overtake that answer.
  if (w.events.length > 0 && (w.transport === 'reorder' || !next || w.eventsDelivered < next.eventsBefore)) steps.push('deliver');
  if (w.othersLeft > 0) steps.push('others');
  return steps;
}

function describeOp(op: Op): string {
  return op.kind === 'status' ? `set ${op.ref} to ${op.status}` : op.kind;
}

function publish(w: World): void {
  w.events.push(w.disk);
  w.eventsSent++;
}

async function step(w: World, s: Step): Promise<void> {
  switch (s) {
    case 'issue': {
      const op = w.ops[w.issued++];
      w.trace.push(`author asks: ${describeOp(op)}`);
      const p = op.kind === 'status' ? setStatus(op.ref, op.status) : op.kind === 'undo' ? undo() : redo();
      void Promise.resolve(p).then(
        () => w.settled++,
        () => w.settled++
      );
      break;
    }
    case 'serve': {
      const write = w.pending.shift()!;
      if (write.body.baseHash === hashText(w.disk)) {
        if (w.disk.includes(OTHERS) && !write.body.content.includes(OTHERS)) {
          w.violations.push('P1 OthersTextSurvives: a write from the page removed the text another program wrote');
        }
        w.disk = write.body.content;
        publish(w);
        const answer = file(w.disk);
        w.trace.push('server writes the chapter and publishes a files event');
        w.answers.push({ deliver: () => write.resolve({ file: answer }), eventsBefore: w.eventsSent });
      } else {
        const current = file(w.disk);
        w.trace.push('server refuses a write: the chapter changed on disk (409)');
        w.answers.push({
          deliver: () => write.reject(new ApiError(409, 'The chapter changed on disk', { error: 'conflict', file: current })),
          eventsBefore: w.eventsSent,
        });
      }
      break;
    }
    case 'respond': {
      w.trace.push('page receives the answer to its write');
      w.answers.shift()!.deliver();
      break;
    }
    case 'deliver': {
      const content = w.events.shift()!;
      w.eventsDelivered++;
      w.trace.push(`page receives a files event${content === w.disk ? '' : ' (no longer what is on disk)'}`);
      w.emit?.({ type: 'files', changed: [file(content)], removed: [], git: null });
      break;
    }
    case 'others': {
      w.othersLeft--;
      w.disk = w.disk + OTHERS;
      publish(w);
      w.trace.push('another program writes the chapter');
      break;
    }
  }
  await flush();
}

/**
 * Runs the real code once. `choose` picks among the enabled steps at each point. Returns the number
 * of options at every choice point, and what was chosen, for the depth-first search.
 */
async function runOnce(ops: Op[], others: number, transport: Transport, choose: (depth: number, options: Step[]) => number) {
  const w: World = {
    disk: SEED,
    pending: [],
    answers: [],
    events: [],
    eventsSent: 0,
    eventsDelivered: 0,
    transport,
    othersLeft: others,
    ops,
    issued: 0,
    settled: 0,
    violations: [],
    trace: [],
    emit: null,
  };

  resetSession();
  resetState();
  mocks.writeFile.mockReset();
  mocks.writeFile.mockImplementation(
    (body: WriteFileRequest) => new Promise((resolve, reject) => w.pending.push({ body, resolve, reject }))
  );
  const snapshot: WorkspaceSnapshot = {
    name: 'ws',
    root: '/ws',
    specDir: 'spec',
    git: null,
    files: [file(SEED)],
    runs: { available: true, reason: null },
  };
  mocks.workspace.mockReset().mockResolvedValue(snapshot);
  mocks.runs.mockReset().mockResolvedValue([]);
  mocks.agents.mockReset().mockResolvedValue([]);
  mocks.subscribe.mockReset().mockImplementation((onEvent: (e: ServerEvent) => void, onStatus: (up: boolean) => void) => {
    w.emit = onEvent;
    queueMicrotask(() => onStatus(true));
    return () => {
      w.emit = null;
    };
  });
  connect();
  await loadWorkspace();
  await flush();
  if (getState().spec.chapterByKey.get(KEY)?.content !== SEED) throw new Error('The workspace did not open on the seed chapter');

  const choices: Array<{ n: number; chosen: number }> = [];
  for (let depth = 0; ; depth++) {
    const options = enabled(w);
    if (options.length === 0) break;
    const chosen = options.length === 1 ? 0 : choose(choices.length, options);
    if (options.length > 1) choices.push({ n: options.length, chosen });
    await step(w, options[chosen]);
    if (depth > 200) throw new Error('Runaway schedule: more than 200 steps');
  }

  // Everything has settled: no write in flight, no event undelivered, every action asked for.
  if (w.settled !== ops.length) w.violations.push(`P4 Finishes: ${ops.length - w.settled} action(s) never settled`);
  const shown = getState().spec.chapterByKey.get(KEY)?.content;
  if (shown !== w.disk) w.violations.push('P3 Converges: the page does not show what is on disk');
  const errors = getState().notices.filter((n) => n.kind === 'error').map((n) => n.text);
  resetSession();
  return { w, choices, errors };
}

/** The chapter after each action is done alone, one after another, in the order asked. */
async function sequential(ops: Op[]): Promise<string> {
  // Prefer finishing what is under way over asking the next thing: answer, then deliver, then issue.
  const rank: Step[] = ['serve', 'deliver', 'respond', 'others', 'issue'];
  const { w } = await runOnce(ops, 0, 'ordered', (_d, options) => options.indexOf([...options].sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0]));
  return w.disk;
}

export interface Outcome {
  schedules: number;
  failures: Array<{ violations: string[]; trace: string[] }>;
}

/** Tries every order of steps for one script of author actions. */
export async function explore(ops: Op[], others: number, transport: Transport, limit = 200_000): Promise<Outcome> {
  const expected = others === 0 ? await sequential(ops) : null;
  const failures: Outcome['failures'] = [];
  let prefix: number[] = [];
  let schedules = 0;
  for (;;) {
    const { w, choices, errors } = await runOnce(ops, others, transport, (d) => (d < prefix.length ? prefix[d] : 0));
    schedules++;
    if (expected !== null) {
      if (w.disk !== expected) w.violations.push('P2 AskOrderWins: the chapter differs from doing the actions one at a time in the order asked');
      if (errors.length > 0) w.violations.push(`P2 AskOrderWins: the author was told of a conflict nobody caused: ${errors.join(' | ')}`);
    }
    if (w.violations.length > 0 && failures.length < 3) failures.push({ violations: w.violations, trace: w.trace });
    // Next order: the deepest choice point that still has an untried option.
    let d = choices.length - 1;
    while (d >= 0 && choices[d].chosen === choices[d].n - 1) d--;
    if (d < 0 || schedules >= limit) break;
    prefix = [...choices.slice(0, d).map((c) => c.chosen), choices[d].chosen + 1];
  }
  return { schedules, failures };
}

const one = (status: 'ready' | 'done' | 'draft'): Op => ({ kind: 'status', ref: `${KEY}#one`, status });
const two = (status: 'ready' | 'done' | 'draft'): Op => ({ kind: 'status', ref: `${KEY}#two`, status });
const UNDO: Op = { kind: 'undo' };
const REDO: Op = { kind: 'redo' };

/**
 * The scripts of author actions, each explored in every order. Three-action scripts are also explored
 * with another program writing once, at every point; four-action scripts are not, to keep a run near
 * a few minutes (with the outside write they reach tens of thousands of orders).
 */
export const SCRIPTS: Array<[string, Op[], { others: boolean }]> = [
  ['edit, undo, redo', [one('ready'), UNDO, REDO], { others: true }],
  ['edit, undo, edit', [one('ready'), UNDO, two('done')], { others: true }],
  ['edit, edit, undo', [one('ready'), two('done'), UNDO], { others: true }],
  ['edit, edit, undo, undo', [one('ready'), two('done'), UNDO, UNDO], { others: false }],
  ['edit, undo, redo, undo', [one('ready'), UNDO, REDO, UNDO], { others: false }],
  ['edit, undo, edit, redo', [one('ready'), UNDO, two('done'), REDO], { others: false }],
  // From the TLA+ model (UndoInterleavings.tla, AskOrderWins under reorder): a late echo can make
  // the third edit look like it changes nothing, so it is never written.
  ['edit, edit back, edit again', [one('ready'), one('draft'), one('ready')], { others: false }],
];

const TRANSPORT: Transport = process.env.VERIFY_TRANSPORT === 'reorder' ? 'reorder' : 'ordered';

describe(`chapter edits, undo and redo, in every order (${TRANSPORT} transport)`, () => {
  for (const [name, ops, scope] of SCRIPTS) {
    for (const others of scope.others ? [0, 1] : [0]) {
      it(`${name}${others ? ', with another program writing once' : ''}`, async () => {
        const { schedules, failures } = await explore(ops, others, TRANSPORT);
        process.stderr.write(`${name}${others ? ' + other writer' : ''} [${TRANSPORT}]: ${schedules} orders explored, ${failures.length ? 'VIOLATED' : 'all properties hold'}\n`);
        for (const f of failures) console.log(`\n${f.violations.join('\n')}\n  ${f.trace.join('\n  ')}`);
        expect(failures).toEqual([]);
      });
    }
  }
});
