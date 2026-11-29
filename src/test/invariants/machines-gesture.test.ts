// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback } from 'xstate';
import { canvasGestureMachine, type Aim, type GestureEvent, type Press } from '../../features/columns/gestureMachine';
import {
  breaches,
  edgeBreaches,
  eventTypesWithoutEdges,
  hasState,
  serialize,
  walkMachine,
  type WalkEvent,
  type WalkSnapshot,
} from './machineWalk';

const press: Press = { pointerId: 1, button: 0, x: 100, y: 100, left: 0, top: 0, column: null };
const aim: Aim = {
  over: 'b',
  placement: 'after',
  preview: { ok: true, fromLevel: 2, level: 2, parentRef: 'p', text: 'After “b”' },
};
const refused: Aim = { over: 'c', placement: 'after', preview: { ok: false, text: 'Sections move within their own chapter.' } };

const events: WalkEvent[] = [
  { type: 'PAN_PRESS', press },
  { type: 'HEAD_PRESS', ref: 'a', press },
  { type: 'MOVE', x: 102, y: 100, buttons: 1, aim: null },
  { type: 'MOVE', x: 103, y: 100, buttons: 1, aim: null },
  { type: 'MOVE', x: 104, y: 100, buttons: 1, aim: null },
  { type: 'MOVE', x: 110, y: 100, buttons: 1, aim: null },
  { type: 'MOVE', x: 120, y: 130, buttons: 1, aim: null },
  { type: 'MOVE', x: 110, y: 100, buttons: 0, aim: null },
  { type: 'MOVE', x: 110, y: 100, buttons: 1, aim },
  { type: 'MOVE', x: 110, y: 100, buttons: 1, aim: refused },
  { type: 'RELEASE' },
  { type: 'RELEASE', aim },
  { type: 'RELEASE', aim: refused },
  { type: 'RELEASE', aim: null },
  { type: 'CANCEL' },
  { type: 'ESCAPE' },
  { type: 'BLUR' },
];

const effects = {
  blockSelection: () => {},
  allowSelection: () => {},
  clearSelection: () => {},
  capturePointer: () => {},
  markPanning: () => {},
  markDragging: () => {},
  unmark: () => {},
  panBy: () => {},
  moveGhost: () => {},
  drop: () => {},
};

const actors = {
  windowListeners: fromCallback<GestureEvent, { pointerId: number; ref: string | null }, GestureEvent>(() => {}),
  autoScroll: fromCallback<GestureEvent, { x: number; y: number; ref: string | null }, GestureEvent>(() => {}),
  clickSwallow: fromCallback<GestureEvent, { type: 'click' | 'auxclick' }>(() => {}),
};

