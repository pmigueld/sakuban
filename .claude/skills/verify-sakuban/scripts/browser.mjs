#!/usr/bin/env node
/**
 * Drive the verification run's headless Chrome, one action per call. The page stays open between calls.
 *
 *   VERIFY_RUN=<id> node browser.mjs <command> [options]
 *
 *   open [path]                              go to the instance URL plus path (default /). Only the hash
 *                                            changing does not reload the page: follow with `reload`
 *   reload                                   reload the page, as the author pressing Cmd+R
 *   click  (--role R --name N | --text T | --css S) [--dbl] [--nth i]
 *   fill   --role R --name N --value V        replace a field's text (or --css S)
 *   type   --value V                          type into whatever has focus
 *   press  --key K                            e.g. Enter, Escape, Meta+k, Meta+Enter, ArrowDown
 *   wait   (--text T | --role R --name N | --css S) [--gone] [--timeout ms]
 *   snapshot [--out file] [--css S]           ARIA snapshot of the page (or of S), printed and saved
 *   screenshot --out file                     PNG of the viewport
 *   text  [--css S]                           visible text of S (default body)
 *   url                                       the page's current address
 *
 * Names match exactly unless --loose is given. Relative --out paths land in the run's evidence folder.
 */
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { chromium } from 'playwright-core';

const base = (process.env.SAKUBAN_VERIFY_DIR ?? join(process.env.TMPDIR ?? '/tmp', 'sakuban-verify')).replace(/\/$/, '');
const run = process.env.VERIFY_RUN;
if (!run) fail('Set VERIFY_RUN to the id up.sh printed');
const state = Object.fromEntries(
  readFileSync(join(base, 'runs', run, 'state.env'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
);

const [command, ...rest] = process.argv.slice(2);
const opts = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) {
    const key = rest[i].slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) opts[key] = true;
    else opts[key] = rest[++i];
  } else positional.push(rest[i]);
}
const timeout = Number(opts.timeout ?? 5000);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function out(file) {
  const path = isAbsolute(file) ? file : join(state.EVIDENCE, file);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

function target(page) {
  let loc;
  if (opts.role) loc = page.getByRole(opts.role, opts.name ? { name: opts.name, exact: !opts.loose } : {});
  else if (opts.text) loc = page.getByText(opts.text, { exact: !opts.loose });
  else if (opts.css) loc = page.locator(opts.css);
  else fail('Name a target: --role R --name N, --text T or --css S');
  return opts.nth !== undefined ? loc.nth(Number(opts.nth)) : loc;
}

const browser = await chromium.connectOverCDP(state.CDP);
try {
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = context.pages().find((p) => p.url().startsWith(state.URL)) ?? context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(timeout);

  switch (command) {
    case 'open':
      await page.goto(state.URL + (positional[0] ?? '/'), { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => {});
      console.log(page.url());
      break;
    case 'reload':
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => {});
      console.log(page.url());
      break;
    case 'click': {
      const loc = target(page);
      if (opts.dbl) await loc.dblclick();
      else await loc.click();
      console.log('clicked');
      break;
    }
    case 'fill':
      await target(page).fill(String(opts.value ?? ''));
      console.log('filled');
      break;
    case 'type':
      await page.keyboard.type(String(opts.value ?? ''));
      console.log('typed');
      break;
    case 'press':
      await page.keyboard.press(String(opts.key));
      console.log('pressed', opts.key);
      break;
    case 'wait':
      await target(page).first().waitFor({ state: opts.gone ? 'hidden' : 'visible', timeout });
      console.log(opts.gone ? 'gone' : 'visible');
      break;
    case 'snapshot': {
      const snap = await page.locator(opts.css ?? 'body').first().ariaSnapshot();
      if (opts.out) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(out(opts.out), snap + '\n');
      }
      console.log(snap);
      break;
    }
    case 'screenshot':
      if (!opts.out) fail('screenshot needs --out');
      await page.screenshot({ path: out(opts.out) });
      console.log(out(opts.out));
      break;
    case 'text':
      console.log(await page.locator(opts.css ?? 'body').first().innerText());
      break;
    case 'url':
      console.log(page.url());
      break;
    default:
      fail(`Unknown command ${command ?? '(none)'}. See the header of browser.mjs.`);
  }
} catch (error) {
  fail(String(error?.message ?? error).split('\n').slice(0, 6).join('\n'));
} finally {
  // Disconnect only: closing would end the run's Chrome.
  await browser.close().catch(() => {});
}
