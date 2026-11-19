// Minimal types for the parts of @earendil-works/pi-coding-agent that pi-container-tools.ts uses. Pi provides
// the real package when it loads the extension; this file lets `tsc` check the extension without installing
// Pi. Operation shapes are copied from Pi 1.5.2 (src/core/tools/{read,write,edit,bash}.ts); the event shapes
// are from its docs/extensions.md. Only what the extension touches is declared.
declare module '@earendil-works/pi-coding-agent' {
  export interface ExtensionContext {
    readonly cwd: string;
  }

  /** A tool as Pi registers it. The schema and renderers Pi adds are not declared. */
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
    /** Read file contents as a Buffer */
    readFile: (absolutePath: string) => Promise<Buffer>;
    /** Check if file is readable (throw if not) */
    access: (absolutePath: string) => Promise<void>;
    /** Detect image MIME type, return null or undefined for non-images */
    detectImageMimeType?: (absolutePath: string) => Promise<string | null | undefined>;
    /** Stream file contents in chunks; the read tool stops consuming the stream when the signal aborts. */
    createReadStream?: (absolutePath: string, options: { signal?: AbortSignal }) => AsyncIterable<Uint8Array>;
  }

  export interface WriteOperations {
    /** Write content to a file */
    writeFile: (absolutePath: string, content: string) => Promise<void>;
    /** Create directory recursively */
    mkdir: (dir: string) => Promise<void>;
  }

  export interface EditOperations {
    /** Read file contents as a Buffer */
    readFile: (absolutePath: string) => Promise<Buffer>;
    /** Write content to a file */
    writeFile: (absolutePath: string, content: string) => Promise<void>;
    /** Check if file is readable and writable (throw if not) */
    access: (absolutePath: string) => Promise<void>;
  }

  export interface BashOperations {
    /**
     * Execute a command and stream output. A null exit code is treated as a failed command.
     * `timeout` is in seconds; the operation throws `timeout:<seconds>` when it expires.
     */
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
