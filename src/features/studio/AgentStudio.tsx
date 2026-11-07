import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronRight,
  CircleStop,
  FileDiff,
  FolderOpen,
  GitBranch,
  GitMerge,
  ListChecks,
  Loader2,
  MessageSquare,
  RefreshCw,
  SendHorizontal,
  Terminal,
  Undo2,
  X,
} from 'lucide-react';
import { CardNode, DocumentState } from '../../types';
import { FileChange, diffLines } from '../../lib/studio/git';
import { agentLabel } from '../../lib/studio/session';
import { describeProposal } from '../../lib/studio/proposals';
import { AgentConfig, CLAUDE_MODELS, COMMAND_PRESETS, ClaudeModelId, Effort, SpecProposal, StudioSession, TranscriptItem } from '../../lib/studio/types';
import { getAnthropicApiKey } from '../agentic/providers';
import { MarkdownView } from '../outliner/card/MarkdownView';
import { StudioApi } from './useStudio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

interface AgentStudioProps {
  card: CardNode;
  doc: DocumentState;
  studio: StudioApi;
  onSelectCard: (id: string) => void;
  onOpenSettings: () => void;
  confirm: (opts: { title: string; description: string; confirmLabel: string; destructive?: boolean }) => Promise<boolean>;
  notify: (message: string, kind?: 'success' | 'error') => void;
}

const STATUS_LABEL: Record<StudioSession['status'], string> = {
  ready: 'Ready',
  working: 'Working',
  review: 'Ready for review',
  merged: 'Merged',
  closed: 'Closed',
};

