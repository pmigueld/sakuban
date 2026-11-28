import type { ReactNode } from 'react';
import { useSelector } from '@xstate/react';
import { hasUnsavedText, type EditSessionActor } from '../../store/editSessionMachine';
import { Button } from '../../ui/Button';

interface DraftBarProps {
  actor: EditSessionActor;
  saveLabel: string;
  closable: boolean;
  hints?: ReactNode;
  children?: ReactNode;
  onKeep: () => void;
}

export function DraftBar({ actor, saveLabel, closable, hints, children, onKeep }: DraftBarProps) {
  const refusal = useSelector(actor, (snapshot) => snapshot.context.refusal);
  const unsaved = useSelector(actor, hasUnsavedText);
  const saving = useSelector(actor, (snapshot) => snapshot.matches('saving'));
  const confirming = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'confirmingDiscard' }));
  const untitled = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'untitled' }));
  const refused = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));
  const leavable = closable || unsaved;

  if (confirming) {
    return (
      <div key="ask" className="draft-bar" role="alert">
        <span className="draft-ask">
          <strong>Discard what you wrote?</strong> <span className="ui-kbd">Esc</span> again discards it.
        </span>
        <Button variant="danger" size="sm" onClick={() => actor.send({ type: 'DISCARD' })}>
          Discard
        </Button>
        <Button
          variant="quiet"
          size="sm"
          onClick={() => {
            actor.send({ type: 'KEEP' });
            onKeep();
          }}
        >
          Keep writing
        </Button>
      </div>
    );
  }

  return (
    <div key="bar" className="draft-bar">
      <Button variant="primary" size="sm" disabled={saving} onClick={() => actor.send({ type: 'SAVE' })}>
        {saving ? 'Saving…' : saveLabel}
      </Button>
      {leavable && (
        <Button variant="quiet" size="sm" disabled={saving} onClick={() => actor.send({ type: 'DISCARD' })}>
          Discard
        </Button>
      )}
      <span className="draft-keys">
        <span>
          <span className="ui-kbd">⌘</span> <span className="ui-kbd">Enter</span> save
        </span>
        {leavable && (
          <span>
            <span className="ui-kbd">Esc</span> discard
          </span>
        )}
        {hints}
      </span>
      {children}
      {untitled && (
        <span className="draft-note" role="alert">
          Give it a title first.
        </span>
      )}
      {refused && (
        <span className="draft-note" role="alert">
          Not saved. {refusal ?? 'Your text is still here.'}
        </span>
      )}
    </div>
  );
}
