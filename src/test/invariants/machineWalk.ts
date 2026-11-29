import { getInitialSnapshot, getMicrosteps, type AnyStateMachine } from 'xstate';

export interface WalkEvent {
  type: string;
  [key: string]: unknown;
}

export interface WalkReplies {
  done?: unknown[];
  error?: unknown[];
}

export interface WalkSnapshot {
  value: unknown;
  context: Record<string, unknown>;
  status?: string;
  [key: string]: unknown;
}

export interface WalkOptions {
  machine: AnyStateMachine;
  input?: unknown;
  events: WalkEvent[];
  replies?: Record<string, WalkReplies>;
  key?: (snapshot: WalkSnapshot) => string;
  recordActions?: boolean;
  maxStates?: number;
  rest?: (snapshot: WalkSnapshot) => boolean;
  skip?: (snapshot: WalkSnapshot, event: WalkEvent) => boolean;
}

export interface WalkEdge {
  from: string;
  to: string;
  fromSnapshot: WalkSnapshot;
  toSnapshot: WalkSnapshot;
  event: WalkEvent;
  label: string;
  actions: string[];
}

export interface MachineWalk {
  machine: AnyStateMachine;
  initialKey: string;
  snapshots: Map<string, WalkSnapshot>;
  edges: WalkEdge[];
  discoveredBy: Map<string, WalkEdge>;
  attempts: number;
  attemptsByEvent: Map<string, number>;
  nodeIds: string[];
  activeNodeIds: string[];
  deadNodeIds: string[];
  restKeys: string[];
  unreachableFromRest: string[];
}

interface InvokeLike {
  id: string;
  src: unknown;
  onDone?: unknown;
  onError?: unknown;
}

interface DelayLike {
  eventType: string;
}

interface StateNodeLike {
  id: string;
  states?: Record<string, StateNodeLike>;
  invoke: InvokeLike[];
  after: DelayLike[];
}

const FUNCTION_MARK = 'function';
const UNDEFINED_MARK = 'undefined';

export function serialize(value: unknown, seen: Set<object> = new Set()): string {
  if (value === undefined) return UNDEFINED_MARK;
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === FUNCTION_MARK) return 'fn';
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'number' || kind === 'boolean' || kind === 'bigint') return String(value);
  if (kind === 'symbol') return String(value);
  if (Array.isArray(value)) return `[${value.map((item) => serialize(item, seen)).join(',')}]`;
  if (kind !== 'object') return String(value);
  const object = value as object;
  if (seen.has(object)) return 'cycle';
  seen.add(object);
  const body = Object.keys(object)
    .sort()
    .map((name) => `${name}:${serialize((object as Record<string, unknown>)[name], seen)}`)
    .join(',');
  seen.delete(object);
  return `{${body}}`;
}

export function statePath(value: unknown): string {
  if (typeof value === 'string') return value;
  const parts: string[] = [];
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      parts.push(node);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const key of Object.keys(node)) {
      parts.push(key);
      visit((node as Record<string, unknown>)[key]);
    }
  };
  visit(value);
  return parts.join('.');
}

export function hasState(snapshot: WalkSnapshot, path: string): boolean {
  const current = statePath(snapshot.value).split('.');
  const wanted = path.split('.');
  for (let start = 0; start + wanted.length <= current.length; start += 1) {
    if (wanted.every((part, index) => current[start + index] === part)) return true;
  }
  return false;
}

export function pathIs(snapshot: WalkSnapshot, path: string): boolean {
  return statePath(snapshot.value) === path;
}

export function defaultKey(snapshot: WalkSnapshot): string {
  return serialize({ value: snapshot.value, context: snapshot.context });
}

export function describeSnapshot(snapshot: WalkSnapshot): string {
  return `${statePath(snapshot.value)} ${serialize(snapshot.context)}`;
}

export function breaches(walk: MachineWalk, rule: (snapshot: WalkSnapshot) => boolean): string[] {
  const found: string[] = [];
  for (const snapshot of walk.snapshots.values()) {
    if (!rule(snapshot)) found.push(describeSnapshot(snapshot));
  }
  return found;
}

export function edgeBreaches(
  walk: MachineWalk,
  rule: (edge: WalkEdge, from: WalkSnapshot, to: WalkSnapshot) => boolean
): string[] {
  const found: string[] = [];
  for (const edge of walk.edges) {
    if (!rule(edge, edge.fromSnapshot, edge.toSnapshot)) {
      found.push(`${edge.label}: ${describeSnapshot(edge.fromSnapshot)} -> ${describeSnapshot(edge.toSnapshot)}`);
    }
  }
  return found;
}

export function eventTypesWithoutEdges(walk: MachineWalk, types: readonly string[]): string[] {
  return types.filter((type) => !walk.edges.some((edge) => edge.event.type === type));
}

