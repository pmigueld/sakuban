// @vitest-environment node
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { denyRules, hostOf, remoteHosts } from '../../runs/places.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function setup(): TestWorkspace {
  const ws = makeWorkspace();
  cleanups.push(ws.cleanup);
  return ws;
}

const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/).map((value) => value.replace(/-+$/, '') || 'a');
const dnsName = fc
  .array(label, { minLength: 2, maxLength: 3 })
  .map((labels) => labels.join('.'));
const ipv4 = fc.tuple(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 254 })).map((parts) => parts.join('.'));
const ipv6 = fc.constantFrom('::1', '2001:db8::1', 'fe80::2', '2001:0db8:85a3::8a2e:370:7334');

interface Host {
  text: string;
  deny: string[];
}

const host = fc.oneof(
  dnsName.map((text): Host => ({ text, deny: [text, `**.${text}`] })),
  dnsName.map((text): Host => ({ text: `${text}.`, deny: [`${text}.`, `**.${text}.`, text, `**.${text}`] })),
  label.map((text): Host => ({ text, deny: [text] })),
  ipv4.map((text): Host => ({ text, deny: [`${text}/32`] })),
  ipv6.map((text): Host => ({ text, deny: [`${text}/128`] }))
);

function urlOf(h: Host, form: 'https' | 'scp'): string {
  const bracketed = h.text.includes(':');
  if (form === 'scp') return `git@${bracketed ? `[${h.text}]` : h.text}:me/repo.git`;
  return bracketed ? `https://[${h.text}]:8443/me/repo.git` : `https://${h.text}/me/repo.git`;
}

describe('a commit from a sandbox cannot run the author’s filters, and every remote’s host is blocked (66f85cd)', () => {
  it('reads the host from any form of remote URL and makes a deny rule for it', () => {
    fc.assert(
      fc.property(host, fc.boolean(), (h, scp) => {
        expect(hostOf(urlOf(h, scp ? 'scp' : 'https'))).toBe(h.text);
        expect(denyRules(h.text)).toEqual(h.deny);
      }),
      { numRuns: 30 }
    );
  });

  it('blocks every remote’s fetch and push host, whatever forms their URLs take', async () => {
    await fc.assert(
      fc.asyncProperty(host, host, async (overHttps, overScp) => {
        const ws = setup();
        const expected = new Set(['github.com']);
        ws.git('remote', 'add', 'over-https', urlOf(overHttps, 'https'));
        expected.add(overHttps.text);
        ws.git('remote', 'add', 'over-scp', urlOf(overScp, 'scp'));
        expected.add(overScp.text);
        ws.git('remote', 'add', 'local', '/srv/repos/me.git');
        ws.git('config', 'url.git@pushed.example.org:.pushInsteadOf', 'https://fetch.example.com/');
        ws.git('remote', 'add', 'rewritten', 'https://fetch.example.com/me/repo.git');
        expected.add('fetch.example.com');
        expected.add('pushed.example.org');
        expect(await remoteHosts(ws.root)).toEqual([...expected].sort());
      }),
      { numRuns: 4 }
    );
  });

  it('refuses the sandbox when a URL’s host cannot be named exactly, naming the remote but not the URL', async () => {
    const secrets = fc.stringMatching(/^[a-z0-9]{6,12}$/);
    const forms = ['ext::sh -c "echo SECRET"', 'https://2130706433/SECRET', 'https://user:SECRET@ex%61mple.com/me/repo.git'];
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{3,6}$/), secrets, async (name, secret) => {
        for (const form of forms) {
          const ws = setup();
          const url = form.replace('SECRET', secret);
          ws.git('remote', 'add', name, url);
          let message = '';
          try {
            await remoteHosts(ws.root);
          } catch (error) {
            message = (error as Error).message;
          }
          expect(message).toContain(`remote "${name}"`);
          expect(message).not.toContain(secret);
        }
      }),
      { numRuns: 1 }
    );
  });
});
