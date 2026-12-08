import { beforeEach, expect, it } from 'bun:test';
import { hashText } from '../../core';
import { searchSpec } from '../../features/shell/QuickSwitcher';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string) => ({ path, content, hash: hashText(content), mtimeMs: 0 });

beforeEach(() => resetState({ phase: 'ready' }));

it('the switcher finds a title section by its explicit id', () => {
  setFiles([file('01-rules.md', '# Rules <!-- section:id="contract-v1" -->')]);
  expect(searchSpec(getState().spec, 'contract-v1').map((hit) => hit.ref)).toContain('01-rules#contract-v1');
});

it('an exact section title remains reachable among twelve matching chapter prefixes', () => {
  const manuals = Array.from({ length: 12 }, (_, i) => file('manual-' + i + '.md', '# Payment manual ' + i));
  setFiles([...manuals, file('terms.md', '# Terms\n## Payment')]);
  expect(searchSpec(getState().spec, 'Payment').map((hit) => hit.ref)).toContain('terms#payment');
});
