// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyRules, hostOf } from '../../runs/places.ts';

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const POSIX: NodeJS.Platform[] = ['linux', 'darwin', 'freebsd', 'openbsd'];

const segment = fc.stringMatching(/^[A-Za-z0-9._-]{1,8}$/);
const pathTail = fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/'));

describe('read a one-letter host as a host off Windows (cd3a924)', () => {
  it('reads a drive-shaped scp URL as a host of that letter on every system but Windows', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...LETTERS),
        fc.constantFrom('/', '\\'),
        pathTail,
        fc.constantFrom(...POSIX),
        (letter, sep, tail, platform) => {
          const url = `${letter}:${sep}${tail}`;
          expect(hostOf(url, platform)).toBe(letter.toLowerCase());
          expect(denyRules(hostOf(url, platform)!)).toContain(letter.toLowerCase());
          expect(hostOf(url, 'win32')).toBeNull();
        }
      ),
      { numRuns: 40 }
    );
  });

  it('reads every scp host of any length as a host on POSIX, not only one of several letters', () => {
    const host = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}(?:\.[a-z][a-z]{0,5})?$/);
    fc.assert(
      fc.property(host, pathTail, fc.constantFrom(...POSIX), (name, tail, platform) => {
        expect(hostOf(`${name}:${tail}`, platform)).toBe(name);
        if (!name.includes('.')) expect(hostOf(`${name}:${tail}`, 'win32')).toBe(name);
      }),
      { numRuns: 40 }
    );
  });
});
