import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const shadow = mkdtempSync(join(tmpdir(), 'sakuban-agent-clis-'));
for (const name of ['claude', 'codex', 'opencode', 'pi']) {
  const path = join(shadow, name);
  writeFileSync(path, '#!/bin/sh\nexit 1\n');
  chmodSync(path, 0o755);
}
process.env.PATH = `${shadow}:${process.env.PATH ?? ''}`;
process.on('exit', () => rmSync(shadow, { recursive: true, force: true }));
