// Starts an agent and records how it ended, so the result survives a Sakuban restart.
//
// The wrapper is started detached, as the leader of its own process group, with standard input
// and output already pointing at the run's files. The agent inherits them. Stopping a run signals
// the whole group; the wrapper forwards the signal, waits for the agent and then writes the file.
// No shell is involved: the program and its arguments are passed through as given.
//
// This module has no effect when imported. `wrapper.mjs` runs it under Node; the desktop helper,
// which is a single executable with no script beside it, runs it when started in wrapper mode.
import { spawn } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';

/** @param {string[]} argv `<exit-file> <program> [args...]` */
export function runWrapper(argv) {
  const [exitFile, program, ...args] = argv;
  let written = false;

  function record(result) {
    if (written) return;
    written = true;
    const temp = `${exitFile}.tmp`;
    writeFileSync(temp, JSON.stringify({ ...result, at: new Date().toISOString() }));
    renameSync(temp, exitFile);
  }

  if (!exitFile || !program) {
    process.stderr.write('usage: wrapper <exit-file> <program> [args...]\n');
    process.exit(2);
  }

  const child = spawn(program, args, { stdio: 'inherit' });

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {
        // Already gone.
      }
    });
  }

  child.on('error', (error) => {
    record({ code: null, signal: null, error: error.message });
    process.exit(127);
  });

  child.on('exit', (code, signal) => {
    record({ code, signal });
    process.exit(code ?? 1);
  });
}
