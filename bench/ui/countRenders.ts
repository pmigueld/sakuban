interface Fiber {
  tag: number;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
  type: unknown;
}

interface DevToolsHook {
  supportsFiber: boolean;
  isDisabled: boolean;
  inject: (internals: unknown) => number;
  onCommitFiberRoot: (rendererId: number, root: { current: Fiber }) => void;
  onCommitFiberUnmount: () => void;
}

const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15, 16]);

export const renderTally = {
  components: 0,
  commits: 0,
  byName: new Map<string, number>(),
  on: false,
};

export function resetRenderTally(): void {
  renderTally.components = 0;
  renderTally.commits = 0;
  renderTally.byName.clear();
}

export function topRendered(limit = 6): string {
  return [...renderTally.byName.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => `${name}:${count}`)
    .join(' ');
}

function nameOf(fiber: Fiber): string {
  const type = fiber.type;
  if (typeof type === 'function') {
    const named = type as { displayName?: string; name?: string };
    return named.displayName ?? named.name ?? 'Anonymous';
  }
  if (type && typeof type === 'object') {
    const wrapper = type as { render?: { displayName?: string; name?: string }; type?: { displayName?: string; name?: string } };
    const inner = wrapper.render ?? wrapper.type;
    return inner?.displayName ?? inner?.name ?? 'Wrapped';
  }
  return 'Unknown';
}

function tally(root: Fiber): void {
  let counted = 0;
  const stack: Fiber[] = [root];
  const names = renderTally.byName;
  while (stack.length > 0) {
    const fiber = stack.pop() as Fiber;
    const performed = (fiber.flags & 1) !== 0;
    if (performed) fiber.flags &= ~1;
    if (performed && COMPONENT_TAGS.has(fiber.tag)) {
      counted++;
      const name = nameOf(fiber);
      names.set(name, (names.get(name) ?? 0) + 1);
    }
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  if (counted > 0 && renderTally.on) {
    renderTally.commits++;
    renderTally.components += counted;
  }
}

const installed = Symbol.for('sakuban.bench.devtoolsHook');

export function installRenderTally(): void {
  const holder = globalThis as unknown as Record<symbol, DevToolsHook | undefined> & { __REACT_DEVTOOLS_GLOBAL_HOOK__?: DevToolsHook };
  if (holder[installed]) {
    holder.__REACT_DEVTOOLS_GLOBAL_HOOK__ = holder[installed];
    return;
  }
  const hook: DevToolsHook = {
    supportsFiber: true,
    isDisabled: false,
    inject: () => 1,
    onCommitFiberRoot: (_rendererId, root) => {
      tally(root.current);
    },
    onCommitFiberUnmount: () => {},
  };
  holder[installed] = hook;
  holder.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
}

installRenderTally();
