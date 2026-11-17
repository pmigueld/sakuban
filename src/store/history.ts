/**
 * The edits made to chapters that undo and redo can step through. This module only keeps the two
 * stacks; the edits themselves are written back in actions.ts. Nothing here touches the store, so
 * the store can clear it without a cycle.
 */

export interface HistoryEntry {
  /** When the edit was asked for, counting up. Edits to two chapters can land in the other order. */
  seq: number;
  /** The chapter the edit was made to, and its file. */
  key: string;
  path: string;
  /** The chapter text the edit was applied to. */
  before: string;
  /** The chapter text the server answered with after the edit was written. */
  after: string;
  /** The selection when the edit was asked for. Undo goes back to it. */
  selectedBefore: string | null;
  /** The selection when the edit was undone. Redo goes back to it. */
  selectedAfter: string | null;
}

/** How many edits can be undone. The oldest is forgotten first. */
export const HISTORY_LIMIT = 100;

let undoStack: HistoryEntry[] = [];
let redoStack: HistoryEntry[] = [];

function keepLatest(stack: HistoryEntry[]): HistoryEntry[] {
  return stack.length > HISTORY_LIMIT ? stack.slice(stack.length - HISTORY_LIMIT) : stack;
}

/**
 * Records an edit that has just landed, in the order the edits were asked for, so that undo takes
 * back the last thing the author did, not the last write to finish. Anything undone before it can
 * no longer be redone.
 */
export function recordEdit(entry: HistoryEntry): void {
  redoStack = [];
  const at = undoStack.findIndex((other) => other.seq > entry.seq);
  undoStack = keepLatest(at === -1 ? [...undoStack, entry] : [...undoStack.slice(0, at), entry, ...undoStack.slice(at)]);
}

/** Takes the most recent edit off the undo stack. */
export function takeUndo(): HistoryEntry | undefined {
  return undoStack.pop();
}

/** Takes the most recently undone edit off the redo stack. */
export function takeRedo(): HistoryEntry | undefined {
  return redoStack.pop();
}

/** Puts an edit that was just undone onto the redo stack. */
export function pushRedo(entry: HistoryEntry): void {
  redoStack = [...redoStack, entry];
}

/** Puts an edit that was just redone back onto the undo stack, leaving the redo stack alone. */
export function pushUndo(entry: HistoryEntry): void {
  undoStack = keepLatest([...undoStack, entry]);
}

export function clearHistory(): void {
  undoStack = [];
  redoStack = [];
}

/** How many edits can be undone and redone. For tests. */
export function historySize(): { undo: number; redo: number } {
  return { undo: undoStack.length, redo: redoStack.length };
}
