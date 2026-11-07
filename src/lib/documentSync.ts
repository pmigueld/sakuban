import { DocumentState } from '../types';
import { ParseDiagnostic, parseSpecMarkdown, treeToMarkdown } from './markdownEngine';
import { mergeDocuments } from './specOps';

/**
 * Where a spec document lives. The Markdown text is always the source of truth;
 * backends only move text around.
 */
export interface SpecBackend {
  /** browser: local storage; file: a path (desktop); handle: a file opened through the browser. */
  readonly kind: 'browser' | 'file' | 'handle';
  /** Human-readable location, e.g. an absolute file path or "Browser storage". */
  readonly label: string;
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  /** Notifies when the underlying text may have changed outside this window. */
  watch?(onChange: () => void): () => void;
  /** Cross-process exclusive section around read-modify-write (shared with the CLI). */
  withLock?<T>(fn: () => Promise<T>): Promise<T>;
}

export interface SyncResult {
  doc: DocumentState;
  /** Fields both sides edited; local edits won. */
  conflicts: string[];
  /** True when the stored document differs from what this window last saw. */
  externalChange: boolean;
}

export interface LoadResult {
  doc: DocumentState;
  warnings: ParseDiagnostic[];
}

/**
 * Keeps an in-memory document in step with a backend. Saves are three-way merged against
 * the last version this window read or wrote, so concurrent edits by agents (via the CLI or
 * MCP server) and by the app are combined instead of overwritten.
 */
export class DocumentSync {
  private base: DocumentState | null = null;
  private lastText: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly backend: SpecBackend) {}

  async load(): Promise<LoadResult | null> {
    return this.serialized(async () => {
      const text = await this.backend.read();
      if (text === null) return null;
      const result = parseSpecMarkdown(text);
      this.base = result.doc;
      this.lastText = text;
      return result;
    });
  }

  /** Persists `mine`, merging in any changes that landed in the backend since the last sync. */
  save(mine: DocumentState): Promise<SyncResult> {
    return this.serialized(() => this.locked(() => this.reconcile(mine, true)));
  }

  /**
   * Pulls external changes into `mine` without writing unless local edits had to be merged.
   * Returns null when nothing changed externally.
   */
  refresh(mine: DocumentState): Promise<SyncResult | null> {
    return this.serialized(() =>
      this.locked(async () => {
        const text = await this.backend.read();
        if (text === this.lastText) return null;
        return this.reconcile(mine, false, text);
      })
    );
  }

  subscribe(onChange: () => void): () => void {
    return this.backend.watch ? this.backend.watch(onChange) : () => {};
  }

  private async reconcile(mine: DocumentState, alwaysWrite: boolean, preread?: string | null): Promise<SyncResult> {
    const theirsText = preread !== undefined ? preread : await this.backend.read();
    const externalChange = theirsText !== null && theirsText !== this.lastText;

    let doc = mine;
    let conflicts: string[] = [];
    // Write when saving, or when merging produced something the backend doesn't have yet.
    let shouldWrite = alwaysWrite;
    if (externalChange) {
      const theirs = parseSpecMarkdown(theirsText!).doc;
      const merged = mergeDocuments(this.base ?? theirs, mine, theirs);
      doc = merged.doc;
      conflicts = merged.conflicts;
      shouldWrite = treeToMarkdown(doc) !== treeToMarkdown(theirs);
    }

    const text = treeToMarkdown(doc);
    if (shouldWrite && text !== theirsText) {
      await this.backend.write(text);
      this.lastText = text;
    } else {
      this.lastText = theirsText ?? text;
    }
    this.base = doc;
    return { doc, conflicts, externalChange };
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return this.backend.withLock ? this.backend.withLock(fn) : fn();
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
