// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromPromise } from 'xstate';
import { editSessionMachine, hasUnsavedText, type SaveOutcome } from '../../store/editSessionMachine';
import { titleText, type SectionDraft } from '../../lib/sectionDraft';
import {
  breaches,
  edgeBreaches,
  eventTypesWithoutEdges,
  hasState,
  serialize,
  walkMachine,
  type WalkSnapshot,
} from './machineWalk';

const destination = { to: 'section' as const, ref: '01-intro#goals', scroll: false };
const rest = { to: 'rest' as const };

const walk = walkMachine({
  machine: editSessionMachine.provide({
    actors: { save: fromPromise<SaveOutcome, SectionDraft>(() => new Promise(() => {})) },
    actions: { ended: () => {}, depart: () => {} },
  }),
  input: { title: 'a', body: 'b' },
  events: [
    { type: 'TITLE', value: '' },
    { type: 'TITLE', value: 'x' },
    { type: 'TITLE', value: 'a' },
    { type: 'TITLE', value: '<!-- hidden -->' },
    { type: 'BODY', value: '' },
    { type: 'BODY', value: 'x' },
    { type: 'BODY', value: 'b' },
    { type: 'SAVE' },
    { type: 'LEAVE', destination },
    { type: 'LEAVE', destination: rest },
    { type: 'ESCAPE' },
    { type: 'DISCARD' },
    { type: 'KEEP' },
    { type: 'CLOSE' },
  ],
  replies: {
    save: {
      done: [{ saved: true }, { saved: false, reason: 'The file changed on disk' }, { saved: false, reason: null }],
      error: [new Error('The server is unreachable'), new Error('')],
    },
  },
  rest: (state) => hasState(state, 'closed'),
});

const context = (state: WalkSnapshot) => state.context as Record<string, any>;
const changed = (state: WalkSnapshot) =>
  context(state).title !== context(state).opened.title || context(state).body !== context(state).opened.body;
const saveDone = (event: { type: string }) => event.type === 'xstate.done.actor.0.editSession.saving';
const saveError = (event: { type: string }) => event.type === 'xstate.error.actor.0.editSession.saving';

