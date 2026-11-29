import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const AGENT_PROGRAMS = new Set(['claude', 'codex', 'opencode', 'pi']);

const mirrors = mkdtempSync(join(tmpdir(), 'sakuban-path-without-agents-'));
process.on('exit', () => rmSync(mirrors, { recursive: true, force: true }));

function withoutAgents(dir: string, index: number): string {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return dir;
  }
  if (!entries.some((name) => AGENT_PROGRAMS.has(name))) return dir;
  const mirror = join(mirrors, String(index));
  mkdirSync(mirror);
  for (const name of entries) {
    if (!AGENT_PROGRAMS.has(name)) symlinkSync(join(dir, name), join(mirror, name));
  }
  return mirror;
}

process.env.PATH = (process.env.PATH ?? '').split(delimiter).map(withoutAgents).join(delimiter);
