/**
 * What the agent studio needs from the machine it runs on: run programs, stream long-running
 * ones, and read/write text files confined to a folder.
 *
 * The desktop app implements it with Tauri commands (`tauriStudioHost`); tests implement it
 * with Node's child_process and fs against real git repositories.
 */

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunOptions {
  stdin?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface SpawnedProcess {
  /** Resolves with the exit code once the process ends. */
  done: Promise<number | null>;
  kill: () => Promise<void>;
}

export interface StudioHost {
  run(program: string, args: string[], cwd: string, options?: RunOptions): Promise<ProcessResult>;
  spawn(
    program: string,
    args: string[],
    cwd: string,
    onLine: (line: string, stream: 'stdout' | 'stderr') => void,
    options?: Omit<RunOptions, 'timeoutMs'>
  ): Promise<SpawnedProcess>;
  /** Reads a text file inside `root`; null when it does not exist. */
  readFile(root: string, path: string): Promise<string | null>;
  /** Writes a text file inside `root`, creating folders as needed. */
  writeFile(root: string, path: string, text: string): Promise<void>;
}

/** Desktop implementation backed by the Rust commands in `src-tauri/src/process.rs`. */
export function createTauriStudioHost(): StudioHost {
  const core = () => import('@tauri-apps/api/core');
  let nextId = 0;
  return {
    async run(program, args, cwd, options = {}) {
      const { invoke } = await core();
      return invoke<ProcessResult>('run_process', {
        program,
        args,
        cwd,
        stdin: options.stdin ?? null,
        env: options.env ?? null,
        timeoutMs: options.timeoutMs ?? null,
      });
    },
    async spawn(program, args, cwd, onLine, options = {}) {
      const { invoke } = await core();
      const { listen } = await import('@tauri-apps/api/event');
      const id = `proc-${Date.now()}-${nextId++}`;
      let resolveDone: (code: number | null) => void = () => {};
      const done = new Promise<number | null>((r) => (resolveDone = r));
      const unlistenOutput = await listen<{ id: string; stream: 'stdout' | 'stderr'; line: string }>(
        'process-output',
        (e) => e.payload.id === id && onLine(e.payload.line, e.payload.stream)
      );
      const unlistenExit = await listen<{ id: string; code: number | null }>('process-exit', (e) => {
        if (e.payload.id !== id) return;
        unlistenOutput();
        unlistenExit();
        resolveDone(e.payload.code);
      });
      try {
        await invoke('spawn_process', { id, program, args, cwd, stdin: options.stdin ?? null, env: options.env ?? null });
      } catch (e) {
        unlistenOutput();
        unlistenExit();
        throw e;
      }
      return {
        done,
        kill: async () => {
          await invoke('kill_process', { id });
        },
      };
    },
    async readFile(root, path) {
      const { invoke } = await core();
      return invoke<string | null>('read_text_file', { root, path });
    },
    async writeFile(root, path, text) {
      const { invoke } = await core();
      await invoke('write_text_file', { root, path, text });
    },
  };
}
