import { DocumentState, StorageAdapter } from '../types';
import { markdownToTree, treeToMarkdown } from './markdownEngine';
import { getSampleDocument } from './sampleDocument';

const STORAGE_KEY = 'sakuban_document_v1';

export class LocalStorageAdapter implements StorageAdapter {
  async loadDocument(): Promise<DocumentState | null> {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) {
        return getSampleDocument();
      }
      const parsed = JSON.parse(saved);
      if (parsed && parsed.cards && Object.keys(parsed.cards).length > 0) {
        return parsed as DocumentState;
      }
      return getSampleDocument();
    } catch (e) {
      console.warn('Failed to parse saved document from localStorage, falling back to sample:', e);
      return getSampleDocument();
    }
  }

  async saveDocument(doc: DocumentState): Promise<void> {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(doc));
    } catch (e) {
      console.error('Failed to save document to localStorage:', e);
    }
  }

  async exportMarkdown(filename: string, content: string): Promise<void> {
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

  async importMarkdown(): Promise<string | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.md,text/markdown,text/plain';
      input.onchange = (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        const reader = new FileReader();
        reader.onload = (event) => {
          const content = event.target?.result;
          if (typeof content === 'string') {
            resolve(content);
          } else {
            resolve(null);
          }
        };
        reader.onerror = () => resolve(null);
        reader.readAsText(file);
      };
      input.click();
    });
  }
}

/**
 * Phase 2 Native Desktop Bridge (Tauri v2 / Bun compatibility)
 * When running under Tauri v2, window.__TAURI_INTERNALS__ exists.
 */
export function createDefaultStorageAdapter(): StorageAdapter {
  // If in future Tauri desktop shell:
  // if (typeof window !== 'undefined' && ('__TAURI__' in window || '__TAURI_INTERNALS__' in window)) { ... }
  return new LocalStorageAdapter();
}
