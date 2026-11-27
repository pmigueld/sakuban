import { useEffect, useLayoutEffect, useRef } from 'react';
import { useMachine } from '@xstate/react';
import { fromPromise } from 'xstate';
import { openRawChapter, saveRawChapter } from '../../store/actions';
import { Button } from '../../ui/Button';
import { EditorContext, editorMachine } from './editorMachine';

function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [ref, value]);
}

export function RawChapterEditor({ chapterKey, initial, baseHash }: { chapterKey: string; initial: string; baseHash: string }) {
  const [snapshot, send] = useMachine(
    editorMachine.provide({
      actors: {
        save: fromPromise<boolean, EditorContext>(({ input }) => saveRawChapter(chapterKey, baseHash, input.draft)),
      },
      actions: { discard: () => openRawChapter(null) },
    }),
    { input: { initial } }
  );
  const { draft } = snapshot.context;
  const saving = snapshot.matches('saving');
  const textarea = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(textarea, draft);

  useEffect(() => {
    textarea.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="px-14 pb-4">
      <textarea
        ref={textarea}
        className="editor"
        value={draft}
        readOnly={saving}
        spellCheck={false}
        aria-label="Chapter source"
        onChange={(event) => send({ type: 'CHANGE', draft: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            send({ type: 'SAVE' });
          } else if (event.key === 'Escape') {
            event.preventDefault();
            send({ type: 'DISCARD' });
          }
        }}
      />
      <div className="flex items-center gap-2 text-[12px] text-ink-3">
        <Button variant="primary" size="sm" disabled={saving} onClick={() => send({ type: 'SAVE' })}>
          {saving ? 'Saving…' : 'Save chapter'}
        </Button>
        <Button variant="quiet" size="sm" onClick={() => send({ type: 'DISCARD' })}>
          Discard
        </Button>
        <span className="ml-auto">The whole file, exactly as it is on disk.</span>
      </div>
    </div>
  );
}
