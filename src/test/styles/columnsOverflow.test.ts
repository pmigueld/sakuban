import { describe, expect, test } from 'bun:test';
import { read, withoutComments } from './looks';

const columns = withoutComments(read('features/columns.css'));

function ruleFor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = columns.match(new RegExp(`(?:^|[\\s},])${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? '';
}

describe('columns do not scroll sideways', () => {
  test('a column hides what overflows it sideways', () => {
    expect(ruleFor('.gcol')).toMatch(/overflow-x:\s*hidden/);
  });

  test('a wide table in a card scrolls inside its own box', () => {
    expect(ruleFor('.gcard .prose table')).toMatch(/overflow-x:\s*auto/);
  });
});
