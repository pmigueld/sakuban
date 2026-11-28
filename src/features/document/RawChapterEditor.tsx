import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useSelector } from '@xstate/react';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { DraftBar } from './DraftBar';
import { useAutoGrow } from './useAutoGrow';

export function RawChapterEditor({ actor, changedOnDisk }: { actor: EditSessionActor; changedOnDisk: boolean }) {
  const text = useSelector(actor, (snapshot) => snapshot.context.body);
  const saving = useSelector(actor, (snapshot) => snapshot.matches('saving'));
  const confirming = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'confirmingDiscard' }));
  const refused = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useAutoGrow(field, text);

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, [actor]);

  useEffect(() => {
    if (!root.current?.contains(document.activeElement)) field.current?.focus({ preventScroll: true });
  }, [confirming]);

  const saveOrLeave = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      actor.send({ type: 'SAVE' });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      actor.send({ type: 'ESCAPE' });
    }
  };

  return (
    <div ref={root} className="draft" data-place="raw" onKeyDown={saveOrLeave}>
      <textarea
        ref={field}
        className="draft-raw"
        value={text}
        readOnly={saving}
        spellCheck={false}
        aria-label="Chapter source"
        onChange={(event) => actor.send({ type: 'BODY', value: event.target.value })}
      />
      <DraftBar actor={actor} saveLabel="Save chapter" closable onKeep={() => field.current?.focus({ preventScroll: true })}>
        <span className="draft-aside">The whole file, exactly as it is on disk.</span>
        {changedOnDisk && !saving && !refused && (
          <span className="draft-note" role="status">
            This file has changed on disk since you opened it, so saving will be refused. Copy what you wrote, discard, and edit again.
          </span>
        )}
      </DraftBar>
    </div>
  );
}
