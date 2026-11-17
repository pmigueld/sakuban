/**
 * What one agent is and can do, declared by its adapter. The engine asks these questions and never
 * which agent it is, so adding an agent is adding an adapter.
 */
import type { AgentParser } from '../runs/parsers.ts';
import type { ParserKind, PromptMode } from '../agents.ts';
import type { AgentConfig } from '../context.ts';

/** What an agent can do, as its adapter declares it. Never inferred from the agent's name. */
export interface AgentCapabilities {
  /** A finished run can be carried on in the same agent session (continue and resume). */
  resumeSession: boolean;
  /** Sakuban chooses the session id before the agent starts; otherwise the agent reports its own. */
  presetSessionId: boolean;
  /** Its output reports token usage. */
  reportsUsage: boolean;
  /** It keeps its own record of a session, read back once it exits for authoritative usage. */
  readBack: boolean;
}

/** Everything needed to start one agent, resolved from built-in defaults and the author's config. */
export interface AgentSpec {
  id: string;
  label: string;
  /** Executable name (looked up on PATH) or absolute path. */
  program: string;
  /** How this agent is found and started, how its output is read, and what it can do. */
  adapter: AgentAdapter;
  prompt: PromptMode;
  staticModels: string[];
  efforts: string[];
  config: AgentConfig;
}

export interface LaunchInput {
  model: string | null;
  effort: string | null;
  /** Session to create (Claude Code) or continue. */
  sessionId: string | null;
  /** True to continue `sessionId` instead of starting a session. */
  resume: boolean;
  /** Absolute path of the file holding what the agent is given. */
  promptFile: string;
  /** What the agent is given: the compiled context, or a continuation note. */
  prompt: string;
}

export interface LaunchPlan {
  /** Program and arguments, exactly as spawned. */
  argv: string[];
  /** The same, with the prompt replaced by a placeholder: what is recorded on the run. */
  display: string[];
  /** Feed the prompt file on standard input. */
  stdin: boolean;
}

/** Runs a program with arguments and answers its standard output, or null when it could not run. */
export type RunExecutable = (args: string[], timeoutMs: number) => Promise<string | null>;

/** What came of reading an agent's own record of a finished session. */
export type ReadBackOutcome = 'read' | 'unreadable' | 'unparsable' | 'skipped';

/** Everything the agent's own record of a session is read with. */
export interface ReadBackInput {
  /** Absolute path of the agent's executable. */
  executable: string;
  /** The folder the agent ran in: its own commands belong to the run's worktree. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The session to read, as the output reported it or as the run recorded it. */
  sessionId: string | null;
  /** Only this run's messages, from this moment on, when the session was continued; null for all. */
  sinceMs: number | null;
  /** The parser the run's output went through; the record replaces the usage it took from it. */
  parser: AgentParser;
}

/**
 * One agent. How it is found and started, how its output is read, and what it can do, all in one
 * place, so nothing outside has to know which agent it is.
 */
export interface AgentAdapter {
  /** How its output is read. */
  readonly parser: ParserKind;
  readonly capabilities: AgentCapabilities;
  /** The command line for one run, from the agent's spec and the author's choices. */
  buildLaunch(spec: AgentSpec, input: LaunchInput): LaunchPlan;
  /** The model a run gets when the author names none. */
  defaultModel(spec: AgentSpec): string | null;
  /** What to tell the author when its program is not on PATH. */
  notFound(program: string): string;
  /** The version it reports, for the agent list; absent when it does not report one. */
  probeVersion?(executable: string, run: RunExecutable): Promise<string | null>;
  /** The models it can list itself; absent when its models are the ones its config names. */
  listModels?(executable: string, run: RunExecutable): Promise<string[]>;
  /** Reads its own record of a finished session, for authoritative usage. */
  readBack?(input: ReadBackInput): Promise<ReadBackOutcome>;
}

/** The version a tool names in its `--version` answer. */
export function reportedVersion(output: string | null): string | null {
  return output?.match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0] ?? null;
}

/** What to tell the author when a tool Sakuban knows is not installed. */
export function toolNotInstalled(program: string): string {
  return `\`${program}\` was not found on PATH. Install it, or start Sakuban from a shell where it is available.`;
}
