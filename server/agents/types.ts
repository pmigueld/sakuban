import type { IsolationMode } from '../../src/core/types.ts';
import type { AgentParser } from '../runs/parsers.ts';
import type { ParserKind, PromptMode } from '../agents.ts';
import type { AgentConfig } from '../context.ts';

interface AgentCapabilities {
  resumeSession: boolean;
  presetSessionId: boolean;
  reportsUsage: boolean;
  readBack: boolean;
  isolation: readonly IsolationMode[];
}

export type LaunchIsolation =
  | { mode: 'off'; sessionDir?: string }
  | { mode: 'container'; extensionFile: string; sessionDir: string }
  | { mode: 'sandbox' };

export interface AgentSpec {
  id: string;
  label: string;
  program: string;
  adapter: AgentAdapter;
  prompt: PromptMode;
  staticModels: string[];
  efforts: string[];
  config: AgentConfig;
  isolation: IsolationMode;
}

export interface LaunchInput {
  model: string | null;
  effort: string | null;
  sessionId: string | null;
  resume: boolean;
  promptFile: string;
  prompt: string;
  isolation: LaunchIsolation;
}

export interface LaunchPlan {
  argv: string[];
  display: string[];
  stdin: boolean;
}

type RunExecutable = (args: string[], timeoutMs: number) => Promise<string | null>;

type ReadBackOutcome = 'read' | 'unreadable' | 'unparsable' | 'skipped';

interface ReadBackInput {
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  sessionId: string | null;
  sinceMs: number | null;
  parser: AgentParser;
}

export interface AgentAdapter {
  readonly parser: ParserKind;
  readonly capabilities: AgentCapabilities;
  readonly defaultIsolation: IsolationMode;
  readonly env?: Readonly<Record<string, string>>;
  probeBillingNote?(executable: string, run: RunExecutable): Promise<string | null>;
  buildLaunch(spec: AgentSpec, input: LaunchInput): LaunchPlan;
  defaultModel(spec: AgentSpec): string | null;
  notFound(program: string): string;
  probeVersion?(executable: string, run: RunExecutable): Promise<string | null>;
  listModels?(executable: string, run: RunExecutable): Promise<string[]>;
  readBack?(input: ReadBackInput): Promise<ReadBackOutcome>;
}

export function reportedVersion(output: string | null): string | null {
  return output?.match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0] ?? null;
}

export function toolNotInstalled(program: string): string {
  return `\`${program}\` was not found on PATH. Install it, or start Sakuban from a shell where it is available.`;
}
