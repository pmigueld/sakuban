import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, fromCallback } from 'xstate';
import { canvasGestureMachine, type Aim, type GestureEvent, type Press } from '../../features/columns/gestureMachine';

const press = (x = 100, y = 100, button = 0): Press => ({ pointerId: 1, button, x, y, left: 300, top: 200, column: null });
const PAN_PRESS = (at: Partial<Press> = {}): GestureEvent => ({ type: 'PAN_PRESS', press: { ...press(), ...at } });
const HEAD_PRESS = (ref = 'a', at: Partial<Press> = {}): GestureEvent => ({ type: 'HEAD_PRESS', ref, press: { ...press(), ...at } });
const MOVE = (x: number, y: number, buttons = 1, aim: Aim | null = null): GestureEvent => ({ type: 'MOVE', x, y, buttons, aim });
const RELEASE: GestureEvent = { type: 'RELEASE' };
const CANCEL: GestureEvent = { type: 'CANCEL' };
const ESCAPE: GestureEvent = { type: 'ESCAPE' };
const BLUR: GestureEvent = { type: 'BLUR' };

const okAim = (over = 'b', placement: 'before' | 'after' | 'child' = 'after'): Aim => ({
  over,
  placement,
  preview: { ok: true, fromLevel: 2, level: 2, parentRef: 'p', text: `After “${over}”` },
});
const refusedAim = (over = 'c'): Aim => ({ over, placement: 'after', preview: { ok: false, text: 'Sections move within their own chapter.' } });

/** The effects the chart asks for, as spies, and the click that follows a gesture as the one input it is given. */
function start() {
  const spies = {
    blockSelection: vi.fn(),
    allowSelection: vi.fn(),
    clearSelection: vi.fn(),
    capturePointer: vi.fn(),
    markPanning: vi.fn(),
    markDragging: vi.fn(),
    unmark: vi.fn(),
    panBy: vi.fn(),
    moveGhost: vi.fn(),
    drop: vi.fn(),
  };
  const swallowed: string[] = [];
  const windowListeners = vi.fn();
  const actor = createActor(
    canvasGestureMachine.provide({
      actions: spies,
      actors: {
        windowListeners: fromCallback(({ input }) => {
          windowListeners(input);
        }),
        autoScroll: fromCallback(() => {}),
        clickSwallow: fromCallback(({ input }) => {
          swallowed.push(input.type);
        }),
      },
    })
  );
  actor.start();
  const send = (event: GestureEvent) => actor.send(event);
  const state = () => actor.getSnapshot();
  return { actor, send, state, spies, swallowed, windowListeners };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the paths through the chart', () => {
  it('a pan press released below the threshold is a click: idle again, nothing but selection to undo', () => {
    const { send, state, spies, swallowed } = start();
    send(PAN_PRESS());
    expect(state().matches({ pressed: { pan: 'pending' } })).toBe(true);
    send(MOVE(102, 100));
    send(RELEASE);
    expect(state().matches('idle')).toBe(true);
    expect(spies.panBy).not.toHaveBeenCalled();
    expect(spies.clearSelection).not.toHaveBeenCalled();
    expect(spies.blockSelection).toHaveBeenCalledTimes(1);
    expect(spies.allowSelection).toHaveBeenCalledTimes(1);
    expect(swallowed).toEqual([]);
  });

  it('a pan moved past the threshold is active, pans on that move, and settles after its release', () => {
    const { send, state, spies, swallowed } = start();
    send(PAN_PRESS());
    send(MOVE(140, 130));
    expect(state().matches({ pressed: { pan: 'active' } })).toBe(true);
    expect(spies.panBy).toHaveBeenCalledTimes(1);

    send(MOVE(150, 130));
    expect(spies.panBy).toHaveBeenCalledTimes(2);

    send(RELEASE);
    expect(state().matches('settling')).toBe(true);
    expect(swallowed).toEqual(['click']);
    vi.runOnlyPendingTimers();
    expect(state().matches('idle')).toBe(true);
  });

  it('a pan the browser cancels settles like a release', () => {
    const { send, state } = start();
    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(CANCEL);
    expect(state().matches('settling')).toBe(true);
  });

  it('a drag below the threshold is a click: a release goes back to idle and drops nothing', () => {
    const { send, state, spies, swallowed } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(102, 100, 1, okAim()));
    send(RELEASE);
    expect(state().matches('idle')).toBe(true);
    expect(spies.drop).not.toHaveBeenCalled();
    expect(swallowed).toEqual([]);
  });

  it('a drag past the threshold is active with nowhere to drop, and its release settles without a drop', () => {
    const { send, state, spies, swallowed } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, null));
    expect(state().matches({ pressed: { drag: { active: 'nowhere' } } })).toBe(true);
    send(RELEASE);
    expect(state().matches('settling')).toBe(true);
    expect(spies.drop).not.toHaveBeenCalled();
    expect(swallowed).toEqual(['click']);
    vi.runOnlyPendingTimers();
    expect(state().matches('idle')).toBe(true);
  });
});

