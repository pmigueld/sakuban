/** Starts `<program> [args...]`, waits for it, and writes how it ended to `<exit-file>`. Never returns normally: the process exits with the agent's code. */
export function runWrapper(argv: string[]): void;