export const AgentStudio: React.FC<AgentStudioProps> = (props) => {
  const { card, studio } = props;
  useEffect(() => {
    void studio.loadSession(card.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, studio.loadSession]);

  if (studio.repo.kind === 'unavailable') {
    return <Empty icon={<Bot />} title="Agent studio" text={studio.repo.reason} />;
  }
  if (studio.repo.kind === 'loading') {
    return <Empty icon={<Loader2 className="animate-spin" />} title="Looking for the repository…" />;
  }
  if (studio.repo.kind === 'none') {
    return (
      <Empty
        icon={<GitBranch />}
        title="This spec isn’t in a git repository"
        text="Agents work on a branch of your project, each in its own worktree. Create a repository in the spec’s folder to start."
        action={
          <Button
            size="sm"
            onClick={async () => {
              const ok = await props.confirm({
                title: 'Create a git repository here?',
                description: 'Runs git init in the spec’s folder and commits its current contents as the first commit.',
                confirmLabel: 'Create repository',
              });
              if (ok) await studio.initRepository().catch(() => {});
            }}
          >
            Create repository
          </Button>
        }
      />
    );
  }

  const session = studio.session(card.id);
  if (!session || session.status === 'closed') {
    return <StartForm {...props} previous={session} />;
  }
  return <SessionView {...props} session={session} />;
};

function Empty({ icon, title, text, action }: { icon: React.ReactNode; title: string; text?: string; action?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="text-muted-foreground [&_svg]:size-6">{icon}</div>
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        {text && <p className="mx-auto max-w-72 text-[13px] leading-relaxed text-muted-foreground">{text}</p>}
      </div>
      {action}
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------

type AgentChoice = 'claude' | 'claude-code' | 'codex' | 'custom';
const CHOICE_KEY = 'sakuban_studio_agent';

function StartForm({ card, studio, onOpenSettings, previous }: AgentStudioProps & { previous: StudioSession | null }) {
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(CHOICE_KEY) ?? '{}');
    } catch {
      return {};
    }
  }, []);
  const [choice, setChoice] = useState<AgentChoice>(saved.choice ?? 'claude');
  const [model, setModel] = useState<ClaudeModelId>(saved.model ?? 'claude-opus-5-5');
  const [effort, setEffort] = useState<Effort>(saved.effort ?? 'high');
  const [custom, setCustom] = useState<string>(saved.custom ?? '');
  const [instructions, setInstructions] = useState('');
  const [starting, setStarting] = useState(false);
  const hasKey = !!getAnthropicApiKey();
  const done = card.status === 'done';

  const agent = (): AgentConfig | null => {
    if (choice === 'claude') return { kind: 'claude', model, effort };
    const preset = COMMAND_PRESETS.find((p) => p.id === choice);
    if (preset) return { kind: 'command', preset: preset.id, program: preset.program, args: preset.args };
    const parts = custom.trim().match(/"[^"]*"|'[^']*'|\S+/g)?.map((p) => p.replace(/^["']|["']$/g, '')) ?? [];
    return parts.length ? { kind: 'command', preset: 'custom', program: parts[0], args: parts.slice(1) } : null;
  };

  const start = async () => {
    const config = agent();
    if (!config) return;
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ choice, model, effort, custom }));
    setStarting(true);
    try {
      await studio.start(card.id, config, instructions);
    } catch {
      /* reported by the studio */
    } finally {
      setStarting(false);
    }
  };

  const choices: Array<{ id: AgentChoice; name: string; note: string }> = [
    { id: 'claude', name: 'Claude', note: 'Built-in agent. Edits files in the worktree; asks before running commands.' },
    ...COMMAND_PRESETS.map((p) => ({ id: p.id as AgentChoice, name: p.name, note: p.note })),
    { id: 'custom', name: 'Other command', note: 'Any CLI agent. The context slice is piped to its stdin.' },
  ];

  return (
    <div className="thin-scrollbar h-full overflow-y-auto p-4">
      <div className="space-y-5">
        <div className="space-y-1">
          <h3 className="text-[15px] font-semibold">Hand this card to an agent</h3>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            The agent gets the card’s context slice and works on its own branch,{' '}
            <span className="font-mono text-foreground/80">sakuban/{card.id}</span>, in a separate worktree. Your checkout isn’t touched,
            and nothing is merged until you review the changes.
          </p>
        </div>

        {previous?.mergedCommit && (
          <p className="rounded-md border px-3 py-2 text-[13px] text-muted-foreground">
            The last session for this card was merged{previous.mergedCommit ? ` as ${previous.mergedCommit.slice(0, 7)}` : ''}. Starting
            again creates a fresh branch.
          </p>
        )}
        {done && <p className="text-[13px] text-muted-foreground">This card is done. You can still start a session for follow-up work.</p>}

        <fieldset className="space-y-2">
          <legend className="mb-2 text-[13px] font-medium">Agent</legend>
          {choices.map((c) => (
            <label
              key={c.id}
              className={cn(
                'flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors hover:bg-accent/50',
                choice === c.id && 'border-primary/60 bg-accent/40'
              )}
            >
              <input
                type="radio"
                name="agent"
                className="mt-0.5 accent-[var(--primary)]"
                checked={choice === c.id}
                onChange={() => setChoice(c.id)}
              />
              <span className="space-y-0.5">
                <span className="block text-[13px] font-medium">{c.name}</span>
                <span className="block text-[13px] leading-snug text-muted-foreground">
                  {c.note.split('`').map((part, i) => (i % 2 ? <code key={i} className="font-mono text-xs text-foreground/80">{part}</code> : part))}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        {choice === 'claude' && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-[13px]">Model</Label>
              <Select value={model} onValueChange={(v) => setModel(v as ClaudeModelId)}>
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CLAUDE_MODELS.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-[13px]">Effort</Label>
              <Select value={effort} onValueChange={(v) => setEffort(v as Effort)}>
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="xhigh">Extra high</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="col-span-2 text-[13px] text-muted-foreground">{CLAUDE_MODELS.find((m) => m.id === model)?.note}.</p>
            {!hasKey && (
              <p className="col-span-2 flex items-start gap-2 text-[13px] text-amber-700 dark:text-amber-400">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  Needs an Anthropic API key.{' '}
                  <button type="button" className="underline underline-offset-2 cursor-pointer" onClick={onOpenSettings}>
                    Add it in Settings
                  </button>
                </span>
              </p>
            )}
          </div>
        )}
        {choice === 'custom' && (
          <div className="space-y-1.5">
            <Label className="text-[13px]">Command</Label>
            <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="aider --yes-always --message-file /dev/stdin" className="font-mono text-[13px]" />
          </div>
        )}

        <div className="space-y-1.5">
          <Label className="text-[13px]">Instructions (optional)</Label>
          <Textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="Anything the agent should know beyond the card, e.g. “keep the public API unchanged”."
            className="min-h-20 text-[13px]"
          />
        </div>

        <Button className="w-full" onClick={start} disabled={starting || (choice === 'claude' && !hasKey) || (choice === 'custom' && !custom.trim())}>
          {starting ? <Loader2 className="animate-spin" /> : <Bot />}
          Start agent
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------------------

type View = 'conversation' | 'changes' | 'proposals';

function SessionView(props: AgentStudioProps & { session: StudioSession }) {
  const { session, studio } = props;
  const [view, setView] = useState<View>('conversation');
  const running = studio.isRunning(session.cardId);
  const pending = session.proposals.filter((p) => p.state === 'pending').length;
  const [changes, setChanges] = useState<FileChange[] | null>(null);

  const refreshChanges = async () => {
    try {
      setChanges(await studio.changes(session.cardId));
    } catch {
      setChanges([]);
    }
  };
  // Reload the diff when a run ends or the session changes.
  useEffect(() => {
    if (!running && session.status !== 'merged') void refreshChanges();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, session.cardId, session.status]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b px-3 py-2.5">
        <div className="flex items-center gap-2">
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-mono text-[13px]">{session.branch}</span>
          <span
            className={cn(
              'ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs',
              running && 'text-primary',
              session.status === 'merged' && 'text-emerald-700 dark:text-emerald-400'
            )}
          >
            {running && <Loader2 className="size-3 animate-spin" />}
            {running ? 'Working' : STATUS_LABEL[session.status]}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{agentLabel(session.agent)}</span>
          {(session.usage.inputTokens > 0 || session.usage.costUsd > 0) && (
            <span title={`${session.usage.inputTokens.toLocaleString()} input (${session.usage.cacheReadTokens.toLocaleString()} cached) · ${session.usage.outputTokens.toLocaleString()} output tokens`}>
              · {formatTokens(session.usage.inputTokens + session.usage.cacheReadTokens + session.usage.cacheWriteTokens + session.usage.outputTokens)} tokens
              {session.usage.costUsd > 0 && ` · $${session.usage.costUsd.toFixed(2)}`}
            </span>
          )}
          <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={() => studio.reveal(session.cardId).catch(() => {})} title="Show the worktree in Finder">
            <FolderOpen />
          </Button>
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => v && setView(v as View)} className="w-full">
          <ToggleGroupItem value="conversation" className="flex-1 text-xs">
            <MessageSquare /> Conversation
          </ToggleGroupItem>
          <ToggleGroupItem value="changes" className="flex-1 text-xs">
            <FileDiff /> Changes{changes?.length ? ` ${changes.length}` : ''}
          </ToggleGroupItem>
          <ToggleGroupItem value="proposals" className="flex-1 text-xs">
            <ListChecks /> Spec{pending ? ` ${pending}` : ''}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {view === 'conversation' && <Conversation {...props} running={running} />}
      {view === 'changes' && <Changes {...props} running={running} changes={changes} refresh={refreshChanges} />}
      {view === 'proposals' && <Proposals {...props} />}
    </div>
  );
}

function formatTokens(n: number) {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function Conversation({ session, studio, running, onSelectCard }: AgentStudioProps & { session: StudioSession; running: boolean }) {
  const [message, setMessage] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const approvals = studio.approvals.filter((a) => a.cardId === session.cardId);
  const canSend = !running && session.status !== 'merged';

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [session.transcript, approvals.length]);

  const send = () => {
    const text = message.trim();
    if (!text || !canSend) return;
    setMessage('');
    stick.current = true;
    void studio.send(session.cardId, text).catch(() => {});
  };

  return (
    <>
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="thin-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
      >
        {session.transcript.map((t) => (
          <TranscriptRow key={t.id} item={t} onLinkClick={onSelectCard} />
        ))}
        {running && !approvals.length && (
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Working…
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-2 border-t p-3">
        {approvals.map((a) => (
          <div key={a.id} className="space-y-2 rounded-lg border border-primary/40 bg-accent/40 p-3">
            <p className="text-[13px] font-medium">The agent wants to run a command</p>
            <pre className="thin-scrollbar max-h-32 overflow-auto rounded bg-muted px-2 py-1.5 font-mono text-xs whitespace-pre-wrap">{a.command}</pre>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="xs" onClick={() => a.resolve(true)}>
                <Terminal /> Run
              </Button>
              <Button size="xs" variant="outline" onClick={() => a.resolve(false)}>
                Decline
              </Button>
              <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                <Switch
                  size="sm"
                  checked={studio.autoApprove.has(session.cardId)}
                  onCheckedChange={(on) => {
                    studio.setAutoApprove(session.cardId, on);
                    if (on) a.resolve(true);
                  }}
                />
                Allow all in this session
              </label>
            </div>
          </div>
        ))}
        {session.status === 'merged' ? (
          <div className="flex items-center gap-2">
            <p className="flex-1 text-[13px] text-muted-foreground">This session was merged.</p>
            <Button size="xs" variant="outline" onClick={() => void studio.close(session.cardId, false).catch(() => {})}>
              New session
            </Button>
          </div>
        ) : (
          <div className="flex items-end gap-2">
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={running ? 'The agent is working…' : 'Ask for changes or follow-up work (⌘↵ to send)'}
              disabled={running}
              className="max-h-40 min-h-10 resize-none text-[13px]"
              rows={1}
            />
            {running ? (
              <Button size="icon-sm" variant="outline" onClick={() => studio.stop(session.cardId)} aria-label="Stop the agent">
                <CircleStop />
              </Button>
            ) : (
              <Button size="icon-sm" onClick={send} disabled={!message.trim()} aria-label="Send">
                <SendHorizontal />
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function toolSummary(name: string, input: Record<string, unknown>): string {
  const path = typeof input.path === 'string' ? input.path : typeof input.file_path === 'string' ? input.file_path : '';
  switch (name) {
    case 'list_files':
      return path ? `Listed files in ${path}` : 'Listed files';
    case 'read_file':
    case 'Read':
      return `Read ${path}`;
    case 'write_file':
    case 'Write':
      return `Wrote ${path}`;
    case 'edit_file':
    case 'Edit':
    case 'MultiEdit':
      return `Edited ${path}`;
    case 'search':
    case 'Grep':
      return `Searched for ${String(input.pattern ?? '')}`;
    case 'run_command':
    case 'Bash':
      return `Ran ${String(input.command ?? '')}`;
    case 'get_card':
      return `Read card #${String(input.card_id ?? '')}`;
    case 'propose_spec_change':
      return `Proposed: ${String(input.action ?? '').replace('_', ' ')} #${String(input.card_id ?? '')}`;
    default:
      return name;
  }
}

function TranscriptRow({ item, onLinkClick }: { item: TranscriptItem; onLinkClick: (id: string) => void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="ml-6 rounded-lg bg-muted px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap">{item.text}</div>
      );
    case 'agent':
      return <MarkdownView content={item.text} onLinkClick={onLinkClick} readOnly className="text-[13.5px] text-foreground/90" />;
    case 'thinking':
      return item.text.trim() ? (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer">
            <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
            Thinking
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1 border-l pl-3 text-[13px] leading-relaxed text-muted-foreground whitespace-pre-wrap">
            {item.text}
          </CollapsibleContent>
        </Collapsible>
      ) : null;
    case 'tool': {
      const tool = item.tool!;
      const done = tool.result !== undefined;
      return (
        <Collapsible>
          <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-accent/60 cursor-pointer">
            {!done ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            ) : tool.isError ? (
              <X className="size-3.5 shrink-0 text-destructive" />
            ) : (
              <Check className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className={cn('min-w-0 flex-1 truncate', tool.isError ? 'text-destructive' : 'text-foreground/80')}>
              {toolSummary(tool.name, tool.input)}
            </span>
            <ChevronRight className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="thin-scrollbar mt-1 max-h-64 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">
              {tool.result ?? JSON.stringify(tool.input, null, 2)}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      );
    }
    case 'output':
      return (
        <pre className="thin-scrollbar max-h-72 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">
          {item.text}
        </pre>
      );
    case 'error':
      return (
        <p className="flex items-start gap-2 text-[13px] text-destructive">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {item.text}
        </p>
      );
    case 'system':
      return <MarkdownView content={item.text} readOnly className="text-xs text-muted-foreground" />;
  }
}

function Changes({
  session,
  studio,
  running,
  changes,
  refresh,
  confirm,
  notify,
}: AgentStudioProps & { session: StudioSession; running: boolean; changes: FileChange[] | null; refresh: () => Promise<void> }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [removeWorktree, setRemoveWorktree] = useState(true);
  const [merging, setMerging] = useState(false);
  const file = changes?.find((c) => c.path === selected) ?? changes?.[0];
  const totals = (changes ?? []).reduce((t, c) => ({ add: t.add + c.additions, del: t.del + c.deletions }), { add: 0, del: 0 });

  const merge = async () => {
    const ok = await confirm({
      title: `Merge ${session.branch}?`,
      description: `Commits the worktree and merges it into ${session.baseBranch ?? 'the branch checked out in your project'}. If git reports a conflict, nothing is changed.`,
      confirmLabel: 'Merge',
    });
    if (!ok) return;
    setMerging(true);
    try {
      const result = await studio.merge(session.cardId, removeWorktree);
      notify(result.message, result.ok ? 'success' : 'error');
    } catch {
      /* reported */
    } finally {
      setMerging(false);
    }
  };

  if (session.status === 'merged') {
    return <Empty icon={<GitMerge />} title="Merged" text={`This work is in ${session.baseBranch ?? 'your project'}${session.mergedCommit ? ` as ${session.mergedCommit.slice(0, 7)}` : ''}.`} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
        {changes === null ? 'Loading…' : changes.length === 0 ? 'No changes yet' : (
          <span>
            {changes.length} {changes.length === 1 ? 'file' : 'files'} ·{' '}
            <span className="text-emerald-700 dark:text-emerald-400">+{totals.add}</span>{' '}
            <span className="text-destructive">−{totals.del}</span>
          </span>
        )}
        <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={() => void refresh()} aria-label="Refresh changes">
          <RefreshCw />
        </Button>
      </div>
      {changes && changes.length > 0 && (
        <ul className="thin-scrollbar max-h-40 shrink-0 overflow-y-auto border-b py-1">
          {changes.map((c) => (
            <li key={c.path}>
              <button
                type="button"
                onClick={() => setSelected(c.path)}
                className={cn(
                  'flex w-full items-center gap-2 px-3 py-1 text-left text-[13px] hover:bg-accent/60 cursor-pointer',
                  file?.path === c.path && 'bg-accent'
                )}
              >
                <span className={cn('w-3 shrink-0 font-mono text-xs', c.status === 'added' ? 'text-emerald-700 dark:text-emerald-400' : c.status === 'deleted' ? 'text-destructive' : 'text-muted-foreground')}>
                  {c.status[0].toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{c.path}</span>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                  +{c.additions} −{c.deletions}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="thin-scrollbar min-h-0 flex-1 overflow-auto">
        {file && <DiffView file={file} />}
      </div>
      {file && (
        <div className="flex shrink-0 items-center gap-2 border-t px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{file.path}</span>
          <Button
            variant="ghost"
            size="xs"
            disabled={running}
            onClick={async () => {
              const ok = await confirm({ title: `Discard changes to ${file.path}?`, description: 'The file goes back to how it was when the session started.', confirmLabel: 'Discard', destructive: true });
              if (ok) {
                await studio.discardFile(session.cardId, file.path).catch(() => {});
                await refresh();
              }
            }}
          >
            <Undo2 /> Discard file
          </Button>
        </div>
      )}
      <div className="shrink-0 space-y-2 border-t p-3">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch size="sm" checked={removeWorktree} onCheckedChange={setRemoveWorktree} />
          Remove the worktree and branch after merging
        </label>
        <div className="flex gap-2">
          <Button className="flex-1" size="sm" onClick={merge} disabled={running || merging || !changes?.length}>
            {merging ? <Loader2 className="animate-spin" /> : <GitMerge />}
            Merge into {session.baseBranch ?? 'project'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={running}
            onClick={async () => {
              const ok = await confirm({
                title: 'Close this session without merging?',
                description: `Removes the worktree and deletes ${session.branch}. The agent’s changes are lost.`,
                confirmLabel: 'Close session',
                destructive: true,
              });
              if (ok) await studio.close(session.cardId, true).catch(() => {});
            }}
          >
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

function DiffView({ file }: { file: FileChange }) {
  const lines = useMemo(() => diffLines(file.patch), [file.patch]);
  if (file.binary) return <p className="p-3 text-[13px] text-muted-foreground">Binary file changed.</p>;
  if (!lines.length) return <p className="p-3 text-[13px] text-muted-foreground">{file.status === 'renamed' ? `Renamed from ${file.oldPath}.` : 'No text changes.'}</p>;
  return (
    <table className="w-full border-collapse font-mono text-[11.5px] leading-[1.6]">
      <tbody>
        {lines.map((l, i) =>
          l.kind === 'hunk' ? (
            <tr key={i} className="bg-muted/60 text-muted-foreground">
              <td colSpan={3} className="px-3 py-0.5">
                {l.text.replace(/^(@@[^@]*@@).*/, '$1')}
              </td>
            </tr>
          ) : (
            <tr
              key={i}
              className={cn(
                l.kind === 'add' && 'bg-emerald-500/10',
                l.kind === 'del' && 'bg-red-500/10',
                l.kind === 'meta' && 'text-muted-foreground'
              )}
            >
              <td className="w-10 select-none px-1.5 text-right text-muted-foreground/70 tabular-nums">{l.oldLine ?? ''}</td>
              <td className="w-10 select-none px-1.5 text-right text-muted-foreground/70 tabular-nums">{l.newLine ?? ''}</td>
              <td className="px-2 whitespace-pre-wrap break-all">
                <span className={cn('mr-1 select-none', l.kind === 'add' ? 'text-emerald-700 dark:text-emerald-400' : l.kind === 'del' ? 'text-destructive' : 'text-transparent')}>
                  {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}
                </span>
                {l.text}
              </td>
            </tr>
          )
        )}
      </tbody>
    </table>
  );
}

function Proposals({ session, studio, doc, onSelectCard, notify }: AgentStudioProps & { session: StudioSession }) {
  const titleOf = (id: string) => doc.cards[id]?.title ?? id;
  if (!session.proposals.length) {
    return (
      <Empty
        icon={<ListChecks />}
        title="No spec changes proposed"
        text="When the agent records a decision, finds follow-up work or finishes the card, its proposals appear here for you to apply."
      />
    );
  }
  const apply = (p: SpecProposal) => {
    const error = studio.setProposalState(session.cardId, p.id, 'applied');
    notify(error ?? 'Applied to the spec', error ? 'error' : 'success');
  };
  return (
    <div className="thin-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
      {session.proposals.map((p) => (
        <div key={p.id} className={cn('space-y-2 rounded-lg border p-3', p.state !== 'pending' && 'opacity-60')}>
          <div className="flex items-start gap-2">
            <button type="button" className="min-w-0 flex-1 text-left text-[13px] font-medium hover:underline cursor-pointer" onClick={() => onSelectCard(p.cardId)}>
              {describeProposal(p, titleOf)}
            </button>
            {p.state !== 'pending' && <Badge variant="outline">{p.state === 'applied' ? 'Applied' : 'Dismissed'}</Badge>}
          </div>
          <p className="text-[13px] text-muted-foreground">{p.rationale}</p>
          {(p.outcome || p.note || p.body || p.acceptance) && (
            <div className="rounded-md bg-muted/60 px-2.5 py-2">
              <MarkdownView content={[p.outcome, p.note, p.body, p.acceptance].filter(Boolean).join('\n\n')} readOnly className="text-[13px]" />
            </div>
          )}
          {p.status && <p className="text-xs text-muted-foreground">Status → {p.status}</p>}
          {p.error && <p className="text-xs text-destructive">{p.error}</p>}
          {p.state === 'pending' && (
            <div className="flex gap-2">
              <Button size="xs" onClick={() => apply(p)}>
                <Check /> Apply
              </Button>
              <Button size="xs" variant="ghost" onClick={() => studio.setProposalState(session.cardId, p.id, 'dismissed')}>
                Dismiss
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
