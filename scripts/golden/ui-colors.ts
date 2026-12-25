import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCENT_IDS, LOOKS, colourOf, type Look } from '../../src/test/styles/looks';

const OUT = join(import.meta.dir, '../../crates/sakuban-ui/tests/kit/colors.json');
const v = (name: string) => `var(--${name})`;

const PAGE: Record<string, string> = {
  desk: v('surface-desk'),
  desk_ink: v('desk-ink'),
  page: v('surface-page'),
  panel: v('surface-panel'),
  raised: v('raised'),
  ink: v('ink'),
  ink_2: v('ink-2'),
  ink_3: v('ink-3'),
  rule: v('rule'),
  rule_strong: v('rule-strong'),
  chrome: v('surface-chrome'),
  code_bg: v('code-bg'),
  ok: v('ok'),
  warn: v('warn'),
  bad: v('bad'),
  info: v('info'),
  viz: v('viz'),
  on_accent: v('on-accent'),
  accent: v('accent'),
  accent_ink: v('accent-ink'),
  accent_wash: 'color-mix(in oklab, var(--accent) 11%, var(--page))',
  focus: v('focus'),
  card: v('surface-card'),
  card_near: v('surface-card-near'),
  card_far: v('surface-card-far'),
  card_ink_far: v('card-ink-far'),
  card_border: v('card-border'),
  pop: v('surface-pop'),
  pop_border: v('pop-border'),
  well: v('surface-well'),
  well_border: v('well-border'),
  track: v('surface-track'),
  control: v('control-bg'),
  control_hover: v('control-bg-hover'),
  control_active: v('control-bg-active'),
  control_ink: v('control-ink'),
  control_border: v('control-border'),
  primary: v('primary-bg'),
  primary_hover: v('primary-bg-hover'),
  danger: v('bad'),
  danger_hover: 'color-mix(in oklab, var(--bad) 88%, var(--ink))',
  quiet_hover: v('quiet-hover'),
  quiet_active: v('quiet-active'),
  thumb: v('thumb-bg'),
  scrim: v('scrim'),
};

const CHROME: Record<string, string> = {
  ink: v('chrome-ink'),
  ink_2: v('chrome-ink-2'),
  ink_3: v('chrome-ink-3'),
  rule: v('chrome-rule'),
  quiet_hover: v('chrome-hover'),
  quiet_active: v('chrome-active'),
};

const hex = (value: number) =>
  Math.round(value * 255)
    .toString(16)
    .padStart(2, '0');

function resolved(roles: Record<string, string>, look: Look): Record<string, string> {
  return Object.fromEntries(
    Object.entries(roles).map(([role, expression]) => {
      const colour = colourOf(expression, look);
      if (!colour) throw new Error(`${look.look}: ${role} is not a plain colour`);
      return [role, `#${colour.map(hex).join('')}`];
    })
  );
}

const golden = LOOKS.flatMap(({ look, value }) =>
  ACCENT_IDS.map((accent) => {
    const [palette, light] = look.split(' ');
    const dressed: Look = {
      look: `${look} ${accent}`,
      value: (name) => (name === '--accent' ? v(`accent-${accent}`) : name === '--accent-ink' ? v(`accent-${accent}-ink`) : value(name)),
    };
    return { palette, dark: light === 'dark', accent, page: resolved(PAGE, dressed), chrome: resolved(CHROME, dressed) };
  })
);

writeFileSync(OUT, `[\n${golden.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`);
