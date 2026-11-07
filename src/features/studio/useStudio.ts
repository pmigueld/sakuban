import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type Anthropic from '@anthropic-ai/sdk';
import { DocumentState } from '../../types';
import { Git, FileChange, RepoInfo } from '../../lib/studio/git';
import { StudioHost, createTauriStudioHost } from '../../lib/studio/host';
import {
  StudioDeps,
  acceptProposal,
  discardSession,
  findRepository,
  item,
  loadChanges,
  mergeSession,
  runClaude,
  runCommand,
  startSession,
} from '../../lib/studio/session';
import { SessionStore, SessionSummary } from '../../lib/studio/store';
import { AgentConfig, StudioSession } from '../../lib/studio/types';
import { getAnthropicApiKey } from '../agentic/providers';
import { isDesktop } from '../../lib/desktop';

export interface PendingApproval {
  id: string;
  cardId: string;
  command: string;
  resolve: (ok: boolean) => void;
}

export type RepoState = { kind: 'unavailable'; reason: string } | { kind: 'loading' } | { kind: 'none' } | { kind: 'ready'; repo: RepoInfo };

export interface StudioApi {
  repo: RepoState;
  summaries: Record<string, SessionSummary>;
  session: (cardId: string) => StudioSession | null;
  isRunning: (cardId: string) => boolean;
  approvals: PendingApproval[];
  /** Commands from these sessions run without asking. */
  autoApprove: Set<string>;
  setAutoApprove: (cardId: string, on: boolean) => void;
  loadSession: (cardId: string) => Promise<void>;
  initRepository: () => Promise<void>;
  start: (cardId: string, agent: AgentConfig, instructions: string) => Promise<void>;
  send: (cardId: string, message: string) => Promise<void>;
  stop: (cardId: string) => void;
  changes: (cardId: string) => Promise<FileChange[]>;
  discardFile: (cardId: string, path: string) => Promise<void>;
  merge: (cardId: string, removeWorktree: boolean) => Promise<{ ok: boolean; message: string }>;
  close: (cardId: string, deleteBranch: boolean) => Promise<void>;
  setProposalState: (cardId: string, proposalId: string, state: 'applied' | 'dismissed') => string | null;
  reveal: (cardId: string) => Promise<void>;
}

const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '') || '/';

/**
 * Agent studio state for the open spec. Sessions are loaded lazily per card, persisted on every
 * change, and their runs keep going while the user looks at other cards.
 */
