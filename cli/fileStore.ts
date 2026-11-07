import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DocumentState } from '../src/types';
import { ParseDiagnostic, parseSpecMarkdown, treeToMarkdown } from '../src/lib/markdownEngine';
import { expireClaims } from '../src/lib/specOps';

/**
 * File access for agents. Uses the same protocol as the desktop app (src-tauri/src/lib.rs):
 *   - an exclusive `<file>.lock` held only around read-modify-write, stale after 15 s;
 *   - atomic writes through a temp file in the same directory followed by rename.
 * Together with per-card revisions this lets many agents and the app edit one spec safely.
 */

const LOCK_STALE_MS = 15_000;
const LOCK_TIMEOUT_MS = 5_000;

export class SpecFile {
  readonly path: string;

  constructor(path: string) {
    this.path = resolve(path);
  }

  get lockPath(): string {
    return `${this.path}.lock`;
  }

  exists(): boolean {
    try {
      statSync(this.path);
      return true;
    } catch {
      return false;
    }
  }

  readText(): string {
    return readFileSync(this.path, 'utf8');
  }

  read(): { doc: DocumentState; warnings: ParseDiagnostic[] } {
    return parseSpecMarkdown(this.readText());
  }

  writeText(text: string) {
    const tmp = join(dirname(this.path), `.${basename(this.path)}.${process.pid}.tmp`);
    try {
      writeFileSync(tmp, text, 'utf8');
      renameSync(tmp, this.path);
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {
        // temp file may not exist
      }
      throw e;
    }
  }

  async withLock<T>(fn: () => T | Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      try {
        unlinkSync(this.lockPath);
      } catch {
        // already removed (e.g. judged stale by another process)
      }
    }
  }

  /**
   * Read-modify-write under the lock. Expired claims are released first so an agent that
   * crashed never blocks a card forever. Writes only when the Markdown actually changes.
   */
  async mutate<T>(fn: (doc: DocumentState) => { doc: DocumentState; result: T }): Promise<T> {
    return this.withLock(() => {
      const before = this.readText();
      const parsed = parseSpecMarkdown(before).doc;
      const { doc, result } = fn(expireClaims(parsed));
      const after = treeToMarkdown(doc);
      if (after !== before) this.writeText(after);
      return result;
    });
  }

  private async acquire() {
    const started = Date.now();
    for (;;) {
      try {
        const fd = openSync(this.lockPath, 'wx');
        writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), by: 'sakuban-cli' }));
        closeSync(fd);
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      try {
        if (Date.now() - statSync(this.lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(this.lockPath);
          continue;
        }
      } catch {
        continue; // lock vanished between attempts
      }
      if (Date.now() - started > LOCK_TIMEOUT_MS) {
        throw new Error(`${this.path} is locked by another writer (${this.lockPath}).`);
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

export const DEFAULT_SPEC_NAME = 'SPEC.md';

/** Resolves the spec path from an explicit flag, $SAKUBAN_SPEC, or ./SPEC.md. */
export function resolveSpecPath(explicit?: string): string {
  return resolve(explicit || process.env.SAKUBAN_SPEC || DEFAULT_SPEC_NAME);
}
