import { useEffect } from 'react';
import { useSelector } from '@xstate/react';
import { titleText } from '../../lib/sectionDraft';
import { openFirstCard, suggestChapterPath } from '../../store/actions';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { useApp } from '../../store/store';
import { DraftEditor } from '../document/DraftEditor';

function FirstCard({ actor }: { actor: EditSessionActor }) {
  const specDir = useApp((s) => s.info?.specDir ?? 'spec');
  const title = useSelector(actor, (snapshot) => titleText(snapshot.context.title));

  return (
    <div className="ggroup">
      <div className="ggroup-label">
        <span className="gwait-path">
          {specDir}/{title ? suggestChapterPath(title) : '00-….md'}
        </span>
        <span className="gwait-state">· not saved yet</span>
      </div>
      <article className="gcard" data-light="selected" data-editing="true">
        <DraftEditor
          actor={actor}
          place="card"
          level={null}
          chapterKey={null}
          closable={false}
          titlePlaceholder="Title of your specification…"
          bodyPlaceholder="Start describing what to build…"
        />
      </article>
    </div>
  );
}

export function WaitingCard({ readOnly }: { readOnly: boolean }) {
  const session = useApp((s) => s.editSession);

  useEffect(() => {
    if (!readOnly && !session) openFirstCard();
  }, [readOnly, session]);

  return (
    <div className="gcanvas-frame gwait">
      <div className="gtrail-strip" />
      <div className="gcanvas">
        <div className="gcol" data-depth={0}>
          {readOnly ? (
            <p className="gwait-note">Nothing is written here yet. Leave reading mode to write the first card.</p>
          ) : (
            session?.what === 'firstCard' && <FirstCard actor={session.actor} />
          )}
        </div>
      </div>
    </div>
  );
}
