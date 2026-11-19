/**
 * What one agent is and can do, declared by its adapter. The engine asks these questions and never
 * which agent it is, so adding an agent is adding an adapter.
 */
import type { IsolationMode } from '../../src/core/types.ts';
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
  /**
   * The isolation modes its runs can use, see spec/03-execution.md#isolation; always includes
   * `off`. `container` means the agent can send its tools into a container while it stays on the
   * machine; `sandbox` means it can run whole inside a Docker Sandbox.
   */
  isolation: readonly IsolationMode[];
}

/**
 * What a launch is told about where its run works. The engine makes the container or sandbox; the
 * adapter only adds what its agent needs to be told on its command line.
 */
export type LaunchIsolation =
  /**
   * `sessionDir`, when given, is where an agent that keeps sessions of its own must put them,
   * outside the workspace: a workspace's settings must never choose that folder.
   */
  | { mode: 'off'; sessionDir?: string }
  /** The agent stays on the machine and loads `extensionFile`, which sends its tools into the run's container. */
  | { mode: 'container'; extensionFile: string; sessionDir: string }
  /** The command line is run inside the run's sandbox, where the agent's program is its plain name. */
  | { mode: 'sandbox' };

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
  /** Where its runs work: the author's choice, or the adapter's default. Not necessarily supported; see `isolationProblem`. */
  isolation: IsolationMode;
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
  /** Where the run works. Adapters that support only `off` can ignore it. */
  isolation: LaunchIsolation;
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
  /** The isolation its runs get when the author names none; one of `capabilities.isolation`. */
  readonly defaultIsolation: IsolationMode;
  /**
   * A warning the agent itself gives about how its sign-in is billed, found by asking it; null
   * when it gives none. Absent when the agent never gives one.
   */
  probeBillingNote?(executable: string, run: RunExecutable): Promise<string | null>;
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
