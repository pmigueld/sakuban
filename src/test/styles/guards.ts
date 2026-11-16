/**
 * What the stylesheets and the components must not do, because no measurement of colours could
 * see it: weaken text with opacity, or leave a filled button to take another button's face while
 * it is pressed. themes.test.ts runs these over the real files.
 */

/** Splits at the commas that are not inside brackets. */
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

/** A selector with every `:not(…)` taken out: what is left is what it requires, not what it rules out. */
export function affirmative(selector: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    if (depth === 0 && selector.startsWith(':not(', i)) {
      depth = 1;
      i += 4;
    } else if (depth > 0) {
      if (selector[i] === '(') depth += 1;
      else if (selector[i] === ')') depth -= 1;
    } else {
      out += selector[i];
    }
  }
  return out;
}

interface Rule {
  selector: string;
  body: string;
}

/** Every rule of a stylesheet, one entry for each selector of a list. Comments must be gone already. */
export function rulesOf(css: string): Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => parts(selectors).map((selector) => ({ selector, body })));
}

const cannotBeUsed = (selector: string) => /:disabled|\[data-disabled\]|\[aria-disabled='true'\]|\[data-pending\]/.test(affirmative(selector));
const isAnimationStep = (selector: string) => /^(from|to|[\d.]+%)$/.test(selector);

/**
 * The selectors a stylesheet fades: an opacity strictly between none and full, on anything but a
 * control that cannot be used. A step of an animation is not a resting state and does not count.
 */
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

/**
 * The classes in a component's source that weaken text: an opacity other than none or full, or a
 * colour with an alpha after a slash. `text-sm/6` is a size with a line height, not a colour.
 */
export function fadedClasses(source: string): string[] {
  const value = String.raw`(?:\[[^\]]+\]|\([^)]+\)|[\w.-]+)`;
  const found = source.match(new RegExp(String.raw`\bopacity-${value}|\btext-${value}\/${value}`, 'g')) ?? [];
  const isSize = (name: string) => /^text-(?:xs|sm|base|lg|[2-9]?xl|\[[\d.]+(?:px|rem|em|%)?\])\//.test(name);
  return found.filter((name) => !/^opacity-(?:0|100)$/.test(name) && !isSize(name));
}

/**
 * A slot whose plain form has a pressed face (`[data-slot='x']:active` with a background) hands
 * that face to every variant that does not say otherwise, and it wins over the variant's own
 * resting face. A variant with a face of its own must therefore say what it is when pressed:
 * otherwise, pressed from the keyboard with no pointer over it, its label sits on the plain face.
 * Returns the `slot variant` pairs that do not.
 */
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
      const says = rules.some(({ selector, body }) => selector.startsWith(prefix) && affirmative(selector).includes(':active') && setsFace(body));
      if (!says) missing.push(`${slot} ${variant}`);
    }
  }
  return missing;
}
