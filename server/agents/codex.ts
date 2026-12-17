import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexCounts, type CodexParser } from '../runs/parsers.ts';
import { reportedVersion, toolNotInstalled, type AgentAdapter } from './types.ts';

export const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const MODELS_TTL_MS = 10 * 60_000;
const listedModels = new Map<string, { at: number; value: Promise<string[]> }>();

function parseModels(output: string | null): string[] {
  try {
    const models = JSON.parse(output ?? '').models;
    if (!Array.isArray(models)) return [];
    return models.filter((m) => m?.visibility === 'list' && typeof m.slug === 'string' && m.slug).map((m) => m.slug);
  } catch {
    return [];
  }
}

async function sessionFile(root: string, id: string): Promise<string | null> {
  let remaining = 4096;
  async function search(folder: string, depth: number): Promise<string | null> {
    if (--remaining < 0) return null;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    if (depth === 3) {
      const file = entries.find((entry) => entry.isFile() && entry.name.endsWith(`-${id}.jsonl`));
      return file ? join(folder, file.name) : null;
    }
    const pattern = depth === 0 ? /^\d{4}$/ : /^\d{2}$/;
    const dates = entries.filter((entry) => entry.isDirectory() && pattern.test(entry.name)).map((entry) => entry.name);
    for (const date of dates.sort().reverse()) {
      const found = await search(join(folder, date), depth + 1);
      if (found || remaining <= 0) return found;
    }
    return null;
  }
  return search(root, 0);
}

async function sessionRecord(file: string, sinceMs: number | null) {
  let baseline: Record<string, number> | undefined;
  let last: Record<string, number> | undefined;
  let model: string | null = null;
  let turns = 0;
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof entry?.timestamp !== 'string') continue;
    const time = Date.parse(entry.timestamp);
    if (!Number.isFinite(time)) continue;
    const before = sinceMs !== null && time < sinceMs;
    const payload = entry.payload;
    if (!before && entry.type === 'turn_context' && typeof payload?.model === 'string') model = payload.model;
    if (entry.type !== 'event_msg' || payload?.type !== 'token_count') continue;
    const counts = payload.info?.total_token_usage;
    if (!Number.isFinite(counts?.total_tokens)) continue;
    if (before) baseline = counts;
    else {
      if (counts.total_tokens > (last?.total_tokens ?? baseline?.total_tokens ?? 0)) turns++;
      last = counts;
    }
  }
  return last ? { counts: codexCounts(last, baseline), turns, model } : null;
}

export const codexAdapter: AgentAdapter = {
  parser: 'codex-json',
  capabilities: { resumeSession: true, presetSessionId: false, reportsUsage: true, readBack: true, isolation: ['off'] },
  defaultIsolation: 'off',
  defaultModel: () => null,
  notFound: toolNotInstalled,

  async probeVersion(_executable, run) {
    return reportedVersion(await run(['--version'], 10_000));
  },

  listModels(executable, run) {
    const cached = listedModels.get(executable);
    if (cached && Date.now() - cached.at < MODELS_TTL_MS) return cached.value;
    const value = run(['debug', 'models', '--bundled'], 30_000).then(parseModels, () => []);
    listedModels.set(executable, { at: Date.now(), value });
    void value.then((models) => {
      if (!models.length && listedModels.get(executable)?.value === value) listedModels.delete(executable);
    });
    return value;
  },

  buildLaunch(spec, input) {
    const { sandbox, extraArgs } = spec.config;
    const mode = sandbox === 'read-only' || sandbox === 'danger-full-access' ? sandbox : 'workspace-write';
    const argv = [spec.program, 'exec'];
    if (input.resume) {
      if (!input.sessionId) throw new Error('Continuing a Codex run needs a session id');
      argv.push('resume', '--json', '-c', `sandbox_mode="${mode}"`);
    } else {
      argv.push('--json', '--sandbox', mode);
    }
    argv.push('-c', 'approval_policy="never"');
    if (input.model) argv.push('-m', input.model);
    if (input.effort) argv.push('-c', `model_reasoning_effort="${input.effort}"`);
    if (Array.isArray(extraArgs)) argv.push(...extraArgs.filter((arg) => typeof arg === 'string'));
    if (input.resume && input.sessionId) argv.push(input.sessionId);
    argv.push('-');
    return { argv, display: [...argv], stdin: true };
  },

  async readBack({ env, sessionId, sinceMs, parser }) {
    if (parser.kind !== 'codex-json' || !sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      return 'skipped';
    }
    const codex = parser as CodexParser;
    const home = env.CODEX_HOME || join(homedir(), '.codex');
    const file = await sessionFile(join(home, 'sessions'), sessionId);
    const record = file ? await sessionRecord(file, sinceMs).catch(() => undefined) : undefined;
    if (!record) {
      if (sinceMs !== null) codex.forgetUsage();
      return record === null ? 'unparsable' : 'unreadable';
    }
    codex.applySessionRecord(record);
    return 'read';
  },
};
