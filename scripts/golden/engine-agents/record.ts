import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'bun:test';
import * as real from '../../../server/runs/parsers.ts';

const log = process.env.SAKUBAN_GOLDEN_RECORD!;
let parsers = 0;

const note = (id: string, kind: string, line: string) => appendFileSync(log, `${JSON.stringify({ id, kind, line })}\n`);

function recording<T extends real.AgentParser>(parser: T): T {
  const id = `${process.pid}-${parsers++}`;
  const feed = parser.feed.bind(parser);
  parser.feed = (line) => {
    note(id, parser.kind, line);
    return feed(line);
  };
  return parser;
}

const kept = { ...real };

mock.module(join(import.meta.dirname, '../../../server/runs/parsers.ts'), () => ({
  ...kept,
  createClaudeParser: () => recording(kept.createClaudeParser()),
  createOpencodeParser: () => recording(kept.createOpencodeParser()),
  createCodexParser: () => recording(kept.createCodexParser()),
  createPiParser: () => recording(kept.createPiParser()),
  createTextParser: () => recording(kept.createTextParser()),
  createParser: (kind: Parameters<typeof kept.createParser>[0]) => recording(kept.createParser(kind)),
  parseAll: (kind: Parameters<typeof kept.parseAll>[0], output: string) => {
    const parser = recording(kept.createParser(kind));
    return { parser, events: output.split('\n').flatMap((line) => parser.feed(line)) };
  },
}));
