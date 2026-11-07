import { DocumentState } from '../types';
import { DocumentSync, SpecBackend } from './documentSync';
import { ParseDiagnostic } from './markdownEngine';
import { getSampleDocument } from './sampleDocument';
import { BrowserBackend } from './storageAdapter';
import { isDesktop, reopenLastFileBackend } from './desktop';
import { reopenLastHandle } from './browserFile';

/** An open spec: where it lives plus the document as first loaded. */
export interface Session {
  id: number;
  sync: DocumentSync;
  doc: DocumentState;
  warnings: ParseDiagnostic[];
  /** True when the backend was empty and the sample document was used instead. */
  isNew: boolean;
}

let nextSessionId = 1;

export async function openSession(backend: SpecBackend, fallback?: () => DocumentState): Promise<Session> {
  const sync = new DocumentSync(backend);
  const loaded = await sync.load();
  return {
    id: nextSessionId++,
    sync,
    doc: loaded?.doc ?? (fallback ?? getSampleDocument)(),
    warnings: loaded?.warnings ?? [],
    isNew: !loaded,
  };
}

/** Picks the starting backend: the last opened spec file on desktop, browser storage otherwise. */
export async function openInitialSession(): Promise<Session> {
  if (isDesktop()) {
    try {
      const backend = await reopenLastFileBackend();
      if (backend) return await openSession(backend);
    } catch (e) {
      console.warn('Could not reopen the last spec file:', e);
    }
  }
  try {
    const handle = await reopenLastHandle();
    if (handle && (await handle.read()) !== null) return await openSession(handle);
  } catch (e) {
    console.warn('Could not reopen the last spec file:', e);
  }
  return openSession(new BrowserBackend());
}
