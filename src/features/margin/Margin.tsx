import { useState } from 'react';
import { X } from 'lucide-react';
import { getSection } from '../../core';
import { setMarginTab, toggleMargin } from '../../store/actions';
import { MarginTab, useApp } from '../../store/store';
import { IconButton } from '../../ui/Button';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../../ui/Tabs';
import { ContextTab, HistoryTab, LinksTab } from './OtherTabs';
import { RunDetail } from './RunDetail';
import { RunsTab } from './RunsTab';

const TABS: Array<[MarginTab, string]> = [
  ['runs', 'Runs'],
  ['context', 'Context'],
  ['history', 'History'],
  ['links', 'Links'],
];

export function Margin({ readOnly }: { readOnly: boolean }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const tab = useApp((s) => s.marginTab);
  const openRun = useApp((s) => s.openRunId ? s.runs.find((run) => run.id === s.openRunId) : undefined);
  const section = getSection(spec, selectedRef);
  const elsewhere = tab === 'runs' && openRun && openRun.sectionRef !== selectedRef ? openRun : null;
  const invitation = (
    <p className="p-4 text-[13px] leading-relaxed text-ink-3">
      Select a section in the document to see its runs, the context a model would be given, its history and its links.
    </p>
  );

  return (
    <aside className="margin" aria-label="Margin">
      <div className="flex min-h-[59px] items-start gap-2 px-3 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          {elsewhere ? (
            <>
              <div className="margin-title truncate text-[15px] font-semibold text-ink">{elsewhere.sectionTitle}</div>
              <div className="num truncate text-[11px] text-ink-3">
                {elsewhere.sectionRef}
                {!spec.sectionByRef.has(elsewhere.sectionRef) && ' · no longer in the specification'}
              </div>
            </>
          ) : section ? (
            <>
              <div className="margin-title truncate text-[15px] font-semibold text-ink">{section.title}</div>
              <div className="num truncate text-[11px] text-ink-3">{section.ref}</div>
            </>
          ) : (
            <div className="text-[13px] text-ink-3">No section selected</div>
          )}
        </div>
        <IconButton label="Close the margin" tooltip="Close the margin ( ] )" size="sm" onClick={toggleMargin}>
          <X size={14} />
        </IconButton>
      </div>

      <Tabs value={tab} onValueChange={(value) => setMarginTab(value as MarginTab)} className="flex min-h-0 flex-1 flex-col">
        <TabsList aria-label="About this section">
          {TABS.map(([id, label]) => (
            <TabsTab key={id} value={id}>
              {label}
            </TabsTab>
          ))}
        </TabsList>

        <div ref={setViewport} className="min-h-0 flex-1 overflow-y-auto">
          <TabsPanel value="runs">
            {openRun ? (
              <RunDetail viewport={viewport} run={openRun} readOnly={readOnly} />
            ) : !section ? (
              invitation
            ) : (
              <RunsTab section={section} readOnly={readOnly} />
            )}
          </TabsPanel>
          <TabsPanel value="context">{section ? <ContextTab section={section} /> : invitation}</TabsPanel>
          <TabsPanel value="history">{section ? <HistoryTab section={section} /> : invitation}</TabsPanel>
          <TabsPanel value="links">{section ? <LinksTab section={section} /> : invitation}</TabsPanel>
        </div>
      </Tabs>
    </aside>
  );
}
