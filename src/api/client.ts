import type {
  AgentInfo,
  BranchInfo,
  BranchProposals,
  Commit,
  GitState,
  ProposalDecision,
  ProposalFile,
  Run,
  RunDiff,
  RunEvent,
  RunVerdict,
  SectionVersion,
  ServerEvent,
  SpecFileData,
  StartRunsRequest,
  WorkspaceSnapshot,
  WorktreeInfo,
  WriteFileRequest,
} from '../core';
import { desktop, isDesktop } from '../desktop/bridge';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: unknown
  ) {
    super(message);
  }
}

interface Reply {
  status: number;
  text: string;
}

/**
 * How requests reach the server. In a browser the page talks to the server it was loaded from. In
 * the desktop app there is no such server: the shell carries each request to a helper process.
 */
interface Transport {
  /** `body` is JSON text, or null for a GET. Rejects when the server cannot be reached. */
  send(method: string, url: string, body: string | null): Promise<Reply>;
  /** Follows the event stream, reconnecting by itself. Returns how to stop. */
  subscribe(onData: (data: string) => void, onStatus: (connected: boolean) => void): () => void;
}

const browser: Transport = {
  async send(method, url, body) {
    const init: RequestInit = body === null ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body };
    const response = await fetch(url, init);
    return { status: response.status, text: await response.text() };
  },
  subscribe(onData, onStatus) {
    const source = new EventSource('/api/events');
    source.onopen = () => onStatus(true);
    source.onerror = () => onStatus(false);
    source.onmessage = (message) => onData(message.data);
    return () => source.close();
  },
};

const shell: Transport = {
  async send(method, url, body) {
    const reply = await desktop.request(method, url, body);
    return { status: reply.status, text: reply.body };
  },
  subscribe: (onData, onStatus) => desktop.subscribe(onData, onStatus),
};

const transport = (): Transport => (isDesktop() ? shell : browser);

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  // Mutations always carry a JSON body: the server refuses anything else.
  const payload = method === 'GET' ? null : JSON.stringify(body ?? {});
  let reply: Reply;
  try {
    reply = await transport().send(method, url, payload);
  } catch {
    throw new ApiError(0, 'The Sakuban server is not reachable', null);
  }
  let data: unknown = null;
  try {
    data = reply.text ? JSON.parse(reply.text) : null;
  } catch {
    data = null;
  }
  if (reply.status < 200 || reply.status >= 300) {
    const message =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${reply.status})`;
    throw new ApiError(reply.status, message, data);
  }
  return data as T;
}

const q = (params: Record<string, string | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const api = {
  workspace: () => request<WorkspaceSnapshot>('GET', '/api/workspace'),
  writeFile: (body: WriteFileRequest) => request<{ file: SpecFileData }>('PUT', '/api/files', body),
  renameFile: (from: string, to: string) => request<{ file: SpecFileData; rewritten: SpecFileData[]; skipped: string[] }>('POST', '/api/files/rename', { from, to }),
  deleteFile: (path: string, baseHash: string) => request<{ ok: true }>('DELETE', '/api/files', { path, baseHash }),

  agents: () => request<AgentInfo[]>('GET', '/api/agents'),
  runs: () => request<Run[]>('GET', '/api/runs'),
  startRuns: (body: StartRunsRequest) => request<{ runs: Run[] }>('POST', '/api/runs', body),
  runContext: (id: string) => request<{ context: string }>('GET', `/api/runs/${encodeURIComponent(id)}/context`),
  runEvents: (id: string) => request<RunEvent[]>('GET', `/api/runs/${encodeURIComponent(id)}/events`),
  runDiff: (id: string, options: { path?: string; scope?: 'code' | 'spec' | 'all' } = {}) =>
    request<RunDiff>('GET', `/api/runs/${encodeURIComponent(id)}/diff${q({ path: options.path, scope: options.scope })}`),
  cancelRun: (id: string) => request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/cancel`),
  continueRun: (id: string) => request<{ run: Run }>('POST', `/api/runs/${encodeURIComponent(id)}/continue`),
  resumeRun: (id: string) => request<{ run: Run }>('POST', `/api/runs/${encodeURIComponent(id)}/resume`),
  bringOutRun: (id: string) => request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/bring-out`),
  setVerdict: (id: string, verdict: RunVerdict | null) =>
    request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/verdict`, { verdict }),
  applyRun: (id: string) => request<{ run: Run; files: number; branch: string | null }>('POST', `/api/runs/${encodeURIComponent(id)}/apply`),
  runProposals: (id: string) => request<{ files: ProposalFile[] }>('GET', `/api/runs/${encodeURIComponent(id)}/proposals`),
  decideProposal: (id: string, key: string, decision: ProposalDecision | null) =>
    request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/proposals`, { key, decision }),
  removeWorktree: (id: string) => request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/remove-worktree`),
  deleteRun: (id: string) => request<{ ok: true }>('DELETE', `/api/runs/${encodeURIComponent(id)}`),

  branches: () => request<BranchInfo[]>('GET', '/api/branches'),
  branchProposals: (branch: string) => request<BranchProposals>('GET', `/api/branches/proposals${q({ branch })}`),
  decideBranchProposal: (branch: string, key: string, decision: ProposalDecision | null) =>
    request<{ branch: string; decisions: Record<string, ProposalDecision> }>('POST', '/api/branches/proposals', {
      branch,
      key,
      decision,
    }),

  history: (path?: string) => request<Commit[]>('GET', `/api/history${q({ path })}`),
  sectionHistory: (ref: string) => request<SectionVersion[]>('GET', `/api/history/section${q({ ref })}`),
  checkpoint: (message: string) => request<{ commit: Commit; git: GitState | null }>('POST', '/api/checkpoint', { message }),
  worktrees: () => request<WorktreeInfo[]>('GET', '/api/git/worktrees'),
};

/** Opens the server event stream. It reconnects on its own; `onStatus` reports each change. */
export function subscribeToServer(
  onEvent: (event: ServerEvent) => void,
  onStatus: (connected: boolean) => void
): () => void {
  return transport().subscribe((data) => {
    try {
      onEvent(JSON.parse(data) as ServerEvent);
    } catch {
      // Ignore a malformed frame rather than tearing down the stream.
    }
  }, onStatus);
}
