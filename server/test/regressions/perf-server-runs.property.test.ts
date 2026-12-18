import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { emptyTokenCounts, emptyUsage, type Run } from '../../../src/core/types.ts';
import { LineBuffer } from '../../runs/engine.ts';
import { createClaudeParser, firstLine } from '../../runs/parsers.ts';
import { newRunId, RunStore } from '../../runs/store.ts';

afterEach(() => { mock.restore(); });

function withStore(check: (open: () => RunStore) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'run-property-'));
  try {
    check(() => new RunStore(dir, { worktreeDir: dir, stateDir: dir }));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const text = fc.array(fc.oneof(fc.string(), fc.constantFrom('\n', '\r\n', ' ', '🌍', '\t', '中'))).map(parts => parts.join(''));

describe('streaming run output', () => {
  it('matches a fresh sum of the maxima after every assistant block', () => {
    const count = fc.option(fc.nat(1000), { nil: null });
    const event = fc.record({
      id: fc.constantFrom('a', 'b', 'c'),
      model: fc.constantFrom('small', 'large'),
      usage: fc.record({ input_tokens: count, output_tokens: count, cache_read_input_tokens: count, cache_creation_input_tokens: count }),
    });
    fc.assert(fc.property(fc.array(event), messages => {
      const parser = createClaudeParser();
      const maxima = new Map<string, { model: string; counts: ReturnType<typeof emptyTokenCounts> }>();
      const fields = {
        inputTokens: 'input_tokens', outputTokens: 'output_tokens',
        cacheReadTokens: 'cache_read_input_tokens', cacheWriteTokens: 'cache_creation_input_tokens',
      } as const;
      const keys = Object.keys(fields) as Array<keyof typeof fields>;
      for (const message of messages) {
        parser.feed(JSON.stringify({ type: 'assistant', message }));
        const entry = maxima.get(message.id) ?? { model: message.model, counts: emptyTokenCounts() };
        for (const key of keys) {
          const a = entry.counts[key];
          const b = message.usage[fields[key]];
          entry.counts[key] = a === null ? b : b === null ? a : Math.max(a, b);
        }
        maxima.set(message.id, entry);
        const usage = emptyUsage();
        for (const { model, counts } of maxima.values()) {
          const byModel = usage.byModel[model] ??= emptyTokenCounts();
          for (const key of keys) {
            const n = counts[key];
            if (n === null) continue;
            usage[key] = (usage[key] ?? 0) + n;
            byModel[key] = (byModel[key] ?? 0) + n;
          }
        }
        expect(parser.usage()).toEqual(usage);
      }
    }));
  });

  it('finds the same first nonblank line as split', () => {
    fc.assert(fc.property(text, fc.nat(20), (input, limit) => {
      const line = input.split('\n').find(l => l.trim() !== '') ?? '';
      expect(firstLine(input, limit)).toBe(line.length > limit ? line.slice(0, limit) + '…' : line);
    }));
  });

  it('caps event bodies and preserves the final answer', () => {
    const parser = createClaudeParser();
    const body = 'x'.repeat(100007);
    const content = [{ type: 'text', text: body }, { type: 'thinking', thinking: body }];
    const events = parser.feed(JSON.stringify({ type: 'assistant', message: { content } }));
    const capped = body.slice(0, 100000) + '\n… (7 more characters)';
    expect(events.map(e => e.text)).toEqual([capped, capped]);
    parser.feed(JSON.stringify({ type: 'result', subtype: 'success', result: body }));
    expect(parser.summary).toBe(body);
  });

  it('checkpoints only complete lines across arbitrary byte boundaries', () => {
    fc.assert(fc.property(text, fc.array(fc.nat()), (input, positions) => {
      const bytes = Buffer.from(input);
      const cuts = positions.map(n => n % (bytes.length + 1)).sort((a,b) => a-b);
      const rest = new LineBuffer();
      let offset = 0;
      let start = 0;
      const lines: string[] = [];
      for (const end of [...cuts, bytes.length]) {
        const split = rest.push(bytes.subarray(start, end));
        lines.push(...split.lines);
        offset += split.consumed;
        expect(offset).toBe(bytes.subarray(0, end).lastIndexOf(10) + 1);
        expect(offset + rest.length).toBe(end);
        start = end;
      }
      const expected = input.split('\n');
      expect(rest.finish()).toBe(expected.pop()!);
      expect(lines).toEqual(expected.map(l => l.replace(/\r$/, '')));
    }));
  });

  it('recovers the maximum appended sequence including torn tails', () => {
    withStore(open => {
      const id = newRunId();
      fc.assert(fc.property(fc.array(fc.nat(100)), fc.nat(), fc.boolean(), (gaps, cut, long) => {
        let seq = 0;
        const prefix = gaps.map(gap => JSON.stringify({ seq: seq += gap + 1 }) + '\n').join('');
        const tail = JSON.stringify({ seq: seq + 1, text: long ? '中'.repeat(6000) : '' }) + '\n';
        const store = open();
        for (const end of [tail.length, tail.length - 1, cut % tail.length]) {
          writeFileSync(store.paths(id).events, prefix + tail.slice(0, end));
          const maximum = store.readEvents(id).reduce((max, e) => Math.max(max, e.seq), 0);
          expect(open().nextSeq(id)).toBe(maximum + 1);
        }
      }));
    });
  });

  it('matches a fresh load after record replacements and removals', () => {
    withStore(open => {
      const ids = [newRunId(), newRunId()];
      const writer = open();
      const reader = open();
      spyOn(Date, 'now').mockReturnValue(Date.now() + 10000);
      fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom(...ids), fc.option(fc.string()))), operations => {
        for (const id of ids) rmSync(writer.paths(id).record, { force: true });
        for (const [id, sectionRef] of operations) {
          if (sectionRef === null) rmSync(writer.paths(id).record, { force: true });
          else writer.save({
            id, sectionRef, status: 'running', createdAt: '', agentId: 'agent', coveredRefs: [], contextParts: [],
            parentRunId: null, baseCommit: null, startCommit: null, branch: null, worktreePath: null,
          } as unknown as Run);
          reader.load(true);
          const cached = reader.get(id);
          reader.load(true);
          expect(reader.get(id)).toBe(cached);
          const fresh = open();
          fresh.load();
          expect(reader.list()).toEqual(fresh.list());
          expect(reader.get(id)?.sectionRef).toBe(sectionRef ?? undefined);
        }
      }), { numRuns: 30 });
    });
  });
});
