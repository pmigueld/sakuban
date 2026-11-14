import { X } from 'lucide-react';
import { getSection } from '../../core';
import { setMarginTab, toggleMargin } from '../../store/actions';
import { MarginTab, useApp } from '../../store/store';
import { ContextTab, HistoryTab, LinksTab } from './OtherTabs';
import { RunDetail } from './RunDetail';
import { RunsTab } from './RunsTab';

const TABS: Array<[MarginTab, string]> = [
  ['runs', 'Runs'],
  ['context', 'Context'],
  ['history', 'History'],
  ['links', 'Links'],
];

/**
 * The margin: everything about the selected section that is not its text. Implementation lives
 * here, beside the document rather than inside it.
 */
export function Margin({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const tab = useApp((s) => s.marginTab);
  const openRunId = useApp((s) => s.openRunId);
  const runs = useApp((s) => s.runs);
  const section = getSection(spec, selectedRef);
  const openRun = openRunId ? runs.find((r) => r.id === openRunId) : undefined;

  return (
    <aside className="margin" aria-label="Margin">
      <div className="flex items-start gap-2 px-3 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          {section ? (
            <>
              <div className="truncate font-serif text-[15px] font-semibold text-ink">{section.title}</div>
              <div className="num truncate text-[11px] text-ink-3">{section.ref}</div>
            </>
          ) : (
            <div className="text-[13px] text-ink-3">No section selected</div>
          )}
        </div>
        <button type="button" className="icon-btn !h-6 !w-6" title="Close the margin ( ] )" aria-label="Close the margin" onClick={toggleMargin}>
          <X size={14} />
        </button>
      </div>

      <div className="tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" className="tab" aria-selected={tab === id} onClick={() => setMarginTab(id)}>
            {label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {openRun && tab === 'runs' ? (
          <RunDetail run={openRun} readOnly={readOnly} />
        ) : !section ? (
          <p className="p-4 text-[13px] leading-relaxed text-ink-3">
            Select a section in the document to see its runs, the context a model would be given, its history and its links.
          </p>
        ) : tab === 'runs' ? (
          <RunsTab section={section} readOnly={readOnly} />
        ) : tab === 'context' ? (
          <ContextTab section={section} />
        ) : tab === 'history' ? (
          <HistoryTab section={section} />
        ) : (
          <LinksTab section={section} />
        )}
      </div>
    </aside>
  );
}