describe('editing a section', () => {
  it('reaches every phase an edit can be in', () => {
    expect(walk.snapshots.size).toBe(83);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, [
        'TITLE',
        'BODY',
        'SAVE',
        'LEAVE',
        'ESCAPE',
        'DISCARD',
        'KEEP',
        'CLOSE',
        'xstate.done.actor.0.editSession.saving',
        'xstate.error.actor.0.editSession.saving',
      ])
    ).toEqual([]);
  });

  it('a refusal is shown only while the editor waits after a refused save', () => {
    expect(
      breaches(
        walk,
        (state) =>
          (hasState(state, 'refused') || context(state).refusal === null) &&
          (!hasState(state, 'refused') || (context(state).destination === null && context(state).refusal !== undefined))
      )
    ).toEqual([]);
    expect(
      edgeBreaches(walk, (edge, from, to) =>
        hasState(to, 'refused') ? hasState(from, 'saving') || edge.from === edge.to : true
      )
    ).toEqual([]);
  });

  it('a departure destination is held only while a departure is pending', () => {
    expect(
      breaches(walk, (state) => !hasState(state, 'editing') || context(state).destination === null)
    ).toEqual([]);
  });

  it('the draft as it was opened never changes', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => serialize(context(from).opened) === serialize(context(to).opened))
    ).toEqual([]);
  });

  it('a save starts only when the draft differs from what was opened', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => (hasState(to, 'saving') ? changed(from) : true))
    ).toEqual([]);
  });

  it('while a save is in flight the text cannot change', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(hasState(from, 'saving') && hasState(to, 'saving')) ||
          (context(from).title === context(to).title && context(from).body === context(to).body)
      )
    ).toEqual([]);
  });

  it('the untitled state is only for a title with no text', () => {
    expect(
      breaches(walk, (state) => !hasState(state, 'untitled') || titleText(context(state).title) === '')
    ).toEqual([]);
  });

  it('a save that succeeds closes the session, and one that is refused returns to the text', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!saveDone(edge.event)) return true;
        const saved = (edge.event as Record<string, any>).output.saved === true;
        return saved ? hasState(to, 'closed') : hasState(to, 'refused');
      })
    ).toEqual([]);
  });

  it('a refused save returns the text it saved, with the reason and no destination', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!saveDone(edge.event) || (edge.event as Record<string, any>).output.saved === true) return true;
        return (
          hasState(to, 'refused') &&
          context(to).title === context(from).title &&
          context(to).body === context(from).body &&
          context(to).destination === null &&
          context(to).refusal === (edge.event as Record<string, any>).output.reason
        );
      })
    ).toEqual([]);
  });

  it('an error while saving returns to the text with its message and no destination', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!saveError(edge.event)) return true;
        const error = (edge.event as Record<string, any>).error;
        const message = error instanceof Error && error.message ? error.message : null;
        return (
          hasState(to, 'refused') &&
          context(to).title === context(from).title &&
          context(to).body === context(from).body &&
          context(to).destination === null &&
          context(to).refusal === message
        );
      })
    ).toEqual([]);
  });

  it('a save that succeeds departs to the last destination asked for while it ran', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(hasState(from, 'saving') && hasState(to, 'closed') && saveDone(edge.event)) ||
          context(from).destination === context(to).destination
      )
    ).toEqual([]);
    expect(
      walk.edges.some(
        (edge) =>
          edge.event.type === 'LEAVE' &&
          hasState(walk.snapshots.get(edge.from) as WalkSnapshot, 'saving') &&
          context(walk.snapshots.get(edge.to) as WalkSnapshot).destination === destination
      )
    ).toBe(true);
  });

  it('leaving during a save replaces the destination instead of leaving', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'LEAVE' || !hasState(from, 'saving')) return true;
        return (
          hasState(to, 'saving') &&
          serialize(context(to).destination) === serialize((edge.event as Record<string, unknown>).destination)
        );
      })
    ).toEqual([]);
  });

  it('closing outright forgets where the author was going', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) => edge.event.type !== 'CLOSE' || (hasState(to, 'closed') && context(to).destination === null)
      )
    ).toEqual([]);
  });

  it('a leave with nothing changed departs without saving', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'LEAVE' || !hasState(from, 'editing')) return true;
        const unchanged = !changed(from) && titleText(context(from).title) !== '';
        return !unchanged || (hasState(to, 'closed') && context(to).destination !== null);
      })
    ).toEqual([]);
  });

  it('escape and discard ask before throwing away a change', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'ESCAPE' && edge.event.type !== 'DISCARD') return true;
        if (hasState(from, 'confirmingDiscard')) return hasState(to, 'closed');
        if (!hasState(from, 'editing')) return true;
        return changed(from) ? hasState(to, 'confirmingDiscard') : hasState(to, 'closed');
      })
    ).toEqual([]);
  });

  it('keep goes back to writing', () => {
    let kept = 0;
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'KEEP') return true;
        if (!hasState(from, 'confirmingDiscard')) return edge.from === edge.to;
        kept += 1;
        return hasState(to, 'editing.writing');
      })
    ).toEqual([]);
    expect(kept).toBeGreaterThan(0);
  });

  it('a changed draft never closes except through a save or a confirmed discard', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!hasState(to, 'closed') || !changed(from)) return true;
        return (
          edge.event.type === 'CLOSE' ||
          hasState(from, 'saving') ||
          hasState(from, 'confirmingDiscard')
        );
      })
    ).toEqual([]);
  });

  it('the unsaved-text helper is true exactly while a changed draft is open', () => {
    expect(
      breaches(
        walk,
        (state) =>
          hasUnsavedText(state as never) === (hasState(state, 'closed') ? false : changed(state))
      )
    ).toEqual([]);
  });

  it('a closed session can always be reached', () => {
    expect(walk.unreachableFromRest).toEqual([]);
  });
});
