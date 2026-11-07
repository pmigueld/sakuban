import { DocumentState } from '../types';
import { SpecBackend } from './documentSync';
import { treeToMarkdown } from './markdownEngine';

export const BROWSER_STORAGE_KEY = 'sakuban_spec_md_v2';
const LEGACY_JSON_KEY = 'sakuban_document_v1';

/**
 * Stores the spec as Markdown in localStorage. Used when running in a plain browser
 * (or before a file has been opened in the desktop app). Other tabs are notified through
 * the `storage` event, so two windows merge their edits instead of overwriting each other.
 */
export class BrowserBackend implements SpecBackend {
  readonly kind = 'browser' as const;
  readonly label = 'Browser storage';

  constructor(private key: string = BROWSER_STORAGE_KEY) {}

  async read(): Promise<string | null> {
    const text = localStorage.getItem(this.key);
    if (text !== null) return text;
    return this.migrateLegacy();
  }

  async write(text: string): Promise<void> {
    try {
      localStorage.setItem(this.key, text);
    } catch (e) {
      throw new Error(`Could not save to browser storage: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  watch(onChange: () => void): () => void {
    const handler = (event: StorageEvent) => {
      if (event.key === this.key) onChange();
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }

  /** Converts the v1 JSON format into Markdown once, keeping the old entry as a backup. */
  private migrateLegacy(): string | null {
    const legacy = localStorage.getItem(LEGACY_JSON_KEY);
    if (!legacy) return null;
    try {
      const parsed = JSON.parse(legacy) as DocumentState;
      if (!parsed?.cards || Object.keys(parsed.cards).length === 0) return null;
      const text = treeToMarkdown(parsed);
      localStorage.setItem(this.key, text);
      return text;
    } catch {
      return null;
    }
  }
}

/** Triggers a browser download of Markdown content. */
export async function downloadMarkdown(filename: string, content: string): Promise<void> {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.md') ? filename : `${filename}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