export function walkMachine(options: WalkOptions): MachineWalk {
  const machine = options.machine;
  const root = machine as unknown as StateNodeLike;
  const key = options.key ?? defaultKey;
  const maxStates = options.maxStates ?? 5000;
  const initial = getInitialSnapshot(machine, options.input as never) as unknown as WalkSnapshot;
  const initialKey = key(initial);
  const snapshots = new Map<string, WalkSnapshot>([[initialKey, initial]]);
  const edges: WalkEdge[] = [];
  const discoveredBy = new Map<string, WalkEdge>();
  const seenEdges = new Set<string>();
  const attemptsByEvent = new Map<string, number>();
  const queue: string[] = [initialKey];
  let attempts = 0;

  while (queue.length > 0) {
    const fromKey = queue.shift() as string;
    const snapshot = snapshots.get(fromKey) as WalkSnapshot;
    if (snapshot.status === 'done') continue;
    for (const event of candidates(root, snapshot, options)) {
      if (options.skip?.(snapshot, event)) continue;
      attempts += 1;
      attemptsByEvent.set(event.type, (attemptsByEvent.get(event.type) ?? 0) + 1);
      const steps = getMicrosteps(machine, snapshot as never, event as never) as unknown as Array<
        [WalkSnapshot, Array<{ type: string }>]
      >;
      if (steps.length === 0) continue;
      const final = steps[steps.length - 1];
      const next = final[0];
      const toKey = key(next);
      const selfLoop = toKey === fromKey;
      const label = `${event.type} ${serialize(event)}`;
      const edgeId = `${fromKey}|${label}|${toKey}`;
      if (!seenEdges.has(edgeId)) {
        seenEdges.add(edgeId);
        edges.push({
          from: fromKey,
          to: toKey,
          fromSnapshot: snapshot,
          toSnapshot: next,
          event,
          label,
          actions: options.recordActions ? final[1].map((action) => action.type) : [],
        });
      }
      if (selfLoop) continue;
      if (!snapshots.has(toKey)) {
        if (snapshots.size >= maxStates) {
          throw new Error(`The walk passed ${maxStates} states at ${statePath(next.value)}`);
        }
        snapshots.set(toKey, next);
        discoveredBy.set(toKey, {
          from: fromKey,
          to: toKey,
          fromSnapshot: snapshot,
          toSnapshot: next,
          event,
          label,
          actions: options.recordActions ? final[1].map((action) => action.type) : [],
        });
        queue.push(toKey);
      }
    }
  }

  const activeNodeIds: string[] = [];
  for (const snapshot of snapshots.values()) {
    for (const node of activeNodes(root, snapshot.value)) {
      if (!activeNodeIds.includes(node.id)) activeNodeIds.push(node.id);
    }
  }
  const nodeIds = allNodeIds(root);
  const deadNodeIds = nodeIds.filter((id) => !activeNodeIds.includes(id));

  const reachable = new Map<string, Set<string>>();
  for (const edge of edges) {
    const origins = reachable.get(edge.to) ?? new Set<string>();
    origins.add(edge.from);
    reachable.set(edge.to, origins);
  }
  const restKeys = [...snapshots.keys()].filter((id) => options.rest?.(snapshots.get(id) as WalkSnapshot) === true);
  const arriving = new Set<string>(restKeys);
  const pending = [...restKeys];
  while (pending.length > 0) {
    const id = pending.pop() as string;
    for (const origin of reachable.get(id) ?? []) {
      if (!arriving.has(origin)) {
        arriving.add(origin);
        pending.push(origin);
      }
    }
  }
  const unreachableFromRest = [...snapshots.keys()].filter((id) => !arriving.has(id));

  return {
    machine,
    initialKey,
    snapshots,
    edges,
    discoveredBy,
    attempts,
    attemptsByEvent,
    nodeIds,
    activeNodeIds,
    deadNodeIds,
    restKeys,
    unreachableFromRest,
  };
}

export function pathTo(walk: MachineWalk, target: string): WalkEvent[] {
  const path: WalkEvent[] = [];
  let current = target;
  while (current !== walk.initialKey) {
    const edge = walk.discoveredBy.get(current);
    if (!edge) break;
    path.unshift(edge.event);
    current = edge.from;
  }
  return path;
}

function candidates(root: StateNodeLike, snapshot: WalkSnapshot, options: WalkOptions): WalkEvent[] {
  const events: WalkEvent[] = [...options.events];
  for (const node of activeNodes(root, snapshot.value)) {
    for (const invoked of node.invoke ?? []) {
      const name = typeof invoked.src === 'string' ? invoked.src : '';
      const replies = options.replies?.[name] ?? {};
      if (invoked.onDone !== undefined) {
        for (const output of replies.done ?? [{}]) {
          events.push({ type: `xstate.done.actor.${invoked.id}`, output });
        }
      }
      if (invoked.onError !== undefined) {
        for (const error of replies.error ?? [new Error('The actor failed')]) {
          events.push({ type: `xstate.error.actor.${invoked.id}`, error });
        }
      }
    }
    for (const delay of node.after ?? []) {
      events.push({ type: delay.eventType });
    }
  }
  return events;
}

function activeNodes(root: StateNodeLike, value: unknown): StateNodeLike[] {
  const found: StateNodeLike[] = [root];
  const visit = (node: StateNodeLike, current: unknown): void => {
    if (typeof current === 'string') {
      const child = node.states?.[current];
      if (child) found.push(child);
      return;
    }
    if (!current || typeof current !== 'object') return;
    for (const name of Object.keys(current)) {
      const child = node.states?.[name];
      if (!child) continue;
      found.push(child);
      visit(child, (current as Record<string, unknown>)[name]);
    }
  };
  visit(root, value);
  return found;
}

function allNodeIds(root: StateNodeLike): string[] {
  const ids: string[] = [root.id];
  for (const child of Object.values(root.states ?? {})) {
    for (const id of allNodeIds(child)) ids.push(id);
  }
  return ids;
}