export function useStudio(params: {
  specPath: string | null;
  getDoc: () => DocumentState;
  applyDoc: (doc: DocumentState, label: string, focusId?: string) => void;
  onError: (message: string) => void;
  /** For tests and the dev demo: a host other than the desktop one. */
  host?: StudioHost;
  /** For tests: the Anthropic client used by the built-in agent. */
  makeClient?: () => Anthropic;
}): StudioApi {
  const { specPath, getDoc, applyDoc, onError } = params;
  const host = useMemo(() => params.host ?? (isDesktop() ? createTauriStudioHost() : null), [params.host]);
  const git = useMemo(() => (host ? new Git(host) : null), [host]);
  const store = useMemo(() => (host && specPath ? new SessionStore(host, dirOf(specPath)) : null), [host, specPath]);

  const [repo, setRepo] = useState<RepoState>({ kind: 'loading' });
  const [sessions, setSessions] = useState<Record<string, StudioSession>>({});
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const [summaries, setSummaries] = useState<Record<string, SessionSummary>>({});
  const [running, setRunning] = useState<Record<string, AbortController>>({});
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [autoApprove, setAutoApproveState] = useState<Set<string>>(new Set());
  const autoApproveRef = useRef(autoApprove);
  autoApproveRef.current = autoApprove;

  const deps: StudioDeps | null = useMemo(
    () => (host && git && specPath ? { host, git, specPath, getDoc, applyDoc } : null),
    [host, git, specPath, getDoc, applyDoc]
  );

  const refreshRepo = useCallback(async () => {
    if (!host) return setRepo({ kind: 'unavailable', reason: 'The agent studio runs in the desktop app, where it can use git.' });
    if (!specPath) return setRepo({ kind: 'unavailable', reason: 'Open a spec file from disk to use the agent studio.' });
    setRepo({ kind: 'loading' });
    try {
      const info = await findRepository({ git: git!, specPath });
      setRepo(info ? { kind: 'ready', repo: info } : { kind: 'none' });
    } catch (e) {
      setRepo({ kind: 'unavailable', reason: `git is not available: ${e instanceof Error ? e.message : String(e)}` });
    }
  }, [host, git, specPath]);

  useEffect(() => {
    setSessions({});
    setSummaries({});
    refreshRepo();
    store
      ?.list()
      .then((list) => setSummaries(Object.fromEntries(list.map((s) => [s.cardId, s]))))
      .catch(() => {});
  }, [store, refreshRepo]);

  // Persist sessions (debounced per card) whenever they change.
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const persist = useCallback(
    (session: StudioSession) => {
      if (!store) return;
      clearTimeout(saveTimers.current[session.cardId]);
      saveTimers.current[session.cardId] = setTimeout(() => {
        store
          .save(session)
          .then((list) => setSummaries(Object.fromEntries(list.map((s) => [s.cardId, s]))))
          .catch((e) => console.warn('Could not save agent session', e));
      }, 400);
    },
    [store]
  );

  const update = useCallback(
    (cardId: string, fn: (s: StudioSession) => StudioSession) => {
      setSessions((all) => {
        const current = all[cardId];
        if (!current) return all;
        const next = fn(current);
        persist(next);
        return { ...all, [cardId]: next };
      });
    },
    [persist]
  );

  const put = useCallback(
    (session: StudioSession) => {
      setSessions((all) => ({ ...all, [session.cardId]: session }));
      persist(session);
    },
    [persist]
  );

  const requireDeps = () => {
    if (!deps) throw new Error('The agent studio is not available here.');
    return deps;
  };

  const approveCommand = (cardId: string) => (command: string) =>
    autoApproveRef.current.has(cardId)
      ? Promise.resolve(true)
      : new Promise<boolean>((resolve) => {
          const id = `${cardId}-${Date.now()}`;
          setApprovals((list) => [
            ...list,
            {
              id,
              cardId,
              command,
              resolve: (ok) => {
                setApprovals((l) => l.filter((a) => a.id !== id));
                resolve(ok);
              },
            },
          ]);
        });

  const runTurn = async (session: StudioSession, message: string) => {
    const d = requireDeps();
    const controller = new AbortController();
    setRunning((r) => ({ ...r, [session.cardId]: controller }));
    const handlers = { update: (fn: (s: StudioSession) => StudioSession) => update(session.cardId, fn), approveCommand: approveCommand(session.cardId), signal: controller.signal };
    try {
      if (session.agent.kind === 'claude') {
        const key = getAnthropicApiKey();
        if (!key) {
          handlers.update((s) => ({ ...s, transcript: [...s.transcript, item('error', 'Add your Anthropic API key in Settings to use the built-in agent.')] }));
          return;
        }
        await runClaude(d, session, message, key, handlers, params.makeClient?.());
      } else {
        await runCommand(d, session, message, handlers);
      }
    } finally {
      setRunning((r) => {
        const { [session.cardId]: _done, ...rest } = r;
        return rest;
      });
      // Decline anything still waiting for approval from this run.
      setApprovals((list) => {
        list.filter((a) => a.cardId === session.cardId).forEach((a) => a.resolve(false));
        return list.filter((a) => a.cardId !== session.cardId);
      });
    }
  };

  const isRunning = useCallback((cardId: string) => !!running[cardId], [running]);
  const loadSession = useCallback(
    async (cardId: string) => {
      if (!store || sessionsRef.current[cardId]) return;
      const loaded = await store.load(cardId);
      if (loaded) setSessions((all) => (all[cardId] ? all : { ...all, [cardId]: loaded }));
    },
    [store]
  );

  const guard = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args);
      } catch (e) {
        onError(e instanceof Error ? e.message : String(e));
        throw e;
      }
    };

  return {
    repo,
    summaries,
    session: (cardId) => sessions[cardId] ?? null,
    isRunning,
    approvals,
    autoApprove,
    setAutoApprove: (cardId, on) =>
      setAutoApproveState((set) => {
        const next = new Set(set);
        if (on) next.add(cardId);
        else next.delete(cardId);
        return next;
      }),
    loadSession,
    initRepository: guard(async () => {
      if (!git || !specPath) return;
      await git.initRepo(dirOf(specPath));
      await refreshRepo();
    }),
    start: guard(async (cardId, agent, instructions) => {
      const session = await startSession(requireDeps(), cardId, agent);
      put(session);
      void runTurn(session, instructions);
    }),
    send: guard(async (cardId, message) => {
      const session = sessionsRef.current[cardId];
      if (!session) throw new Error('No session for this card.');
      await runTurn(session, message);
    }),
    stop: (cardId) => running[cardId]?.abort(),
    changes: guard(async (cardId) => {
      const session = sessionsRef.current[cardId];
      return session ? loadChanges(requireDeps(), session) : [];
    }),
    discardFile: guard(async (cardId, path) => {
      const session = sessionsRef.current[cardId];
      if (session) await requireDeps().git.discardFile(session.worktreePath, session.baseCommit, path);
    }),
    merge: guard(async (cardId, removeWorktree) => {
      const session = sessionsRef.current[cardId];
      if (!session) return { ok: false, message: 'No session.' };
      const result = await mergeSession(requireDeps(), session, { removeWorktree });
      if (!result.ok) return { ok: false, message: result.error };
      update(cardId, (s) => ({
        ...s,
        status: removeWorktree ? 'merged' : 'review',
        mergedCommit: result.sha,
        updatedAt: new Date().toISOString(),
        transcript: [
          ...s.transcript,
          item(
            'system',
            `Merged into ${s.baseBranch ?? 'the main checkout'} as ${result.sha.slice(0, 7)}.${result.revertedSpec ? ' The branch also changed the spec file; that change was left out.' : ''}`
          ),
        ],
      }));
      await refreshRepo();
      return { ok: true, message: `Merged as ${result.sha.slice(0, 7)}` };
    }),
    close: guard(async (cardId, deleteBranch) => {
      const session = sessionsRef.current[cardId];
      if (!session) return;
      if (session.status !== 'merged') await discardSession(requireDeps(), session, deleteBranch);
      update(cardId, (s) => ({ ...s, status: 'closed', updatedAt: new Date().toISOString() }));
    }),
    setProposalState: (cardId, proposalId, state) => {
      const session = sessionsRef.current[cardId];
      const proposal = session?.proposals.find((p) => p.id === proposalId);
      if (!session || !proposal || !deps) return 'Proposal not found.';
      const error = state === 'applied' ? acceptProposal(deps, session, proposal) : null;
      update(cardId, (s) => ({
        ...s,
        proposals: s.proposals.map((p) => (p.id === proposalId ? { ...p, state: error ? p.state : state, error: error ?? undefined } : p)),
      }));
      return error;
    },
    reveal: guard(async (cardId) => {
      const session = sessionsRef.current[cardId];
      if (!session) return;
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('reveal_path', { path: session.worktreePath });
    }),
  };
}
