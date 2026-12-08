import { describe, expect, it, vi } from 'bun:test';
import { createActor, fromPromise, waitFor } from 'xstate';
import type { SectionDraft } from '../../lib/sectionDraft';
import { Destination, SaveOutcome, editSessionMachine, hasUnsavedText } from '../../store/editSessionMachine';

const OPENED: SectionDraft = { title: 'Runs', body: 'Every run has a branch.' };

const SAVED: SaveOutcome = { saved: true };
const REFUSED: SaveOutcome = { saved: false, reason: 'This section changed on disk while you were editing.' };
const ELSEWHERE: Destination = { to: 'section', ref: '01-engine#worktrees', scroll: false };

function manualSave() {
  const pending: Array<{ resolve: (outcome: SaveOutcome) => void; reject: (error: Error) => void }> = [];
  const save = vi.fn(
    (_draft: SectionDraft) =>
      new Promise<SaveOutcome>((resolve, reject) => {
        pending.push({ resolve, reject });
      })
  );
  return { save, pending };
}

function start(save: (draft: SectionDraft) => Promise<SaveOutcome> = async () => SAVED, opened = OPENED) {
  const ended = vi.fn();
  const departed = vi.fn();
  const actor = createActor(
    editSessionMachine.provide({
      actors: { save: fromPromise<SaveOutcome, SectionDraft>(({ input }) => save(input)) },
      actions: { ended, depart: (_, params) => departed(params.destination) },
    }),
    { input: opened }
  ).start();
  return { actor, ended, departed };
}

