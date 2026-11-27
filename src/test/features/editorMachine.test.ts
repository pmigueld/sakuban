import { describe, it, expect, vi } from 'vitest';
import { createActor, fromPromise, waitFor } from 'xstate';
import { EditorContext, editorMachine } from '../../features/document/editorMachine';

interface PendingSave {
  resolve: (landed: boolean) => void;
  reject: (error: Error) => void;
}

function manualSave() {
  const pending: PendingSave[] = [];
  const save = vi.fn(
    () =>
      new Promise<boolean>((resolve, reject) => {
        pending.push({ resolve, reject });
      })
  );
  return { save, pending };
}

function start(save: () => Promise<boolean>) {
  const discard = vi.fn();
  const actor = createActor(
    editorMachine.provide({
      actors: { save: fromPromise<boolean, EditorContext>(save) },
      actions: { discard },
    }),
    { input: { initial: 'opened' } }
  ).start();
  return { actor, discard };
}

describe('editorMachine', () => {
  it('saves once even when SAVE arrives twice', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'SAVE' });
    actor.send({ type: 'SAVE' });

    expect(save).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().matches('saving')).toBe(true);

    pending[0].resolve(true);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft that is being saved when CHANGE arrives while saving', () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'CHANGE', draft: 'first edit' });
    actor.send({ type: 'SAVE' });
    actor.send({ type: 'CHANGE', draft: 'typed over the save' });
    expect(actor.getSnapshot().context.draft).toBe('first edit');

    pending[0].resolve(true);
  });

  it('returns to editing with the draft when the save did not land, and can be saved again', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'CHANGE', draft: 'first edit' });
    actor.send({ type: 'SAVE' });
    pending[0].resolve(false);
    await waitFor(actor, (snapshot) => snapshot.matches('editing'));
    expect(actor.getSnapshot().context.draft).toBe('first edit');

    actor.send({ type: 'SAVE' });
    expect(save).toHaveBeenCalledTimes(2);
    pending[1].resolve(true);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));
  });

  it('returns to editing with the draft when the save throws', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'CHANGE', draft: 'first edit' });
    actor.send({ type: 'SAVE' });
    pending[0].reject(new Error('the disk went away'));
    await waitFor(actor, (snapshot) => snapshot.matches('editing'));
    expect(actor.getSnapshot().context.draft).toBe('first edit');
  });

  it('closes when the save lands', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'CHANGE', draft: 'first edit' });
    actor.send({ type: 'SAVE' });
    pending[0].resolve(true);

    const closed = await waitFor(actor, (snapshot) => snapshot.matches('closed'));
    expect(closed.status).toBe('done');
  });

  it('discards from editing', () => {
    const { save } = manualSave();
    const { actor, discard } = start(save);

    actor.send({ type: 'CHANGE', draft: 'first edit' });
    actor.send({ type: 'DISCARD' });

    expect(discard).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().matches('closed')).toBe(true);
  });

  it('discards while a save is under way', () => {
    const { save, pending } = manualSave();
    const { actor, discard } = start(save);

    actor.send({ type: 'SAVE' });
    actor.send({ type: 'DISCARD' });

    expect(discard).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().matches('closed')).toBe(true);
    pending[0].resolve(true);
  });
});
