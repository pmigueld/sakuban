import type {
  AgentInfo,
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

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: unknown
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  // Mutations always carry a JSON body: the server refuses anything else.
  const init: RequestInit =
    method === 'GET'
      ? { method }
      : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) };
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError(0, 'The Sakuban server is not reachable', null);
  }
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${response.status})`;
    throw new ApiError(response.status, message, data);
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
  setVerdict: (id: string, verdict: RunVerdict | null) =>
    request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/verdict`, { verdict }),
  applyRun: (id: string) => request<{ run: Run; files: number; branch: string | null }>('POST', `/api/runs/${encodeURIComponent(id)}/apply`),
  runProposals: (id: string) => request<{ files: ProposalFile[] }>('GET', `/api/runs/${encodeURIComponent(id)}/proposals`),
  decideProposal: (id: string, key: string, decision: ProposalDecision | null) =>
    request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/proposals`, { key, decision }),
  removeWorktree: (id: string) => request<Run>('POST', `/api/runs/${encodeURIComponent(id)}/remove-worktree`),
  deleteRun: (id: string) => request<{ ok: true }>('DELETE', `/api/runs/${encodeURIComponent(id)}`),

  history: (path?: string) => request<Commit[]>('GET', `/api/history${q({ path })}`),
  sectionHistory: (ref: string) => request<SectionVersion[]>('GET', `/api/history/section${q({ ref })}`),
  checkpoint: (message: string) => request<{ commit: Commit; git: GitState | null }>('POST', '/api/checkpoint', { message }),
  worktrees: () => request<WorktreeInfo[]>('GET', '/api/git/worktrees'),
};

/** Opens the server event stream. The browser reconnects on its own; `onStatus` reports each change. */
export function subscribeToServer(
  onEvent: (event: ServerEvent) => void,
  onStatus: (connected: boolean) => void
): () => void {
  const source = new EventSource('/api/events');
  source.onopen = () => onStatus(true);
  source.onerror = () => onStatus(false);
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data) as ServerEvent);
    } catch {
      // Ignore a malformed frame rather than tearing down the stream.
    }
  };
  return () => source.close();
}