describe('editSessionMachine', () => {
  it('opens on the text it was given, with nothing unsaved', () => {
    const { actor } = start();
    const snapshot = actor.getSnapshot();
    expect(snapshot.matches({ editing: 'writing' })).toBe(true);
    expect(snapshot.context).toMatchObject(OPENED);
    expect(hasUnsavedText(snapshot)).toBe(false);
  });

  it('counts a changed title or a changed body as unsaved text', () => {
    const { actor } = start();
    actor.send({ type: 'TITLE', value: 'Runs and branches' });
    expect(hasUnsavedText(actor.getSnapshot())).toBe(true);
    actor.send({ type: 'TITLE', value: 'Runs' });
    expect(hasUnsavedText(actor.getSnapshot())).toBe(false);
    actor.send({ type: 'BODY', value: 'Every run has a branch and a worktree.' });
    expect(hasUnsavedText(actor.getSnapshot())).toBe(true);
  });

  it('saves the title and the body as they stand, once, however often SAVE arrives', async () => {
    const { save, pending } = manualSave();
    const { actor, ended } = start(save);

    actor.send({ type: 'BODY', value: 'New text.' });
    actor.send({ type: 'SAVE' });
    actor.send({ type: 'SAVE' });

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ title: 'Runs', body: 'New text.' });
    expect(actor.getSnapshot().matches('saving')).toBe(true);

    pending[0].resolve(SAVED);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('closes without writing when nothing was changed', () => {
    const save = vi.fn(async () => SAVED);
    const { actor, ended } = start(save);

    actor.send({ type: 'SAVE' });

    expect(actor.getSnapshot().matches('closed')).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('does not take typing while the save is on its way', () => {
    const { save } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'BODY', value: 'First edit.' });
    actor.send({ type: 'SAVE' });
    actor.send({ type: 'BODY', value: 'Typed over the save.' });
    actor.send({ type: 'ESCAPE' });

    expect(actor.getSnapshot().matches('saving')).toBe(true);
    expect(actor.getSnapshot().context.body).toBe('First edit.');
  });

  it('stays open with the text when the save is refused', async () => {
    const { save, pending } = manualSave();
    const { actor, ended } = start(save);

    actor.send({ type: 'BODY', value: 'Refused text.' });
    actor.send({ type: 'SAVE' });
    pending[0].resolve(REFUSED);
    await waitFor(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));

    expect(actor.getSnapshot().context.body).toBe('Refused text.');
    expect(actor.getSnapshot().context.refusal).toBe('This section changed on disk while you were editing.');
    expect(hasUnsavedText(actor.getSnapshot())).toBe(true);
    expect(ended).not.toHaveBeenCalled();
  });

  it('forgets why a save was refused once the author types on', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'BODY', value: 'Refused text.' });
    actor.send({ type: 'SAVE' });
    pending[0].resolve(REFUSED);
    await waitFor(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));

    actor.send({ type: 'BODY', value: 'Refused text, mended.' });
    expect(actor.getSnapshot().matches({ editing: 'writing' })).toBe(true);
    expect(actor.getSnapshot().context.refusal).toBeNull();
  });

  it('stays open with the text when the save fails outright', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'BODY', value: 'Text the disk did not take.' });
    actor.send({ type: 'SAVE' });
    pending[0].reject(new Error('disk full'));
    await waitFor(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));

    expect(actor.getSnapshot().context.body).toBe('Text the disk did not take.');
    expect(actor.getSnapshot().context.refusal).toBe('disk full');
  });

  it('saves again after a refusal once the author asks', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'BODY', value: 'Second try.' });
    actor.send({ type: 'SAVE' });
    pending[0].resolve(REFUSED);
    await waitFor(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));

    actor.send({ type: 'SAVE' });
    pending[1].resolve(SAVED);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('refuses to save a card with no title, and says so until the author types', () => {
    const save = vi.fn(async () => SAVED);
    const { actor } = start(save);

    actor.send({ type: 'TITLE', value: '   ' });
    actor.send({ type: 'SAVE' });

    expect(actor.getSnapshot().matches({ editing: 'untitled' })).toBe(true);
    expect(save).not.toHaveBeenCalled();

    actor.send({ type: 'TITLE', value: 'Runs' });
    expect(actor.getSnapshot().matches({ editing: 'writing' })).toBe(true);
  });

  it('closes on Escape when nothing was changed', () => {
    const { actor, ended } = start();
    actor.send({ type: 'ESCAPE' });
    expect(actor.getSnapshot().matches('closed')).toBe(true);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('asks once before Escape discards changed text', () => {
    const { actor, ended } = start();

    actor.send({ type: 'BODY', value: 'An hour of writing.' });
    actor.send({ type: 'ESCAPE' });

    expect(actor.getSnapshot().matches({ editing: 'confirmingDiscard' })).toBe(true);
    expect(actor.getSnapshot().context.body).toBe('An hour of writing.');
    expect(ended).not.toHaveBeenCalled();

    actor.send({ type: 'ESCAPE' });
    expect(actor.getSnapshot().matches('closed')).toBe(true);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('asks before the Discard button drops changed text too', () => {
    const { actor } = start();
    actor.send({ type: 'TITLE', value: 'Runs, renamed' });
    actor.send({ type: 'DISCARD' });
    expect(actor.getSnapshot().matches({ editing: 'confirmingDiscard' })).toBe(true);
    actor.send({ type: 'DISCARD' });
    expect(actor.getSnapshot().matches('closed')).toBe(true);
  });

  it('goes back to writing when the author keeps the text, or simply types on', () => {
    const { actor } = start();

    actor.send({ type: 'BODY', value: 'Kept.' });
    actor.send({ type: 'ESCAPE' });
    actor.send({ type: 'KEEP' });
    expect(actor.getSnapshot().matches({ editing: 'writing' })).toBe(true);

    actor.send({ type: 'ESCAPE' });
    actor.send({ type: 'BODY', value: 'Kept, and more.' });
    expect(actor.getSnapshot().matches({ editing: 'writing' })).toBe(true);
    expect(actor.getSnapshot().context.body).toBe('Kept, and more.');
  });

  it('asks before discarding text whose save was refused', async () => {
    const { save, pending } = manualSave();
    const { actor } = start(save);

    actor.send({ type: 'BODY', value: 'Refused text.' });
    actor.send({ type: 'SAVE' });
    pending[0].resolve(REFUSED);
    await waitFor(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));

    actor.send({ type: 'ESCAPE' });
    expect(actor.getSnapshot().matches({ editing: 'confirmingDiscard' })).toBe(true);
  });

  it('closes at once when told to, whatever it was doing', () => {
    const { save } = manualSave();
    const { actor, ended } = start(save);

    actor.send({ type: 'BODY', value: 'Gone with its section.' });
    actor.send({ type: 'SAVE' });
    actor.send({ type: 'CLOSE' });

    expect(actor.getSnapshot().matches('closed')).toBe(true);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(hasUnsavedText(actor.getSnapshot())).toBe(false);
  });
});

describe('leaving the editor for somewhere else', () => {
  it('goes at once when nothing was changed', () => {
    const save = vi.fn(async () => SAVED);
    const { actor, ended, departed } = start(save);

    actor.send({ type: 'LEAVE', destination: ELSEWHERE });

    expect(actor.getSnapshot().matches('closed')).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(departed).toHaveBeenCalledWith(ELSEWHERE);
  });

  it('saves changed text first, and goes only once it has landed', async () => {
    const { save, pending } = manualSave();
    const { actor, departed } = start(save);

    actor.send({ type: 'BODY', value: 'Text worth keeping.' });
    actor.send({ type: 'LEAVE', destination: ELSEWHERE });

    expect(save).toHaveBeenCalledWith({ title: 'Runs', body: 'Text worth keeping.' });
    expect(actor.getSnapshot().matches('saving')).toBe(true);
    expect(departed).not.toHaveBeenCalled();

    pending[0].resolve(SAVED);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));
    expect(departed).toHaveBeenCalledWith(ELSEWHERE);
  });

  it('stays, with the text, when the save is refused, and forgets where the author was going', async () => {
    const { save, pending } = manualSave();
    const { actor, ended, departed } = start(save);

    actor.send({ type: 'BODY', value: 'Text the file would not take.' });
    actor.send({ type: 'LEAVE', destination: ELSEWHERE });
    pending[0].resolve(REFUSED);
    await waitFor(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));

    expect(actor.getSnapshot().context.body).toBe('Text the file would not take.');
    expect(actor.getSnapshot().context.destination).toBeNull();
    expect(departed).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();

    actor.send({ type: 'SAVE' });
    pending[1].resolve(SAVED);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));
    expect(departed).toHaveBeenCalledWith(null);
  });

  it('goes to the last place asked for when the author moves again while the save is on its way', async () => {
    const { save, pending } = manualSave();
    const { actor, departed } = start(save);
    const later: Destination = { to: 'edit', ref: '01-engine#agents' };

    actor.send({ type: 'BODY', value: 'Text.' });
    actor.send({ type: 'LEAVE', destination: ELSEWHERE });
    actor.send({ type: 'LEAVE', destination: later });
    pending[0].resolve(SAVED);
    await waitFor(actor, (snapshot) => snapshot.matches('closed'));

    expect(save).toHaveBeenCalledTimes(1);
    expect(departed).toHaveBeenCalledTimes(1);
    expect(departed).toHaveBeenCalledWith(later);
  });

  it('does not leave a card that has text but no title', () => {
    const save = vi.fn(async () => SAVED);
    const { actor, departed } = start(save, { title: '', body: '' });

    actor.send({ type: 'BODY', value: 'Text with no title above it.' });
    actor.send({ type: 'LEAVE', destination: ELSEWHERE });

    expect(actor.getSnapshot().matches({ editing: 'untitled' })).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(departed).not.toHaveBeenCalled();
  });

  it('goes nowhere after a plain save, a discard or a forced close', async () => {
    const saved = start();
    saved.actor.send({ type: 'BODY', value: 'Saved.' });
    saved.actor.send({ type: 'SAVE' });
    await waitFor(saved.actor, (snapshot) => snapshot.matches('closed'));
    expect(saved.departed).toHaveBeenCalledWith(null);

    const discarded = start();
    discarded.actor.send({ type: 'ESCAPE' });
    expect(discarded.departed).toHaveBeenCalledWith(null);

    const { save } = manualSave();
    const closed = start(save);
    closed.actor.send({ type: 'BODY', value: 'Leaving.' });
    closed.actor.send({ type: 'LEAVE', destination: ELSEWHERE });
    closed.actor.send({ type: 'CLOSE' });
    expect(closed.departed).toHaveBeenCalledWith(null);
  });
});
