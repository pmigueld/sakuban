import React, { useMemo, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { CARD_ROLES, CARD_STATUSES, CardRole, CardStatus, DocumentState, DOC_ROOT_ID } from '../../types';
import { compileCardContextSlice, compileFullDocumentContextSlice } from '../../lib/contextCompiler';
import { computeBacklinks } from '../../lib/markdownEngine';
import { getBlockers, isClaimActive, isWorkable } from '../../lib/specOps';
import { ROLE_META, STATUS_META } from '../outliner/card/cardStyles';
import { MarkdownView } from '../outliner/card/MarkdownView';
import { formatRelative } from '../outliner/card/CardMeta';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

export type InspectorTab = 'card' | 'slice' | 'agent';

const BUDGETS = [0, 1000, 2000, 4000, 8000, 16000];
const SLICE_OPTIONS_KEY = 'sakuban_slice_options';

interface StoredSliceOptions {
  linkDepth: 1 | 2;
  siblingBodies: boolean;
  childBodies: boolean;
  budget: number;
}

function loadSliceOptions(): StoredSliceOptions {
  const fallback: StoredSliceOptions = { linkDepth: 1, siblingBodies: false, childBodies: false, budget: 0 };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(SLICE_OPTIONS_KEY) ?? '{}') };
  } catch {
    return fallback;
  }
}

interface InspectorPanelProps {
  doc: DocumentState;
  activeCardId: string;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  /** Agent studio for the selected card (desktop); omitted hides the tab. */
  agent?: React.ReactNode;
  /** Number of agent sessions needing attention, shown on the tab. */
  agentBadge?: React.ReactNode;
  onClose: () => void;
  onSelectCard: (id: string) => void;
  onUpdateStatus: (id: string, status: CardStatus) => void;
  onUpdateRole: (id: string, role: CardRole) => void;
  onReleaseClaim: (id: string) => void;
  readOnly?: boolean;
}

