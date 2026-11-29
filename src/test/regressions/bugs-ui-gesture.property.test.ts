import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, fromCallback } from 'xstate';
import type { Placement } from '../../core';
import { canvasGestureMachine, type Aim, type GestureEvent, type Press } from '../../features/columns/gestureMachine';

vi.setConfig({ testTimeout: 30_000 });

const press = (over: Partial<Press> = {}): Press => ({ pointerId: 1, button: 0, x: 100, y: 100, left: 300, top: 200, column: null, ...over });
const PAN_PRESS = (at: Partial<Press> = {}): GestureEvent => ({ type: 'PAN_PRESS', press: { ...press(), ...at } });
const HEAD_PRESS = (ref = 'a', at: Partial<Press> = {}): GestureEvent => ({ type: 'HEAD_PRESS', ref, press: { ...press(), ...at } });
const MOVE = (x: number, y: number, buttons = 1, aim: Aim | null = null): GestureEvent => ({ type: 'MOVE', x, y, buttons, aim });
const RELEASE = (aim?: Aim | null): GestureEvent => (aim === undefined ? { type: 'RELEASE' } : { type: 'RELEASE', aim });
const CANCEL: GestureEvent = { type: 'CANCEL' };
const ESCAPE: GestureEvent = { type: 'ESCAPE' };
const BLUR: GestureEvent = { type: 'BLUR' };

const okAim = (over: string, placement: Placement = 'after'): Aim => ({
  over,
  placement,
  preview: { ok: true, fromLevel: 1, level: 1, parentRef: null, text: `After ${over}` },
});
const refusedAim = (over: string = 'c'): Aim => ({ over, placement: 'after', preview: { ok: false, text: 'Sections move within their own chapter.' } });

const aimArb: fc.Arbitrary<Aim> = fc
  .tuple(fc.constantFrom('a', 'b', 'c', 'd'), fc.constantFrom<Placement>('before', 'after', 'child'), fc.boolean())
  .map(([over, placement, ok]) => (ok ? okAim(over, placement) : refusedAim(over)));
const pointArb = fc.record({ x: fc.integer({ min: 0, max: 260 }), y: fc.integer({ min: 0, max: 260 }) });
const aimedMoveArb = fc.record({ x: pointArb, y: pointArb, aim: aimArb }).map(({ x, y, aim }) => MOVE(x.x, x.y, 1, aim));

const eventArb: fc.Arbitrary<GestureEvent> = fc.oneof(
  fc
    .record({ ref: fc.constantFrom('a', 'b'), x: pointArb, y: pointArb })
    .map(({ ref, x, y }) => HEAD_PRESS(ref, { x: x.x, y: x.y })),
  fc.record({ x: pointArb, y: pointArb }).map(({ x, y }) => PAN_PRESS({ x: x.x, y: y.y })),
  aimedMoveArb,
  fc.record({ x: pointArb, y: pointArb }).map(({ x, y }) => MOVE(x.x, x.y, 0, null)),
  fc.oneof(fc.constant(RELEASE()), aimArb.map((aim) => RELEASE(aim))),
  fc.constant(CANCEL),
  fc.constant(ESCAPE),
  fc.constant(BLUR)
);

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
  const actor = createActor(
    canvasGestureMachine.provide({
      actions: spies,
      actors: {
        windowListeners: fromCallback(() => {}),
        autoScroll: fromCallback(() => {}),
        clickSwallow: fromCallback(({ input }) => {
          swallowed.push(input.type);
        }),
      },
    })
  );
  actor.start();
  return { actor, send: (event: GestureEvent) => actor.send(event), state: () => actor.getSnapshot(), spies, swallowed };
}

