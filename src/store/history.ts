export interface HistoryEntry {
  seq: number;
  key: string;
  path: string;
  before: string;
  after: string;
  selectedBefore: string | null;
  selectedAfter: string | null;
}

export const HISTORY_LIMIT = 100;

let undoStack: HistoryEntry[] = [];
let redoStack: HistoryEntry[] = [];
let lastTurn: Promise<unknown> = Promise.resolve();

export function takeHistoryTurn<T>(step: () => Promise<T>): Promise<T> {
  const turn = lastTurn.then(step);
  lastTurn = turn.catch(() => undefined);
  return turn;
}

export function afterHistoryTurns<T>(work: () => Promise<T>): Promise<T> {
  return lastTurn.then(work);
}

function keepLatest(stack: HistoryEntry[]): HistoryEntry[] {
  return stack.length > HISTORY_LIMIT ? stack.slice(stack.length - HISTORY_LIMIT) : stack;
}

export function recordEdit(entry: HistoryEntry): void {
  redoStack = [];
  const at = undoStack.findIndex((other) => other.seq > entry.seq);
  undoStack = keepLatest(at === -1 ? [...undoStack, entry] : [...undoStack.slice(0, at), entry, ...undoStack.slice(at)]);
}

export function takeUndo(): HistoryEntry | undefined {
  return undoStack.pop();
}

export function takeRedo(): HistoryEntry | undefined {
  return redoStack.pop();
}

export function pushRedo(entry: HistoryEntry): void {
  redoStack = [...redoStack, entry];
}

export function pushUndo(entry: HistoryEntry): void {
  undoStack = keepLatest([...undoStack, entry]);
}

export function clearHistory(): void {
  undoStack = [];
  redoStack = [];
}

export function historySize(): { undo: number; redo: number } {
  return { undo: undoStack.length, redo: redoStack.length };
}
