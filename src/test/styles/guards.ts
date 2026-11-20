function parts(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(' || text[i] === '[') depth += 1;
    else if (text[i] === ')' || text[i] === ']') depth -= 1;
    else if (text[i] === ',' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((part) => part.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

interface Taken {
  rest: string;
  groups: Array<{ kind: 'is' | 'where' | 'has' | 'not'; alternatives: string[] }>;
}

function takeApart(selector: string): Taken {
  const groups: Taken['groups'] = [];
  let rest = '';
  for (let i = 0; i < selector.length; i += 1) {
    const opened = /^:(is|where|has|not)\(/.exec(selector.slice(i));
    if (!opened) {
      rest += selector[i];
      continue;
    }
    let depth = 1;
    let end = i + opened[0].length;
    while (end < selector.length && depth > 0) {
      if (selector[end] === '(') depth += 1;
      else if (selector[end] === ')') depth -= 1;
      end += 1;
    }
    groups.push({ kind: opened[1] as Taken['groups'][number]['kind'], alternatives: parts(selector.slice(i + opened[0].length, end - 1)) });
    i = end - 1;
  }
  return { rest, groups };
}

interface Rule {
  selector: string;
  body: string;
}

export function rulesOf(css: string): Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => parts(selectors).map((selector) => ({ selector, body })));
}

function cannotBeUsed(selector: string): boolean {
  const { rest, groups } = takeApart(selector);
  if (/:disabled|\[data-disabled\]|\[aria-disabled='true'\]|\[data-pending\]/.test(rest)) return true;
  return groups.some(({ kind, alternatives }) => kind !== 'not' && alternatives.length > 0 && alternatives.every(cannotBeUsed));
}

const STATE = /:hover|:active/;

function matchesIn(selector: string, state: { hover: boolean; active: boolean }, inGroup = false): boolean {
  if (inGroup && !STATE.test(selector)) return false;
  const { rest, groups } = takeApart(selector);
  if (rest.includes(':hover') && !state.hover) return false;
  if (rest.includes(':active') && !state.active) return false;
  return groups.every(({ kind, alternatives }) => {
    if (kind === 'has') return true;
    const any = alternatives.some((alternative) => matchesIn(alternative, state, true));
    return kind === 'not' ? !any : !alternatives.some((alternative) => STATE.test(alternative)) || any;
  });
}
const isAnimationStep = (selector: string) => /^(from|to|[\d.]+%)$/.test(selector);

export function fadedSelectors(css: string): string[] {
  return rulesOf(css)
    .filter(({ body }) => {
      const found = /(?:^|;)\s*opacity\s*:\s*([\d.]+)(%?)/.exec(body);
      if (!found) return false;
      const value = Number(found[1]) / (found[2] ? 100 : 1);
      return value > 0 && value < 1;
    })
    .map(({ selector }) => selector)
    .filter((selector) => !cannotBeUsed(selector) && !isAnimationStep(selector));
}

export function fadedClasses(source: string): string[] {
  const value = String.raw`(?:\[[^\]]+\]|\([^)]+\)|[\w.-]+)`;
  const found = source.match(new RegExp(String.raw`\bopacity-${value}|\btext-${value}\/${value}`, 'g')) ?? [];
  const isSize = (name: string) => /^text-(?:xs|sm|base|lg|[2-9]?xl|\[[\d.]+(?:px|rem|em|%)?\])\//.test(name);
  return found.filter((name) => !/^opacity-(?:0|100)$/.test(name) && !isSize(name));
}

export function variantsWithoutPressedFace(css: string): string[] {
  const rules = rulesOf(css);
  const setsFace = (body: string) => /(?:^|;)\s*background(?:-color)?\s*:/.test(body);
  const slots = new Set(
    rules
      .filter(({ selector, body }) => /^\[data-slot='[\w-]+'\]:active/.test(selector) && setsFace(body))
      .map(({ selector }) => /^\[data-slot='([\w-]+)'\]/.exec(selector)![1])
  );
  const missing: string[] = [];
  for (const slot of slots) {
    const resting = new RegExp(String.raw`^\[data-slot='${slot}'\]\[data-variant='([\w-]+)'\]$`);
    const variants = new Set(rules.filter(({ selector, body }) => resting.test(selector) && setsFace(body)).map(({ selector }) => resting.exec(selector)![1]));
    for (const variant of variants) {
      const prefix = `[data-slot='${slot}'][data-variant='${variant}']`;
      const says = rules.some(
        ({ selector, body }) =>
          selector.startsWith(prefix) &&
          setsFace(body) &&
          matchesIn(selector, { hover: false, active: true }) &&
          !matchesIn(selector, { hover: false, active: false })
      );
      if (!says) missing.push(`${slot} ${variant}`);
    }
  }
  return missing;
}
