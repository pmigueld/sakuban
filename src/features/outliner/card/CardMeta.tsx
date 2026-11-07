import React from 'react';
import { CheckCircle2, Circle, GitBranch, History, Loader2, Lock, Unlock } from 'lucide-react';
import { useCanvasActions } from '../canvas/canvasActions';
import { CardNode } from '../../../types';
import { isClaimActive } from '../../../lib/specOps';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { MarkdownView } from './MarkdownView';

interface CardMetaProps {
  card: CardNode;
  allCards: Record<string, CardNode>;
  readOnly?: boolean;
  onFollowLink?: (cardId: string) => void;
  onReleaseClaim?: () => void;
}

export function formatRelative(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = Math.round((t - now) / 60_000);
  const abs = Math.abs(diff);
  if (abs < 1) return 'just now';
  const text = abs < 60 ? `${abs}m` : abs < 48 * 60 ? `${Math.round(abs / 60)}h` : `${Math.round(abs / 1440)}d`;
  return diff > 0 ? `in ${text}` : `${text} ago`;
}

const sectionLabel = 'mb-0.5 block text-xs font-medium text-muted-foreground';

/**
 * Collaboration details for a card: active claim, dependencies, acceptance criteria,
 * outcome and the activity log. Renders nothing for cards without such metadata.
 */
export const CardMeta: React.FC<CardMetaProps> = ({ card, allCards, readOnly = false, onFollowLink, onReleaseClaim }) => {
  const { agentSessions, openAgent } = useCanvasActions();
  const agent = agentSessions?.[card.id];
  const agentActive = agent && (agent.status === 'working' || agent.status === 'review');
  const claimed = isClaimActive(card);
  const deps = card.dependsOn ?? [];
  const log = card.log ?? [];
  if (!agentActive && !claimed && deps.length === 0 && !card.acceptance && !card.outcome && log.length === 0) return null;

  return (
    <div className="mt-3 space-y-2.5 border-t border-dashed pt-2.5 text-xs text-muted-foreground" onClick={(e) => e.stopPropagation()}>
      {agentActive && (
        <button
          type="button"
          onClick={() => openAgent?.(card.id)}
          className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-accent hover:text-accent-foreground cursor-pointer"
          title="Open in the agent studio"
        >
          {agent.status === 'working' ? <Loader2 className="size-3 animate-spin text-primary" /> : <GitBranch className="size-3 text-primary" />}
          <span className="truncate">{agent.status === 'working' ? 'Agent working' : 'Agent changes ready for review'}</span>
          <span className="ml-auto truncate font-mono text-[11px]">{agent.branch}</span>
        </button>
      )}

      {claimed && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" className="gap-1 font-mono">
            <Lock />
            {card.owner}
          </Badge>
          {card.claimExpiresAt && <span>lease ends {formatRelative(card.claimExpiresAt)}</span>}
          {!readOnly && onReleaseClaim && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onReleaseClaim}
              title="Release this claim so another agent can pick up the card"
            >
              <Unlock />
              Release
            </Button>
          )}
        </div>
      )}

      {deps.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span>Waits on</span>
          {deps.map((id) => {
            const dep = allCards[id];
            const done = dep?.status === 'done';
            return (
              <Badge
                key={id}
                asChild
                variant="outline"
                className={cn(
                  'cursor-pointer gap-1',
                  done ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'border-amber-500/40 text-amber-700 dark:text-amber-300'
                )}
              >
                <button
                  type="button"
                  disabled={!dep || !onFollowLink}
                  onClick={() => dep && onFollowLink?.(id)}
                  title={dep ? `${dep.title} (${dep.status})` : `Unknown card "${id}"`}
                >
                  {done ? <CheckCircle2 /> : <Circle />}
                  {dep?.title ?? id}
                </button>
              </Badge>
            );
          })}
        </div>
      )}

      {card.acceptance && (
        <div>
          <span className={sectionLabel}>Acceptance</span>
          <MarkdownView content={card.acceptance} onLinkClick={onFollowLink} readOnly={readOnly} />
        </div>
      )}

      {card.outcome && (
        <div className="rounded-md border-l-2 border-emerald-500/70 bg-emerald-500/5 py-1 pl-2">
          <span className={sectionLabel}>Outcome</span>
          <MarkdownView content={card.outcome} onLinkClick={onFollowLink} readOnly={readOnly} />
        </div>
      )}

      {log.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="inline-flex items-center gap-1 font-mono text-[11px] hover:text-foreground cursor-pointer">
            <History className="size-3" />
            r{card.rev ?? 0} · {log[log.length - 1].actor} {formatRelative(log[log.length - 1].at)} · history ({log.length})
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className="thin-scrollbar mt-1.5 max-h-48 space-y-1 overflow-y-auto pr-1">
              {[...log].reverse().map((entry, i) => (
                <li key={`${entry.at}-${i}`} className="leading-snug">
                  <span className="font-mono text-muted-foreground/70" title={entry.at}>
                    {formatRelative(entry.at)}
                  </span>{' '}
                  <span className="font-medium text-foreground">{entry.actor}</span> {entry.action}
                  {entry.note && <span className="block italic">{entry.note}</span>}
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
};