function balanced(spies: { blockSelection: ReturnType<typeof vi.fn>; allowSelection: ReturnType<typeof vi.fn> }): boolean {
  return spies.blockSelection.mock.calls.length === spies.allowSelection.mock.calls.length;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('drop where the pointer is let go, and end a pan when the window goes (1881a59)', () => {
  it('decides the drop by the aim at the release, whatever the last move aimed at', () => {
    fc.assert(
      fc.property(aimArb, aimArb, (last, atRelease) => {
        const { actor, send, spies } = start();
        send(HEAD_PRESS('a'));
        send(MOVE(120, 100, 1, last));
        send(RELEASE(atRelease));
        expect(spies.drop).toHaveBeenCalledTimes(atRelease.preview.ok ? 1 : 0);
        if (atRelease.preview.ok) expect(spies.drop.mock.calls[0][0].context.aim).toEqual(atRelease);
        actor.stop();
      }),
      { numRuns: 50 }
    );
  });

  it('decides the drop by the last aim when the release carries none', () => {
    fc.assert(
      fc.property(aimArb, (last) => {
        const { actor, send, spies } = start();
        send(HEAD_PRESS('a'));
        send(MOVE(120, 100, 1, last));
        send(RELEASE());
        expect(spies.drop).toHaveBeenCalledTimes(last.preview.ok ? 1 : 0);
        actor.stop();
      }),
      { numRuns: 30 }
    );
  });

  it('ends a pan, pending or moved, when the window loses focus', () => {
    fc.assert(
      fc.property(fc.array(pointArb, { minLength: 0, maxLength: 3 }), (points) => {
        const { actor, send, state, spies } = start();
        send(PAN_PRESS());
        for (const point of points) send(MOVE(point.x, point.y, 1));
        send(BLUR);
        expect(state().matches('pressed')).toBe(false);
        expect(balanced(spies)).toBe(true);
        actor.stop();
      }),
      { numRuns: 40 }
    );
  });

  it('always comes back to rest, with the page selectable again, after the window goes', () => {
    fc.assert(
      fc.property(fc.array(eventArb, { minLength: 0, maxLength: 6 }), (events) => {
        const { actor, send, state, spies } = start();
        for (const event of events) send(event);
        send(BLUR);
        vi.runAllTimers();
        expect(state().matches('idle')).toBe(true);
        expect(balanced(spies)).toBe(true);
        actor.stop();
      }),
      { numRuns: 40 }
    );
  });
});

describe('a drag released off the page, or that loses the pointer, drops nothing (9177e12)', () => {
  it('ends a drag in any of its states without a drop when a move arrives with no button held', () => {
    fc.assert(
      fc.property(fc.array(aimedMoveArb, { minLength: 0, maxLength: 3 }), fc.boolean(), aimArb, (moves, escaped, aim) => {
        const { actor, send, state, spies } = start();
        send(HEAD_PRESS('a'));
        for (const move of moves) send(move);
        if (escaped) send(ESCAPE);
        send(MOVE(200, 200, 0, aim));
        expect(state().matches('pressed')).toBe(false);
        expect(spies.drop).not.toHaveBeenCalled();
        expect(balanced(spies)).toBe(true);
        actor.stop();
      }),
      { numRuns: 50 }
    );
  });

  it('never drops after a cancel, whatever the release aims at', () => {
    fc.assert(
      fc.property(fc.array(aimedMoveArb, { minLength: 1, maxLength: 3 }), aimArb, (moves, aim) => {
        const { actor, send, spies } = start();
        send(HEAD_PRESS('a'));
        for (const move of moves) send(move);
        send(CANCEL);
        send(RELEASE(aim));
        expect(spies.drop).not.toHaveBeenCalled();
        actor.stop();
      }),
      { numRuns: 40 }
    );
  });
});

describe('a press released outside the canvas does not leave a pan armed (78dd325)', () => {
  it('a press that has not yet travelled stops at a move with no button held, and a later hover pans nothing', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ x: fc.integer({ min: 99, max: 101 }), y: fc.integer({ min: 99, max: 101 }) }), { minLength: 0, maxLength: 3 }), pointArb, (before, hover) => {
        const { actor, send, state, spies } = start();
        send(PAN_PRESS());
        for (const point of before) send(MOVE(point.x, point.y, 1));
        expect(spies.panBy).not.toHaveBeenCalled();
        send(MOVE(200, 200, 0, null));
        send(MOVE(hover.x, hover.y, 1, null));
        expect(state().matches('pressed')).toBe(false);
        expect(spies.panBy).not.toHaveBeenCalled();
        actor.stop();
      }),
      { numRuns: 40 }
    );
  });

  it.fails('a pan that has moved also stops at a move with no button held', () => {
    const { actor, send, state, spies } = start();
    send(PAN_PRESS());
    send(MOVE(110, 100, 1));
    send(MOVE(200, 200, 0, null));
    expect(spies.panBy).toHaveBeenCalledTimes(1);
    expect(state().matches('pressed')).toBe(false);
    actor.stop();
  });
});

describe('three findings from review of dragging, undo and panning (1a214ec)', () => {
  it('swallows the click the pan button itself fires, and only in the turn of its release', () => {
    fc.assert(
      fc.property(fc.constantFrom(0, 1), pointArb, (button, travel) => {
        const { actor, send, state, swallowed } = start();
        send(PAN_PRESS({ button }));
        send(MOVE(100 + Math.max(travel.x, 10), 100 + Math.max(travel.y, 10), 1));
        send(RELEASE());
        expect(swallowed).toEqual([button === 1 ? 'auxclick' : 'click']);
        expect(state().matches('settling')).toBe(true);
        vi.runAllTimers();
        expect(state().matches('idle')).toBe(true);
        actor.stop();
      }),
      { numRuns: 20 }
    );
  });
});

describe('no column scrolls sideways, and the desk pans with the mouse (9a46bce)', () => {
  it('makes a press a pan exactly from three pixels of travel, and not before', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 0, max: 200 }), (x, y) => {
        const { actor, send, state, spies } = start();
        send(PAN_PRESS());
        send(MOVE(x, y, 1));
        const travelled = Math.hypot(x - 100, y - 100) >= 3;
        expect(spies.panBy).toHaveBeenCalledTimes(travelled ? 1 : 0);
        expect(state().matches({ pressed: { pan: travelled ? 'active' : 'pending' } })).toBe(true);
        actor.stop();
      }),
      { numRuns: 40 }
    );
  });
});
