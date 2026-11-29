import { IncomingEntry, ProposalDecision, SpecFileData, chapterKeyOf, listProposals } from '../../core';
import { useApp, type AppState } from '../../store/store';

export interface IncomingView {
  sections: Map<string, IncomingEntry[]>;
  chapters: Map<string, IncomingEntry[]>;
  created: Map<string, IncomingEntry[]>;
  beyond: Set<string>;
}

const EMPTY: IncomingView = { sections: new Map(), chapters: new Map(), created: new Map(), beyond: new Set() };

function add(map: Map<string, IncomingEntry[]>, key: string, entry: IncomingEntry): void {
  const list = map.get(key) ?? [];
  if (!list.some((known) => known.id === entry.id)) list.push(entry);
  map.set(key, list);
}

function compute(
  files: SpecFileData[],
  entries: IncomingEntry[],
  decisions: Record<string, Record<string, ProposalDecision>>
): IncomingView {
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  const view: IncomingView = { sections: new Map(), chapters: new Map(), created: new Map(), beyond: new Set() };
  for (const entry of entries) {
    const decided = decisions[entry.id] ?? {};
    const set = listProposals([{ path: entry.path, base: entry.base, proposed: entry.proposed }], (path) => byPath.get(path) ?? null);
    const open = set.proposals.filter((proposal) => decided[proposal.key] === undefined);
    const beyondOpen = set.beyond.length > 0 && decided.beyond === undefined;
    if (beyondOpen) view.beyond.add(entry.id);
    if (!byPath.has(entry.path)) {
      if (entry.proposed !== null && (open.length > 0 || beyondOpen)) add(view.created, entry.path, entry);
      if (open.length > 0 || beyondOpen) add(view.chapters, entry.path, entry);
      continue;
    }
    for (const proposal of open) {
      if (proposal.kind === 'remove-chapter') add(view.chapters, proposal.path, entry);
      else if (proposal.kind === 'new-chapter') add(view.created, proposal.path, entry);
      else if (proposal.kind === 'add' && proposal.beforeId !== null) add(view.sections, `${chapterKeyOf(proposal.path)}#${proposal.beforeId}`, entry);
      else if (proposal.kind === 'add') add(view.chapters, entry.path, entry);
      else if (proposal.sectionId !== null) add(view.sections, `${chapterKeyOf(proposal.path)}#${proposal.sectionId}`, entry);
      else add(view.chapters, entry.path, entry);
    }
    if (beyondOpen) add(view.chapters, entry.path, entry);
  }
  return view;
}

let cached: { files: SpecFileData[]; entries: IncomingEntry[]; decisions: Record<string, Record<string, ProposalDecision>>; view: IncomingView } | null = null;

export function incomingViewOf(state: Pick<AppState, 'files' | 'incoming' | 'incomingDecisions'>): IncomingView {
  const { files, incoming: entries, incomingDecisions: decisions } = state;
  if (entries === null) return EMPTY;
  if (cached && cached.files === files && cached.entries === entries && cached.decisions === decisions) return cached.view;
  const view = compute(files, entries, decisions);
  cached = { files, entries, decisions, view };
  return view;
}

export function useIncomingView(): IncomingView {
  return useApp(incomingViewOf);
}

export function useIncomingCount(sectionRef: string): number {
  return useApp((state) => incomingViewOf(state).sections.get(sectionRef)?.length ?? 0);
}
