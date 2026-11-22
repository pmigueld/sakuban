export interface FoundComment {
  line: number;
  endLine: number;
  ownLines: boolean;
  text: string;
}

export interface FileReport {
  comments: FoundComment[];
  lines: number;
  wholeLines: number;
}

export interface RatchetChange {
  file: string;
  allowed: number;
  now: number;
}

export const RATCHET_FILE: string;
export function isDirective(body: string): boolean;
export function commentsIn(path: string, text: string): Array<{ start: number; end: number; body: string }> | null;
export function inspect(path: string, text: string): FileReport | null;
export function strip(path: string, text: string): string;
export function survey(files?: string[]): Record<string, FileReport>;
export function compare(report: Record<string, FileReport>, ratchet: Record<string, number>): { worse: RatchetChange[]; better: RatchetChange[] };
