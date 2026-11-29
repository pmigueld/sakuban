import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listProposals } from '../../src/core/proposals.ts';
import { INCOMING_BEYOND, type IncomingEntry, type IncomingListing, type ProposalDecision } from '../../src/core/types.ts';
import { HttpError, type ServerContext } from '../context.ts';
import { serial } from '../serial.ts';

export const WHILE_SAVING = 'a program that wrote while Sakuban saved';

const MAX_ENTRIES = 200;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_WHO = 120;
const MAX_KEY = 1000;
const MAX_DECISIONS = 5000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export interface IncomingDraft {
  path: string;
  base: string | null;
  proposed: string | null;
  who: string;
  rescue?: boolean;
}

type Decisions = Map<string, Map<string, ProposalDecision>>;

export function incomingFolder(ctx: ServerContext): string {
  return join(ctx.stateDir, 'incoming');
}

function decisionsFile(ctx: ServerContext): string {
  return join(ctx.stateDir, 'incoming-decisions.json');
}

function entryFile(ctx: ServerContext, id: string): string {
  return join(incomingFolder(ctx), `${id}.json`);
}

function pathProblem(path: string): string | null {
  if (path.length === 0 || path.length > 4096) return 'path must name a chapter inside the specification folder';
  if (path.includes('\0') || path.includes('\\')) return 'path must be relative to the specification folder';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'path must be relative to the specification folder';
  if (path.split('/').some((part) => part === '' || part === '..' || part.startsWith('.'))) {
    return 'path may not leave the specification folder or name hidden files';
  }
  if (!/\.md$/i.test(path)) return 'chapters must be .md files';
  return null;
}

function whoProblem(who: string): string | null {
  if (who.length === 0 || who.length > MAX_WHO) return `who must be a label of 1 to ${MAX_WHO} characters`;
  if (who !== who.trim() || /[\0\r\n]/.test(who)) return 'who must be one short line without leading or trailing spaces';
  return null;
}

function textTooLarge(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES;
}

function shaped(raw: unknown, id: string): IncomingEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const { path, base, proposed, who, when } = value;
  if (typeof path !== 'string' || pathProblem(path)) return null;
  if (base !== null && typeof base !== 'string') return null;
  if (proposed !== null && typeof proposed !== 'string') return null;
  if (base === null && proposed === null) return null;
  if (typeof who !== 'string' || whoProblem(who)) return null;
  if (typeof when !== 'string' || Number.isNaN(Date.parse(when))) return null;
  return { id, path, base, proposed, who, when };
}

function entryNames(ctx: ServerContext): string[] {
  try {
    return readdirSync(incomingFolder(ctx));
  } catch {
    return [];
  }
}

export function readQueue(ctx: ServerContext): IncomingEntry[] {
  const found: IncomingEntry[] = [];
  for (const name of entryNames(ctx)) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    if (!ID_PATTERN.test(id)) continue;
    const file = join(incomingFolder(ctx), name);
    try {
      if (statSync(file).size > MAX_ENTRY_BYTES) continue;
      const entry = shaped(JSON.parse(readFileSync(file, 'utf8')), id);
      if (!entry) continue;
      if (entry.base !== null && textTooLarge(entry.base)) continue;
      if (entry.proposed !== null && textTooLarge(entry.proposed)) continue;
      found.push(entry);
    } catch {}
  }
  return found.sort((a, b) => (a.when === b.when ? a.id.localeCompare(b.id) : a.when.localeCompare(b.when)));
}

export function enqueueIncoming(ctx: ServerContext, draft: IncomingDraft): IncomingEntry {
  const problem = pathProblem(draft.path);
  if (problem) throw new HttpError(400, problem);
  if (draft.base !== null && typeof draft.base !== 'string') throw new HttpError(400, 'base must be the chapter text or null');
  if (draft.proposed !== null && typeof draft.proposed !== 'string') throw new HttpError(400, 'proposed must be the chapter text or null');
  if (draft.base === null && draft.proposed === null) throw new HttpError(400, 'There is no chapter to remove and no text to add');
  const who = whoProblem(draft.who);
  if (who) throw new HttpError(400, who);
  if (draft.base === draft.proposed) throw new HttpError(409, `That text is the same as ${draft.path}, so there is nothing to queue.`);
  if (draft.base !== null && textTooLarge(draft.base)) throw new HttpError(413, `The chapter text is larger than the ${MAX_TEXT_BYTES / (1024 * 1024)} MiB the queue holds.`);
  if (draft.proposed !== null && textTooLarge(draft.proposed)) throw new HttpError(413, `The proposed text is larger than the ${MAX_TEXT_BYTES / (1024 * 1024)} MiB the queue holds.`);
  if (!draft.rescue && readQueue(ctx).length >= MAX_ENTRIES) {
    throw new HttpError(429, `The queue of outside changes is full (${MAX_ENTRIES} entries). Review it in Sakuban before queueing more.`);
  }
  const id = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
  const entry: IncomingEntry = { id, path: draft.path, base: draft.base, proposed: draft.proposed, who: draft.who, when: new Date().toISOString() };
  mkdirSync(incomingFolder(ctx), { recursive: true });
  writeAtomically(entryFile(ctx, id), `${JSON.stringify(entry, null, 2)}\n`);
  return entry;
}