const walk = walkMachine({
  machine: canvasGestureMachine.provide({ actions: effects, actors }),
  events,
  recordActions: true,
  rest: (snapshot) => hasState(snapshot, 'idle'),
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;
const inPan = (snapshot: WalkSnapshot) => hasState(snapshot, 'pressed.pan');
const inDrag = (snapshot: WalkSnapshot) => hasState(snapshot, 'pressed.drag');
const panActive = (snapshot: WalkSnapshot) => hasState(snapshot, 'pan.active');
const dragActive = (snapshot: WalkSnapshot) => hasState(snapshot, 'drag.active');
const travel = (event: WalkEvent, from: WalkSnapshot) => {
  const start = context(from).press as Press | null;
  if (event.type !== 'MOVE' || !start) return 0;
  return Math.hypot((event as Record<string, any>).x - start.x, (event as Record<string, any>).y - start.y);
};

describe('the gesture on the columns canvas', () => {
  it('reaches every phase of a press, a pan and a drag', () => {
    expect(walk.snapshots.size).toBe(55);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    const types = ['PAN_PRESS', 'HEAD_PRESS', 'MOVE', 'RELEASE', 'CANCEL', 'ESCAPE', 'BLUR'];
    expect(eventTypesWithoutEdges(walk, types)).toEqual([]);
    expect(eventTypesWithoutEdges(withoutSection, types)).toEqual([]);
  });

  it('a pan carries no card and a drag carries the one it moves', () => {
    expect(
      breaches(
        walk,
        (snapshot) =>
          (!inPan(snapshot) || context(snapshot).ref === null) &&
          (!inDrag(snapshot) || typeof context(snapshot).ref === 'string')
      )
    ).toEqual([]);
  });

  it('the press that began the gesture is the press every later phase reads', () => {
    expect(
      breaches(
        walk,
        (snapshot) =>
          !hasState(snapshot, 'pressed') && !hasState(snapshot, 'settling')
            ? true
            : serialize(context(snapshot).press) === serialize(press)
      )
    ).toEqual([]);
  });

  it('a new press starts with no held aim and only its own card', () => {
    const wrong = walk.edges.filter((edge) => edge.event.type === 'PAN_PRESS' || edge.event.type === 'HEAD_PRESS');
    expect(wrong.length).toBeGreaterThan(0);
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'PAN_PRESS' && edge.event.type !== 'HEAD_PRESS') return true;
        const carried = edge.event as Record<string, any>;
        if (!hasState(from, 'idle') && !hasState(from, 'settling')) return edge.from === edge.to;
        return (
          serialize(context(to).press) === serialize(carried.press) &&
          context(to).aim === null &&
          context(to).ref === (edge.event.type === 'HEAD_PRESS' ? carried.ref : null)
        );
      })
    ).toEqual([]);
  });

  it('the drag’s sub-state agrees with the verdict of the aim it holds', () => {
    expect(
      breaches(walk, (snapshot) => {
        if (hasState(snapshot, 'active.nowhere')) return context(snapshot).aim === null;
        if (hasState(snapshot, 'active.aimed')) return context(snapshot).aim?.preview.ok === true;
        if (hasState(snapshot, 'active.refused')) return context(snapshot).aim?.preview.ok === false;
        return true;
      })
    ).toEqual([]);
  });

  it('panning never writes the drag’s position', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          (!inPan(from) && !inPan(to)) || (context(from).x === context(to).x && context(from).y === context(to).y)
      )
    ).toEqual([]);
  });

  it('a move that stays in the drag’s active state records its position, and ending the drag keeps the last one', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        const moved = (edge.event as Record<string, any>).type === 'MOVE';
        if (dragActive(from) && dragActive(to) && moved) {
          return context(to).x === (edge.event as any).x && context(to).y === (edge.event as any).y;
        }
        if (dragActive(from) && !dragActive(to)) {
          return context(from).x === context(to).x && context(from).y === context(to).y;
        }
        if (!dragActive(from) && dragActive(to)) {
          return context(to).x === (edge.event as any).x && context(to).y === (edge.event as any).y;
        }
        return true;
      })
    ).toEqual([]);
  });

  it('drop runs exactly when a release carries an aim that allows it', () => {
    expect(
      edgeBreaches(walk, (edge, from) => {
        const carried = (edge.event as Record<string, any>).aim;
        const held = carried === undefined ? context(from).aim : carried;
        const expected = edge.event.type === 'RELEASE' && dragActive(from) && held !== null && held !== undefined && held.preview.ok === true;
        return edge.actions.includes('drop') === expected;
      })
    ).toEqual([]);
  });

  it('text selection is blocked for exactly the length of a press', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        const blocked = edge.actions.includes('blockSelection');
        const released = edge.actions.includes('allowSelection');
        return blocked === (!hasState(from, 'pressed') && hasState(to, 'pressed')) && released === (hasState(from, 'pressed') && !hasState(to, 'pressed'));
      })
    ).toEqual([]);
  });

  it('the page is marked panning or dragging exactly while that gesture is active', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        const markedPan = edge.actions.includes('markPanning') === (!panActive(from) && panActive(to));
        const markedDrag = edge.actions.includes('markDragging') === (!dragActive(from) && dragActive(to));
        const unmarked = edge.actions.includes('unmark') === ((panActive(from) && !panActive(to)) || (dragActive(from) && !dragActive(to)));
        return markedPan && markedDrag && unmarked;
      })
    ).toEqual([]);
  });

  it('ignores a second press during a gesture', () => {
    let ignored = 0;
    expect(
      edgeBreaches(walk, (edge, from) => {
        if (edge.event.type !== 'PAN_PRESS' && edge.event.type !== 'HEAD_PRESS') return true;
        if (!hasState(from, 'pressed')) return true;
        ignored += 1;
        return edge.from === edge.to;
      })
    ).toEqual([]);
    expect(ignored).toBeGreaterThan(0);
  });

  it('a pan starts after three pixels of travel and a drag after four', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (panActive(to) && !panActive(from)) return travel(edge.event, from) >= 3;
        if (dragActive(to) && !dragActive(from)) return travel(edge.event, from) >= 4;
        return true;
      })
    ).toEqual([]);
  });

  it('escape turns an active drag into a cancelled one, which only a release, a cancel or a blur leaves', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type === 'ESCAPE' && hasState(from, 'drag.active')) return hasState(to, 'cancelled');
        if (!hasState(from, 'cancelled')) return true;
        if (edge.from === edge.to && edge.actions.length === 0) return true;
        return hasState(to, 'settling');
      })
    ).toEqual([]);
    expect(
      breaches(
        walk,
        (snapshot) =>
          !hasState(snapshot, 'cancelled') || (inDrag(snapshot) && typeof context(snapshot).ref === 'string')
      )
    ).toEqual([]);
  });

  it('is idle again after every gesture', () => {
    expect(walk.unreachableFromRest).toEqual([]);
  });
});

describe('what a gesture leaves behind', () => {
  it('an idle canvas holds no press, card or aim from the gesture before', () => {
    expect(
      breaches(
        walk,
        (snapshot) =>
          !hasState(snapshot, 'idle') ||
          (context(snapshot).press === null && context(snapshot).ref === null && context(snapshot).aim === null)
      )
    ).toEqual([]);
  });
});
