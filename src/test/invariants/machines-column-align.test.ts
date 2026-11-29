// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback } from 'xstate';
import { ALIGN_PASS_LIMIT, columnAlignMachine, type AlignRequest } from '../../features/columns/alignMachine';
import {
  edgeBreaches,
  eventTypesWithoutEdges,
  hasState,
  pathIs,
  serialize,
  walkMachine,
  type WalkEvent,
  type WalkSnapshot,
} from './machineWalk';

const CLAMPED = 'clamped';

const request = (refs: string[] | null, resting: boolean, behavior: ScrollBehavior): AlignRequest => ({ refs, resting, behavior });
const older = request(['alpha'], false, 'auto');
const newer = request(['beta'], false, 'smooth');
const standing = request(null, true, 'auto');
const atEnd = request([CLAMPED], false, 'auto');

const events: WalkEvent[] = [
  { type: 'ALIGN', ...older, mounted: true },
  { type: 'ALIGN', ...older, mounted: false },
  { type: 'ALIGN', ...newer, mounted: false },
  { type: 'ALIGN', ...atEnd, mounted: false },
  { type: 'ALIGN', ...standing, mounted: false },
  { type: 'TICK' },
  { type: 'INTERRUPT' },
];

const walk = walkMachine({
  machine: columnAlignMachine.provide({
    actors: { frames: fromCallback<{ type: 'TICK' }>(() => {}) },
    actions: { scroll: () => {} },
    guards: {
      mounted: ({ event }) => event.type === 'ALIGN' && (event as unknown as { mounted?: boolean }).mounted === true,
      finished: ({ context }) => context.passes >= ALIGN_PASS_LIMIT || (context.refs ?? []).includes(CLAMPED),
    },
  }),
  events,
  recordActions: true,
  rest: (snapshot) => pathIs(snapshot, 'idle'),
});

const context = (snapshot: WalkSnapshot) =>
  snapshot.context as { refs: string[] | null; resting: boolean; behavior: string; passes: number };
const clamped = (snapshot: WalkSnapshot) => (context(snapshot).refs ?? []).includes(CLAMPED);
const finished = (snapshot: WalkSnapshot) => context(snapshot).passes >= ALIGN_PASS_LIMIT || clamped(snapshot);
const settlingKeys = (): string[] => [...walk.snapshots.entries()].filter(([, snapshot]) => pathIs(snapshot, 'settling')).map(([key]) => key);
const edgesFrom = (key: string, type: string) => walk.edges.filter((edge) => edge.from === key && edge.event.type === type);

describe('aligning a column on its selection', () => {
  it('reaches both phases an alignment can be in', () => {
    expect(pathIs(walk.snapshots.get(walk.initialKey) as WalkSnapshot, 'idle')).toBe(true);
    expect(walk.deadNodeIds).toEqual([]);
    expect(settlingKeys().length).toBeGreaterThan(0);
    expect([...walk.snapshots.values()].some((snapshot) => pathIs(snapshot, 'idle'))).toBe(true);
  });

  it('every event these checks name was seen moving the machine or acting on it', () => {
    expect(eventTypesWithoutEdges(walk, ['ALIGN', 'TICK', 'INTERRUPT'])).toEqual([]);
    const named = ['ALIGN', 'TICK', 'INTERRUPT'];
    const onlyIgnored = named.filter(
      (type) => !walk.edges.some((edge) => edge.event.type === type && (edge.from !== edge.to || edge.actions.length > 0))
    );
    expect(onlyIgnored).toEqual([]);
  });

  it('comes back to rest from every phase it can reach', () => {
    expect(walk.restKeys.length).toBeGreaterThan(0);
    expect(walk.unreachableFromRest).toEqual([]);
  });

  it('a newer request replaces the fields the older one held and starts the passes again', () => {
    expect(
      edgeBreaches(walk, (edge, _from, to) => {
        if (edge.event.type !== 'ALIGN') return true;
        const asked = edge.event as unknown as AlignRequest;
        const held = context(to);
        return serialize(held.refs) === serialize(asked.refs) && held.resting === asked.resting && held.behavior === asked.behavior && held.passes === 0;
      })
    ).toEqual([]);
  });

  it('interrupt always reaches idle, and changes nothing on the way', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'INTERRUPT') return true;
        return pathIs(to, 'idle') && serialize(context(to)) === serialize(context(from));
      })
    ).toEqual([]);
    const stuckStates = settlingKeys().filter((key) => edgesFrom(key, 'INTERRUPT').length === 0);
    expect(stuckStates).toEqual([]);
  });

  it('settling stops after the pass limit or when the column is clamped, and only then', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'TICK' || !hasState(from, 'settling')) return true;
        if (pathIs(to, 'idle')) return finished(from);
        return !finished(from) && pathIs(to, 'settling') && context(to).passes === context(from).passes + 1;
      })
    ).toEqual([]);
    expect(settlingKeys().some((key) => context(walk.snapshots.get(key) as WalkSnapshot).passes === ALIGN_PASS_LIMIT)).toBe(true);
    const atLimit = settlingKeys().filter((key) => context(walk.snapshots.get(key) as WalkSnapshot).passes >= ALIGN_PASS_LIMIT);
    expect(atLimit.length).toBeGreaterThan(0);
    expect(atLimit.every((key) => edgesFrom(key, 'TICK').some((edge) => pathIs(edge.toSnapshot, 'idle')))).toBe(true);
    const clampedStates = settlingKeys().filter((key) => clamped(walk.snapshots.get(key) as WalkSnapshot));
    expect(clampedStates.length).toBeGreaterThan(0);
    expect(clampedStates.every((key) => edgesFrom(key, 'TICK').some((edge) => pathIs(edge.toSnapshot, 'idle')))).toBe(true);
  });

  it('scrolls when a request begins or is replaced and while a settle moves, never after idle', () => {
    expect(
      edgeBreaches(walk, (edge, _from, to) => {
        if (edge.event.type === 'ALIGN') return edge.actions.includes('scroll');
        if (edge.event.type === 'TICK') return pathIs(to, 'settling') === edge.actions.includes('scroll');
        return !edge.actions.includes('scroll');
      })
    ).toEqual([]);
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!pathIs(from, 'idle') || edge.event.type === 'ALIGN') return true;
        return !edge.actions.includes('scroll') && pathIs(to, 'idle');
      })
    ).toEqual([]);
  });
});
