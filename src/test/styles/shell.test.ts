import { describe, expect, it } from 'bun:test';
import { read, withoutComments } from './looks';

const shell = withoutComments(read('features/shell.css'));

describe('the shell', () => {
  it('clips what overflows it, so the window can never be scrolled under its header', () => {
    const rule = shell.split('.app {')[1].split('}')[0];
    expect(rule).toContain('overflow: clip;');
    expect(rule).toContain('height: 100dvh;');
  });
});