function readDecisions(ctx: ServerContext): Decisions {
  const all: Decisions = new Map();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(decisionsFile(ctx), 'utf8'));
  } catch {
    return all;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return all;
  for (const [id, entries] of Object.entries(raw as Record<string, unknown>)) {
    if (!ID_PATTERN.test(id) || !entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const decisions = new Map<string, ProposalDecision>();
    for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
      if ((value === 'accepted' || value === 'declined') && key.length > 0 && key.length <= MAX_KEY) decisions.set(key, value);
    }
    if (decisions.size > 0) all.set(id, decisions);
  }
  return all;
}

function writeAtomically(file: string, text: string): void {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function writeDecisions(ctx: ServerContext, all: Decisions): void {
  mkdirSync(ctx.stateDir, { recursive: true });
  const shapedValue = Object.fromEntries([...all].map(([id, decisions]) => [id, Object.fromEntries(decisions)]));
  writeAtomically(decisionsFile(ctx), `${JSON.stringify(shapedValue, null, 2)}\n`);
}

function decisionObject(all: Decisions): Record<string, Record<string, ProposalDecision>> {
  return Object.fromEntries([...all].map(([id, decisions]) => [id, Object.fromEntries(decisions)]));
}

function listingLocked(ctx: ServerContext, current: (path: string) => string | null): IncomingListing {
  const entries = readQueue(ctx);
  const all = readDecisions(ctx);
  const kept: IncomingEntry[] = [];
  let changed = false;
  for (const entry of entries) {
    const set = listProposals([{ path: entry.path, base: entry.base, proposed: entry.proposed }], current);
    const decisions = all.get(entry.id);
    const open = set.proposals.filter((proposal) => !decisions?.has(proposal.key));
    const beyondOpen = set.beyond.length > 0 && !decisions?.has(INCOMING_BEYOND);
    if (open.length === 0 && !beyondOpen) {
      rmSync(entryFile(ctx, entry.id), { force: true });
      all.delete(entry.id);
      changed = true;
      continue;
    }
    kept.push(entry);
  }
  const known = new Set(kept.map((entry) => entry.id));
  for (const id of [...all.keys()]) {
    if (!known.has(id)) {
      all.delete(id);
      changed = true;
    }
  }
  if (changed) writeDecisions(ctx, all);
  return { entries: kept, decisions: decisionObject(all) };
}

export function listIncoming(ctx: ServerContext, current: (path: string) => string | null): Promise<IncomingListing> {
  return serial(`incoming:${ctx.stateDir}`, async () => listingLocked(ctx, current));
}

export function decideIncoming(
  ctx: ServerContext,
  idInput: unknown,
  body: unknown,
  current: (path: string) => string | null
): Promise<IncomingListing> {
  if (typeof idInput !== 'string' || !ID_PATTERN.test(idInput)) throw new HttpError(400, 'id must name a queued change');
  const { key, decision } = (body ?? {}) as Record<string, unknown>;
  if (typeof key !== 'string' || key === '' || key.length > MAX_KEY) throw new HttpError(400, 'key must name a proposal');
  if (decision !== null && decision !== 'accepted' && decision !== 'declined') {
    throw new HttpError(400, 'decision must be "accepted", "declined" or null');
  }
  return serial(`incoming:${ctx.stateDir}`, async () => {
    if (!readQueue(ctx).some((entry) => entry.id === idInput)) throw new HttpError(404, `There is no queued change ${idInput}`);
    const all = readDecisions(ctx);
    const decisions = new Map(all.get(idInput) ?? []);
    decisions.delete(key);
    if (decision !== null) decisions.set(key, decision);
    if (decisions.size > MAX_DECISIONS) throw new HttpError(400, 'Too many decisions are recorded for this change');
    if (decisions.size === 0) all.delete(idInput);
    else all.set(idInput, decisions);
    writeDecisions(ctx, all);
    return listingLocked(ctx, current);
  });
}

export function incomingMark(ctx: ServerContext): string {
  const names = entryNames(ctx).filter((name) => name.endsWith('.json')).sort();
  let decisions = '';
  try {
    const info = statSync(decisionsFile(ctx));
    decisions = `${info.size}:${info.mtimeMs}`;
  } catch {}
  return `${names.join('\n')}|${decisions}`;
}
