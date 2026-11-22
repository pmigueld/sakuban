import { spawn } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';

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
      } catch {}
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
