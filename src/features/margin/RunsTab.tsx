import { useMachine } from '@xstate/react';
import { fromPromise } from 'xstate';
import { memo, useEffect, useMemo, useState } from 'react';
import { Columns3, Play } from 'lucide-react';
import { AgentInfo, Run, RunTarget, Section, SpecWorkspace, compileContext, getDescendants } from '../../core';
import { loadRunsAndAgents, openRun, setMarginTab, setScope, setView, startRuns, toggleCompare } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatAgo, formatDuration, formatTokens, plural } from '../../lib/format';
import { ISOLATION_EXPLAINED, ISOLATION_WORD } from '../../lib/isolation';
import { sectionRunSelector } from '../../lib/runSelectors';
import { endingLabel, isActive, runDurationMs, runLabel, staleness, sumTokens } from '../../lib/runs';
import { Button } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox';
import { Input } from '../../ui/Input';
import { Segmented } from '../../ui/Segmented';
import { Select } from '../../ui/Select';
import { ToggleChip } from '../../ui/Toggle';
import { IncomingSection } from '../incoming/Incoming';
import { CheckWord, costLabel, LinesChanged, RunStatusBadge, TokenLine } from '../runs/RunBits';
import { runLaunchMachine } from './runLaunchMachine';

const launchLogic = runLaunchMachine.provide({
  actors: { start: fromPromise(({ input }) => startRuns(input.ref, input.scope, input.targets)) },
});

const STORAGE_KEY = 'sakuban_run_targets';

interface Choice {
  picked: string[];
  efforts: Record<string, string>;
  custom: Record<string, string[]>;
}

function loadChoice(): Choice {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Choice> | null;
    return { picked: raw?.picked ?? [], efforts: raw?.efforts ?? {}, custom: raw?.custom ?? {} };
  } catch {
    return { picked: [], efforts: {}, custom: {} };
  }
}

const keyOf = (agentId: string, model: string) => `${agentId}\n${model}`;

function AgentModels({ agent, choice, onChange }: { agent: AgentInfo; choice: Choice; onChange: (next: Choice) => void }) {
  const [filter, setFilter] = useState('');
  const [typed, setTyped] = useState('');
  const custom = choice.custom[agent.id] ?? [];
  const models = [...agent.models, ...custom.filter((id) => !agent.models.some((m) => m.id === id)).map((id) => ({ id, label: id }))];
  const isPicked = (model: string) => choice.picked.includes(keyOf(agent.id, model));
  const many = models.length > 8;
  const q = filter.trim().toLowerCase();
  const shown = many ? models.filter((m) => isPicked(m.id) || (q ? m.id.toLowerCase().includes(q) : false)).slice(0, 24) : models;

  const toggle = (model: string) => {
    const key = keyOf(agent.id, model);
    onChange({ ...choice, picked: isPicked(model) ? choice.picked.filter((k) => k !== key) : [...choice.picked, key] });
  };

  const addTyped = () => {
    const id = typed.trim();
    if (!id) return;
    onChange({
      ...choice,
      custom: { ...choice.custom, [agent.id]: custom.includes(id) ? custom : [...custom, id] },
      picked: isPicked(id) ? choice.picked : [...choice.picked, keyOf(agent.id, id)],
    });
    setTyped('');
  };

  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className={`text-[12.5px] font-semibold ${agent.available ? 'text-ink' : 'text-ink-2'}`}>{agent.label}</span>
        {agent.available && <span className="num text-[10.5px] text-ink-3">{agent.version}</span>}
        <span className="text-[11px] text-ink-3" title={ISOLATION_EXPLAINED[agent.isolation]}>
          {ISOLATION_WORD[agent.isolation]}
        </span>
        {agent.available && agent.efforts.length > 0 && (
          <div className="ml-auto flex items-center gap-1.5 text-[11px] text-ink-3">
            <span>Effort</span>
            <Select
              size="sm"
              label={`${agent.label} effort`}
              value={choice.efforts[agent.id] || 'default'}
              onValueChange={(next) => onChange({ ...choice, efforts: { ...choice.efforts, [agent.id]: next === 'default' ? '' : next } })}
              options={[{ value: 'default', label: 'default' }, ...agent.efforts.map((effort) => ({ value: effort, label: effort }))]}
            />
          </div>
        )}
      </div>
      {!agent.available && <p className="mt-0.5 text-[11.5px] leading-snug text-ink-3">{agent.reason ?? 'not installed'}</p>}
      {agent.billingNote && <p className="mt-0.5 text-[11.5px] leading-snug text-warn">{agent.billingNote}</p>}
      {agent.available && (
        <>
          {many && (
            <Input
              size="sm"
              className="mt-1.5"
              placeholder={`Filter ${models.length} models`}
              aria-label={`Filter ${agent.label} models`}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          )}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {shown.map((model) => (
              <ToggleChip key={model.id} pressed={isPicked(model.id)} onPressedChange={() => toggle(model.id)} title={model.id}>
                {model.label}
              </ToggleChip>
            ))}
            {many && shown.length === 0 && <span className="text-[11.5px] text-ink-3">Type to find a model.</span>}
          </div>
          <form
            className="mt-1.5 flex gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              addTyped();
            }}
          >
            <Input
              size="sm"
              mono
              className="min-w-0 flex-1"
              placeholder="Another model id"
              aria-label={`Another ${agent.label} model id`}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={!typed.trim()}>
              Add
            </Button>
          </form>
        </>
      )}
    </div>
  );
}

