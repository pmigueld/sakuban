declare module '@earendil-works/pi-coding-agent' {
  export interface ExtensionContext {
    readonly cwd: string;
  }

  export interface ToolDefinition {
    readonly name: string;
    readonly label: string;
    readonly description: string;
    readonly parameters: unknown;
    execute(
      toolCallId: string,
      params: unknown,
      signal?: AbortSignal,
      onUpdate?: unknown,
      ctx?: ExtensionContext,
    ): Promise<unknown>;
  }

  export interface ReadOperations {
    readFile: (absolutePath: string) => Promise<Buffer>;
    access: (absolutePath: string) => Promise<void>;
    detectImageMimeType?: (absolutePath: string) => Promise<string | null | undefined>;
    createReadStream?: (absolutePath: string, options: { signal?: AbortSignal }) => AsyncIterable<Uint8Array>;
  }

  export interface WriteOperations {
    writeFile: (absolutePath: string, content: string) => Promise<void>;
    mkdir: (dir: string) => Promise<void>;
  }

  export interface EditOperations {
    readFile: (absolutePath: string) => Promise<Buffer>;
    writeFile: (absolutePath: string, content: string) => Promise<void>;
    access: (absolutePath: string) => Promise<void>;
  }

  export interface BashOperations {
    exec: (
      command: string,
      cwd: string,
      options: {
        onData: (data: Buffer) => void;
        signal?: AbortSignal;
        timeout?: number;
        env?: NodeJS.ProcessEnv;
      },
    ) => Promise<{ exitCode: number | null }>;
  }

  export function createReadTool(cwd: string, options?: { operations?: ReadOperations }): ToolDefinition;
  export function createWriteTool(cwd: string, options?: { operations?: WriteOperations }): ToolDefinition;
  export function createEditTool(cwd: string, options?: { operations?: EditOperations }): ToolDefinition;
  export function createBashTool(
    cwd: string,
    options?: { operations?: BashOperations; exposeSessionEnvironment?: boolean },
  ): ToolDefinition;

  export interface UserBashEvent {
    command: string;
    cwd: string;
    excludeFromContext: boolean;
  }

  export interface BeforeAgentStartEvent {
    systemPrompt: string;
  }

  export interface ExtensionAPI {
    registerTool(tool: ToolDefinition): void;
    on(
      event: 'user_bash',
      handler: (
        event: UserBashEvent,
        ctx: ExtensionContext,
      ) => { operations: BashOperations } | undefined | Promise<{ operations: BashOperations } | undefined>,
    ): void;
    on(
      event: 'before_agent_start',
      handler: (
        event: BeforeAgentStartEvent,
        ctx: ExtensionContext,
      ) => { systemPrompt: string } | undefined | Promise<{ systemPrompt: string } | undefined>,
    ): void;
  }
}