describe('selection', () => {
  it('blocks selection once on every entry to pressed, and allows it once on every way out', () => {
    const { send, spies } = start();
    // A pan: release.
    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(RELEASE);
    expect(spies.blockSelection).toHaveBeenCalledTimes(1);
    expect(spies.allowSelection).toHaveBeenCalledTimes(1);
  });

  it('allows selection on a cancel, on Escape then release, on blur, on a pending press released, and on a move with no button held', () => {
    const { send, spies } = start();
    const count = () => [spies.blockSelection.mock.calls.length, spies.allowSelection.mock.calls.length];

    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(CANCEL);
    vi.runOnlyPendingTimers();
    expect(count()).toEqual([1, 1]);

    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, null));
    send(ESCAPE);
    send(RELEASE);
    vi.runOnlyPendingTimers();
    expect(count()).toEqual([2, 2]);

    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, null));
    send(BLUR);
    expect(count()).toEqual([3, 3]);

    send(PAN_PRESS());
    send(RELEASE);
    expect(count()).toEqual([4, 4]);

    send(PAN_PRESS());
    send(MOVE(140, 130, 0));
    expect(count()).toEqual([5, 5]);
  });

  it('is never blocked while idle or settling', () => {
    const { send, spies, state } = start();
    expect(spies.blockSelection).not.toHaveBeenCalled();
    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(RELEASE);
    expect(state().matches('settling')).toBe(true);
    expect(spies.allowSelection).toHaveBeenCalledTimes(1);
    expect(spies.blockSelection).toHaveBeenCalledTimes(1);
  });

  it('clears the selection on entering either active state, not on a press', () => {
    const { send, spies } = start();
    send(PAN_PRESS());
    expect(spies.clearSelection).not.toHaveBeenCalled();
    send(MOVE(140, 130));
    expect(spies.clearSelection).toHaveBeenCalledTimes(1);
    send(RELEASE);
    vi.runOnlyPendingTimers();

    send(HEAD_PRESS('a'));
    expect(spies.clearSelection).toHaveBeenCalledTimes(1);
    send(MOVE(104, 100, 1, null));
    expect(spies.clearSelection).toHaveBeenCalledTimes(2);
  });
});

describe('dragging', () => {
  it('a move with an ok aim is aimed, a refused aim is refused, and no aim is nowhere', () => {
    const { send, state } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, okAim()));
    expect(state().matches({ pressed: { drag: { active: 'aimed' } } })).toBe(true);
    send(MOVE(104, 110, 1, refusedAim()));
    expect(state().matches({ pressed: { drag: { active: 'refused' } } })).toBe(true);
    send(MOVE(104, 120, 1, null));
    expect(state().matches({ pressed: { drag: { active: 'nowhere' } } })).toBe(true);
  });

  it('a release in aimed drops once, with the dragged ref, the target and the placement', () => {
    const { send, spies, state } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, okAim('b', 'child')));
    send(RELEASE);
    expect(state().matches('settling')).toBe(true);
    expect(spies.drop).toHaveBeenCalledTimes(1);
    const { context } = spies.drop.mock.calls[0][0] as { context: { ref: string; aim: Aim } };
    expect(context.ref).toBe('a');
    expect(context.aim.over).toBe('b');
    expect(context.aim.placement).toBe('child');
  });

  it('a release in nowhere or refused does not drop', () => {
    const { send, spies } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, refusedAim()));
    send(RELEASE);
    vi.runOnlyPendingTimers();

    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, null));
    send(RELEASE);
    expect(spies.drop).not.toHaveBeenCalled();
  });

  it('Escape cancels: moves change nothing, and the release settles without a drop', () => {
    const { send, spies, state, swallowed } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, okAim()));
    send(ESCAPE);
    expect(state().matches({ pressed: { drag: 'cancelled' } })).toBe(true);
    send(MOVE(104, 150, 1, okAim('c')));
    expect(state().matches({ pressed: { drag: 'cancelled' } })).toBe(true);
    expect(state().context.aim?.over).toBe('b');
    send(RELEASE);
    expect(state().matches('settling')).toBe(true);
    expect(spies.drop).not.toHaveBeenCalled();
    expect(swallowed).toEqual(['click']);
  });

  it('Escape before the threshold is an ordinary end: idle, nothing swallowed', () => {
    const { send, state, swallowed } = start();
    send(HEAD_PRESS('a'));
    send(ESCAPE);
    expect(state().matches('idle')).toBe(true);
    expect(swallowed).toEqual([]);
  });

  it('blur while dragging settles, and swallows the click', () => {
    const { send, state, swallowed } = start();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, null));
    send(BLUR);
    expect(state().matches('settling')).toBe(true);
    expect(swallowed).toEqual(['click']);
  });

  // Released outside the page: the next move arrives with no button held, and nothing is dropped.
  it('a drag let go where the page could not see it ends without a drop, aimed or not', () => {
    const { send, state, spies } = start();
    send(HEAD_PRESS());
    send(MOVE(102, 100, 0));
    expect(state().matches('idle')).toBe(true);

    send(HEAD_PRESS());
    send(MOVE(120, 100, 1, okAim()));
    expect(state().matches({ pressed: { drag: { active: 'aimed' } } })).toBe(true);
    send(MOVE(130, 100, 0, okAim()));
    expect(state().matches('settling')).toBe(true);
    expect(spies.drop).not.toHaveBeenCalled();
    expect(spies.allowSelection).toHaveBeenCalledTimes(2);

    vi.runAllTimers();
    send(HEAD_PRESS());
    send(MOVE(120, 100));
    send(ESCAPE);
    send(MOVE(125, 100, 0));
    expect(state().matches('settling')).toBe(true);
  });

  // The page losing the pointer is a CANCEL, never a RELEASE: a release over a valid place drops.
  it('a cancel while aimed settles without dropping', () => {
    const { send, state, spies } = start();
    send(HEAD_PRESS());
    send(MOVE(120, 100, 1, okAim()));
    send(CANCEL);
    expect(state().matches('settling')).toBe(true);
    expect(spies.drop).not.toHaveBeenCalled();
  });

  it('decides the drop by the aim at the release, when the release has one', () => {
    const { send, spies } = start();
    send(HEAD_PRESS());
    send(MOVE(120, 100, 1, okAim('b')));
    send({ type: 'RELEASE', aim: refusedAim('c') });
    expect(spies.drop).not.toHaveBeenCalled();

    vi.runAllTimers();
    send(HEAD_PRESS());
    send(MOVE(120, 100, 1, null));
    send({ type: 'RELEASE', aim: okAim('d', 'before') });
    expect(spies.drop).toHaveBeenCalledTimes(1);
    expect(spies.drop.mock.calls[0][0].context.aim).toEqual(okAim('d', 'before'));
  });

  it('a drag whose section has gone is never active', () => {
    const { actor, send, state } = (() => {
      const machine = canvasGestureMachine.provide({ guards: { sectionExists: () => false } });
      const actor = createActor(machine);
      actor.start();
      return { actor, send: (event: GestureEvent) => actor.send(event), state: () => actor.getSnapshot() };
    })();
    send(HEAD_PRESS('a'));
    send(MOVE(104, 100, 1, null));
    expect(state().matches('idle')).toBe(true);
    actor.stop();
  });
});