const NO_AGENTS = 'No agent is installed on this machine. Sakuban drives command-line agents such as Claude Code or opencode.';

function Launcher({ section }: { section: Section }) {
  const spec = useApp((s) => s.spec);
  const discovery = useApp((s) => s.agentDiscovery);
  const agents = discovery.status === 'ready' ? discovery.agents : [];
  const scope = useApp((s) => s.scope);
  const available = useApp((s) => s.runsAvailable);
  const canMakeFirstCheckpoint = useApp((s) => s.runsAvailable.blocker === 'no-commits' && (s.git?.dirtySpecFiles.length ?? 0) > 0);
  const [choice, setChoice] = useState<Choice>(loadChoice);
  const [launch, send] = useMachine(launchLogic);
  const starting = launch.matches('starting');

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
    } catch {}
  }, [choice]);

  const context = useMemo(() => compileContext(spec, section.ref, scope), [spec, section.ref, scope]);
  const beneath = useMemo(() => getDescendants(spec, section).length, [spec, section]);

  const targets: RunTarget[] = choice.picked
    .map((key) => {
      const [agentId, model] = key.split('\n');
      return { agentId, model, effort: choice.efforts[agentId] || null };
    })
    .filter((target) => agents.some((a) => a.id === target.agentId && a.available));

  return (
    <div className="ui-card p-3">
      <div className="flex items-center justify-between gap-2">
        <Segmented
          label="Scope"
          value={scope}
          onValueChange={(next) => setScope(next)}
          options={[
            { value: 'slice', label: 'Slice' },
            { value: 'chain', label: 'Chain' },
          ]}
        />
        {context && (
          <span className="num text-[11.5px] text-ink-3" title={`${context.chars.toLocaleString('en-US')} characters of context will be sent`}>
            ≈{formatTokens(context.tokensEstimate)} tokens of context
          </span>
        )}
      </div>
      <p className="mt-1.5 text-[12px] leading-snug text-ink-3">
        {scope === 'slice'
          ? beneath > 0
            ? `This section only. The ${plural(beneath, 'section')} beneath it are separate slices.`
            : 'This section only.'
          : beneath > 0
            ? `This section and the ${plural(beneath, 'section')} beneath it, as one piece of work.`
            : 'This section has nothing beneath it, so a chain is the same as a slice.'}
      </p>

      {!available.available ? (
        <div className="run-note mt-3 space-y-2 text-[12.5px] leading-snug text-ink-2">
          <p>{available.reason?.split(/`([^`]+)`/).map((part, i) =>
            i % 2 === 1 ? <code className="doc-path" key={i}>{part}</code> : part
          ) ?? 'Runs are not available in this workspace.'}</p>
          {canMakeFirstCheckpoint && (
            <Button size="sm" onClick={() => setMarginTab('history')}>Open History to make a checkpoint</Button>
          )}
        </div>
      ) : discovery.status === 'loading' ? (
        <p className="mt-3 text-[12.5px] text-ink-3">Looking for agents…</p>
      ) : discovery.status === 'failed' ? (
        <div className="run-note mt-3 space-y-2">
          <p className="text-[12.5px]">Could not check which agents are installed.</p>
          <p className="text-[12px] text-ink-2">{discovery.reason}</p>
          <Button size="sm" onClick={() => void loadRunsAndAgents()}>Try again</Button>
        </div>
      ) : discovery.status === 'empty' ? (
        <div className="mt-3 space-y-2">
          <p className="text-[12.5px] leading-snug text-ink-2">{NO_AGENTS}</p>
          <Button size="sm" onClick={() => void loadRunsAndAgents()}>Try again</Button>
        </div>
      ) : (
        <>
          <div className="mt-3 space-y-3">
            {agents.map((agent) => (
              <AgentModels key={agent.id} agent={agent} choice={choice} onChange={setChoice} />
            ))}
          </div>
          {!agents.some((a) => a.available) && (
            <p className="mt-3 text-[12.5px] leading-snug text-ink-2">
              {NO_AGENTS}
            </p>
          )}
          <Button
            variant="primary"
            className="mt-3 w-full"
            disabled={targets.length === 0 || starting}
            onClick={() => send({ type: 'START', launch: { ref: section.ref, scope, targets } })}
          >
            <Play size={13} />
            {starting ? 'Starting…' : targets.length === 0 ? 'Choose a model to run' : `Run on ${plural(targets.length, 'model')}`}
          </Button>
        </>
      )}
    </div>
  );
}

const RunRow = memo(function RunRow({ run, spec, ticked, covering }: { run: Run; spec: SpecWorkspace; ticked: boolean; covering?: string }) {
  const stale = staleness(spec, run);
  const duration = runDurationMs(run);
  const files = run.outcome?.files.length ?? 0;
  return (
    <div className="run-row" data-ticked={ticked}>
      <div className="flex items-start gap-2">
        <Checkbox checked={ticked} onCheckedChange={() => toggleCompare(run.id)} className="mt-1 shrink-0">
          <span className="sr-only">Compare {runLabel(run)}</span>
        </Checkbox>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openRun(run.id)}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[13px] font-semibold text-ink">{runLabel(run)}</span>
            <RunStatusBadge status={run.status} ending={endingLabel(run)} />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-3">
            <span>{run.scope === 'chain' ? 'Chain' : 'Slice'}</span>
            <span>{formatDuration(duration)}</span>
            <span>{formatAgo(run.createdAt)}</span>
            {run.parentRunId && <span>{run.continuation === 'resume' ? 'resumed' : 'continuation'}</span>}
            <CheckWord run={run} />
            {covering && <span>from {covering}</span>}
          </div>
          <div className="mt-1.5">
            <TokenLine usage={run.usage} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-3">
            {run.outcome && (
              <span className="num">
                <LinesChanged added={run.outcome.added} removed={run.outcome.removed} /> in {plural(files, 'file')}
              </span>
            )}
            {run.outcome && run.outcome.specFiles.length > 0 && <span>proposes spec changes</span>}
            {run.usage.costUsd !== null && <span className="num">{costLabel(run)}</span>}
            {stale === 'stale' && !isActive(run) && <span className="text-warn">spec changed since</span>}
            {run.verdict && <span className={run.verdict === 'adopted' ? 'text-ok' : 'text-ink-3'}>{run.verdict}</span>}
          </div>
        </button>
      </div>
    </div>
  );
});

export function RunsTab({ section, readOnly }: { section: Section; readOnly: boolean }) {
  const selectRuns = useMemo(() => sectionRunSelector(section.ref), [section.ref]);
  const runs = useApp((s) => selectRuns(s.runs));
  const spec = useApp((s) => s.spec);
  const compareIds = useApp((s) => s.compareIds);
  const runMode = useApp((s) => s.runMode);
  const runRecord = useApp((s) => s.runRecord);
  const unread = runRecord.status === 'unread';

  const { direct, covering } = useMemo(() => {
    const sorted = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      direct: sorted.filter((r) => r.sectionRef === section.ref),
      covering: sorted.filter((r) => r.sectionRef !== section.ref),
    };
  }, [runs, section.ref]);
  const totals = useMemo(() => sumTokens(direct), [direct]);
  const working = useMemo(() => [...direct, ...covering].filter(isActive), [direct, covering]);

  return (
    <div className="space-y-4 p-3">
      <IncomingSection sectionRef={section.ref} readOnly={readOnly} />
      {runMode === 'execute' ? (
        readOnly ? (
          <p className="run-note text-[12.5px] leading-snug text-ink-2">
            Reading mode is on, so nothing can be started or changed. Turn it off in the header to run this section.
          </p>
        ) : (
          <Launcher section={section} />
        )
      ) : (
        <p className="run-note text-[12.5px] leading-snug text-ink-2">
          Agents run from the Sakuban desktop app. This copy shows runs but does not start them.
        </p>
      )}
      {runRecord.status === 'unread' && (
        <p className="run-note text-[12.5px] leading-snug text-ink-2" role="alert">
          The record of runs could not be read: {runRecord.reason} It is read again when the server answers.
        </p>
      )}
      {working.length > 0 && (
        <p className="run-note text-[12.5px] leading-snug text-ink-2" data-working-note>
          {working.length === 1
            ? `The run on this section works from the version it started with. Edits you make now are kept: when its changes come back, they are merged with yours, and only lines you both changed ask you to choose.`
            : `${working.length} runs on this section work from the version they started with. Edits you make now are kept: when their changes come back, they are merged with yours, and only lines you both changed ask you to choose.`}
        </p>
      )}

      {(direct.length > 0 || !unread) && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="ui-label">{direct.length === 0 ? 'No runs yet' : plural(direct.length, 'run')}</span>
            {compareIds.length >= 2 && (
              <Button size="sm" onClick={() => setView('compare')}>
                <Columns3 size={13} /> Compare {compareIds.length}
              </Button>
            )}
          </div>
          {direct.length === 0 ? (
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              Nothing has been run against this section. Each run gets its own branch and worktree, and its tokens, log and changes are kept
              here.
            </p>
          ) : (
            <div className="space-y-2">
              {direct.map((run) => (
                <RunRow key={run.id} run={run} spec={spec} ticked={compareIds.includes(run.id)} />
              ))}
              {direct.length > 1 && (
                <div className="px-1 pt-1 text-[11.5px] text-ink-3">
                  All {direct.length} runs: <TokenLine usage={totals} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {covering.length > 0 && (
        <div>
          <div className="ui-label mb-2">Covered by chains above</div>
          <div className="space-y-2">
            {covering.map((run) => (
              <RunRow key={run.id} run={run} spec={spec} ticked={compareIds.includes(run.id)} covering={spec.sectionByRef.get(run.sectionRef)?.title ?? run.sectionTitle} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
