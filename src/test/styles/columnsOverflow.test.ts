import { describe, expect, test } from 'vitest';
import { read, withoutComments } from './looks';

const columns = withoutComments(read('features/columns.css'));

/** The rule for `selector` in the stylesheet, as the declarations between its braces. */
function ruleFor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = columns.match(new RegExp(`(?:^|[\\s},])${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? '';
}

// The lead found a second column 155px wider than itself: a Markdown table in a card widened the
// card, and the column scrolled sideways to show it. Each rule below keeps that from coming back.
describe('columns do not scroll sideways', () => {
  test('a column hides what overflows it sideways', () => {
    expect(ruleFor('.gcol')).toMatch(/overflow-x:\s*hidden/);
  });

  test('a wide table in a card scrolls inside its own box', () => {
    expect(ruleFor('.gcard .prose table')).toMatch(/overflow-x:\s*auto/);
  });
});