/** Slice size against its budget and against the whole spec. */
function SliceMeter({ tokens, budget, full, trimmed }: { tokens: number; budget?: number; full: number; trimmed: number }) {
  const over = budget !== undefined && tokens > budget;
  const ratio = full > 0 ? Math.min(1, tokens / full) : 1;
  const fill = budget ? Math.min(1, tokens / budget) : ratio;
  return (
    <div className="space-y-1 px-0.5">
      <div className="h-1 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full transition-[width]', over ? 'bg-destructive' : 'bg-primary')} style={{ width: `${Math.max(2, fill * 100)}%` }} />
      </div>
      <p className={cn('text-xs tabular-nums', over ? 'text-destructive' : 'text-muted-foreground')}>
        ~{tokens.toLocaleString()} tokens
        {budget ? ` of ${budget.toLocaleString()}` : ''}
        {full > tokens && ` · ${Math.round(ratio * 100)}% of the whole spec`}
        {trimmed > 0 && ` · ${trimmed} trimmed to fit`}
        {over && ' · still over budget'}
      </p>
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      {children}
    </section>
  );
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  doc,
  activeCardId,
  tab,
  onTabChange,
  onClose,
  onSelectCard,
  onUpdateStatus,
  onUpdateRole,
  onReleaseClaim,
  readOnly,
  agent,
  agentBadge,
}) => {
  const [scope, setScope] = useState<'card' | 'all'>('card');
  const [options, setOptionsState] = useState<StoredSliceOptions>(loadSliceOptions);
  const setOptions = (patch: Partial<StoredSliceOptions>) =>
    setOptionsState((o) => {
      const next = { ...o, ...patch };
      localStorage.setItem(SLICE_OPTIONS_KEY, JSON.stringify(next));
      return next;
    });
  const [format, setFormat] = useState<'markdown' | 'xml'>('markdown');
  const [copied, setCopied] = useState(false);
  const card = activeCardId !== DOC_ROOT_ID ? doc.cards[activeCardId] : undefined;
  const effectiveScope = card ? scope : 'all';

  const slice = useMemo(() => {
    if (effectiveScope === 'all') return compileFullDocumentContextSlice(doc);
    return compileCardContextSlice(activeCardId, doc.cards, {
      preamble: doc.preamble,
      linkDepth: options.linkDepth,
      siblingBodies: options.siblingBodies,
      childBodies: options.childBodies,
      budgetTokens: options.budget || undefined,
    });
  }, [effectiveScope, doc, activeCardId, options]);
  const fullTokens = useMemo(() => compileFullDocumentContextSlice(doc).tokenEstimate, [doc]);
  const sliceText = slice ? (format === 'xml' ? slice.xmlSlice : slice.markdownSlice) : '';
  const backlinks = useMemo(() => (card ? (computeBacklinks(doc.cards)[card.id] ?? []) : []), [doc.cards, card]);

  const copy = async () => {
    await navigator.clipboard.writeText(sliceText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <aside className="flex h-full min-w-0 flex-col bg-background">
      <Tabs value={tab === 'agent' && !agent ? 'card' : tab} onValueChange={(v) => onTabChange(v as InspectorTab)} className="flex min-h-0 flex-1 flex-col gap-0">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-2">
          <TabsList className="h-8">
            <TabsTrigger value="card" className="text-xs">
              {card ? 'Card' : 'Document'}
            </TabsTrigger>
            <TabsTrigger value="slice" className="text-xs">
              Slice
            </TabsTrigger>
            {agent && (
              <TabsTrigger value="agent" className="text-xs">
                Agent
                {agentBadge}
              </TabsTrigger>
            )}
          </TabsList>
          <div className="flex-1" />
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close inspector">
            <X />
          </Button>
        </div>

        <TabsContent value="card" className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
          {card ? (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold leading-snug">{card.title}</h3>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                  {card.id} · rev {card.rev ?? 0}
                  {card.updatedAt && ` · updated ${formatRelative(card.updatedAt)}`}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Select value={card.status} onValueChange={(v) => onUpdateStatus(card.id, v as CardStatus)} disabled={readOnly}>
                  <SelectTrigger size="sm" className="w-full" aria-label="Status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CARD_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>
                        <span className={cn('size-2 rounded-full', STATUS_META[s].dot)} />
                        {STATUS_META[s].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={card.role ?? ''} onValueChange={(v) => onUpdateRole(card.id, v as CardRole)} disabled={readOnly}>
                  <SelectTrigger size="sm" className="w-full" aria-label="Role">
                    <SelectValue placeholder="No role" />
                  </SelectTrigger>
                  <SelectContent>
                    {CARD_ROLES.map((r) => (
                      <SelectItem key={r} value={r}>
                        {ROLE_META[r].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Section label="Availability">
                <p className="text-xs text-muted-foreground">
                  {isClaimActive(card)
                    ? `Claimed by ${card.owner}${card.claimExpiresAt ? `, lease ends ${formatRelative(card.claimExpiresAt)}` : ''}.`
                    : isWorkable(card, doc.cards)
                      ? 'Ready for an agent to claim.'
                      : getBlockers(card, doc.cards).length
                        ? `Waiting on ${getBlockers(card, doc.cards).join(', ')}.`
                        : card.status === 'done'
                          ? 'Done.'
                          : card.status === 'ready' && Object.values(doc.cards).some((c) => c.parentId === card.id && c.status !== 'done')
                            ? 'Waiting on its child cards: it becomes workable when they are done.'
                            : card.status === 'in-progress'
                              ? 'In progress, not claimed.'
                              : 'Not ready yet (mark it Ready when it is fully specified).'}
                </p>
                {isClaimActive(card) && !readOnly && (
                  <Button variant="outline" size="xs" onClick={() => onReleaseClaim(card.id)}>
                    Release claim
                  </Button>
                )}
              </Section>

              {card.dependsOn?.length ? (
                <Section label="Depends on">
                  <div className="flex flex-wrap gap-1">
                    {card.dependsOn.map((id) => (
                      <Badge key={id} asChild variant="outline" className="cursor-pointer">
                        <button type="button" onClick={() => onSelectCard(id)}>
                          <span className={cn('size-1.5 rounded-full', STATUS_META[doc.cards[id]?.status ?? 'draft'].dot)} />
                          {doc.cards[id]?.title ?? id}
                        </button>
                      </Badge>
                    ))}
                  </div>
                </Section>
              ) : null}

              {card.acceptance && (
                <Section label="Acceptance criteria">
                  <MarkdownView content={card.acceptance} onLinkClick={onSelectCard} />
                </Section>
              )}
              {card.outcome && (
                <Section label="Outcome">
                  <MarkdownView content={card.outcome} onLinkClick={onSelectCard} />
                </Section>
              )}

              {backlinks.length > 0 && (
                <Section label="Referenced by">
                  <ul className="space-y-0.5">
                    {backlinks.map((id) => (
                      <li key={id}>
                        <button type="button" onClick={() => onSelectCard(id)} className="text-xs text-primary hover:underline cursor-pointer">
                          {doc.cards[id]?.title ?? id}
                        </button>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              <Section label={`History (${card.log?.length ?? 0})`}>
                {card.log?.length ? (
                  <ol className="space-y-2 border-l pl-3">
                    {[...card.log].reverse().map((e, i) => (
                      <li key={`${e.at}-${i}`} className="text-xs">
                        <div>
                          <span className="font-medium">{e.actor}</span> <span className="text-muted-foreground">{e.action}</span>
                        </div>
                        {e.note && <div className="mt-0.5 text-muted-foreground italic">{e.note}</div>}
                        <div className="text-[11px] text-muted-foreground/80" title={e.at}>
                          {formatRelative(e.at)}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-xs text-muted-foreground">No recorded changes yet.</p>
                )}
              </Section>
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold">{doc.title}</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {Object.keys(doc.cards).length} cards · {doc.mode} mode
                </p>
              </div>
              <Section label="Document brief">
                <MarkdownView content={doc.preamble ?? ''} emptyText="No brief yet. Double-click the document card to write one." />
              </Section>
            </div>
          )}
        </TabsContent>

        <TabsContent value="slice" className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 space-y-2 border-b p-2">
            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup type="single" size="sm" variant="outline" value={effectiveScope} onValueChange={(v) => v && setScope(v as 'card' | 'all')}>
                <ToggleGroupItem value="card" disabled={!card} className="text-xs">
                  This card
                </ToggleGroupItem>
                <ToggleGroupItem value="all" className="text-xs">
                  Whole spec
                </ToggleGroupItem>
              </ToggleGroup>
              <ToggleGroup type="single" size="sm" variant="outline" value={format} onValueChange={(v) => v && setFormat(v as 'markdown' | 'xml')}>
                <ToggleGroupItem value="markdown" className="text-xs">
                  Markdown
                </ToggleGroupItem>
                <ToggleGroupItem value="xml" className="text-xs">
                  XML
                </ToggleGroupItem>
              </ToggleGroup>
              <div className="flex-1" />
              <Button size="xs" onClick={copy}>
                {copied ? <Check /> : <Copy />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            {effectiveScope === 'card' && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-0.5 text-xs text-muted-foreground">
                <label className="flex items-center gap-1.5">
                  Links
                  <Select value={String(options.linkDepth)} onValueChange={(v) => setOptions({ linkDepth: Number(v) as 1 | 2 })}>
                    <SelectTrigger size="sm" className="h-7 text-xs" aria-label="Link depth">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">Direct</SelectItem>
                      <SelectItem value="2">Two hops</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                <label className="flex items-center gap-1.5">
                  <Switch size="sm" checked={options.siblingBodies} onCheckedChange={(v) => setOptions({ siblingBodies: v })} />
                  Siblings in full
                </label>
                <label className="flex items-center gap-1.5">
                  <Switch size="sm" checked={options.childBodies} onCheckedChange={(v) => setOptions({ childBodies: v })} />
                  Children in full
                </label>
                <label className="flex items-center gap-1.5">
                  Budget
                  <Select value={String(options.budget)} onValueChange={(v) => setOptions({ budget: Number(v) })}>
                    <SelectTrigger size="sm" className="h-7 text-xs" aria-label="Token budget">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {BUDGETS.map((b) => (
                        <SelectItem key={b} value={String(b)}>
                          {b ? `${b / 1000}k tokens` : 'None'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              </div>
            )}
            {slice && <SliceMeter tokens={slice.tokenEstimate} budget={'budgetTokens' in slice ? slice.budgetTokens : undefined} full={fullTokens} trimmed={'truncated' in slice ? slice.truncated.length : 0} />}
          </div>
          <pre className="thin-scrollbar min-h-0 flex-1 overflow-auto p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-foreground/90">
            {sliceText}
          </pre>
        </TabsContent>

        {agent && (
          <TabsContent value="agent" className="flex min-h-0 flex-1 flex-col">
            {agent}
          </TabsContent>
        )}
      </Tabs>
    </aside>
  );
};