describe('the press and the window it lives in', () => {
  it('starts the window listeners on the press, carrying the pointer and the dragged ref', () => {
    const { send, windowListeners } = start();
    send(HEAD_PRESS('a', { pointerId: 7 }));
    expect(windowListeners).toHaveBeenLastCalledWith({ pointerId: 7, ref: 'a' });
    send(RELEASE);
    vi.runOnlyPendingTimers();
    send(PAN_PRESS({ pointerId: 3 }));
    expect(windowListeners).toHaveBeenLastCalledWith({ pointerId: 3, ref: null });
  });

  it('starts a new gesture from settling, and stops swallowing the click of the last one', () => {
    const { send, state, swallowed } = start();
    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(RELEASE);
    expect(state().matches('settling')).toBe(true);
    expect(swallowed).toEqual(['click']);

    send(PAN_PRESS({ x: 50 }));
    expect(state().matches({ pressed: { pan: 'pending' } })).toBe(true);
    vi.runOnlyPendingTimers();
    expect(state().matches({ pressed: { pan: 'pending' } })).toBe(true);
  });

  it('swallows auxclick, not click, after a middle-button pan', () => {
    const { send, swallowed } = start();
    send(PAN_PRESS({ button: 1 }));
    send(MOVE(140, 130));
    send(RELEASE);
    expect(swallowed).toEqual(['auxclick']);
  });

  it('a press while a gesture is held is ignored', () => {
    const { send, state } = start();
    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(HEAD_PRESS('a'));
    expect(state().matches({ pressed: { pan: 'active' } })).toBe(true);
    expect(state().context.ref).toBeNull();
  });
});

describe('losing the window', () => {
  // Found in review: a pan kept the page's selection blocked after the window lost focus.
  it('ends a pan, pending or active, and lets selection go', () => {
    const { send, state, spies } = start();
    send(PAN_PRESS());
    send(BLUR);
    expect(state().matches('idle')).toBe(true);
    expect(spies.allowSelection).toHaveBeenCalledTimes(1);

    send(PAN_PRESS());
    send(MOVE(120, 100));
    send(BLUR);
    expect(state().matches('settling')).toBe(true);
    expect(spies.allowSelection).toHaveBeenCalledTimes(2);
  });
});

describe('the settling click', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('is cleared by the zero-delay timer: the state ends and the swallowing actor stops', async () => {
    const { send, state } = start();
    send(PAN_PRESS());
    send(MOVE(140, 130));
    send(RELEASE);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state().matches('idle')).toBe(true);
  });
});
