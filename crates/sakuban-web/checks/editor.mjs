import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { serve } from './serve.mjs';

const [folder = 'target/web', wanted = 'chromium,firefox,webkit'] = process.argv.slice(2);
const playwright = createRequire(join(resolve(process.env.PLAYWRIGHT_HOME ?? '.'), 'package.json'))('playwright');
const wasm = await readFile(join(folder, 'app_bg.wasm'));
console.log('app_bg.wasm bytes', { raw: wasm.length, gzip: gzipSync(wasm, { level: 9 }).length });
const work = await mkdtemp(join(tmpdir(), 'sakuban-editor-'));
const site = await serve(resolve(folder));

async function check(engine) {
  const home = join(work, engine);
  await mkdir(join(home, 'Library', 'Application Support'), { recursive: true });
  const browser = await playwright[engine].launch({ env: { ...process.env, CFFIXED_USER_HOME: home } });
  try {
    const page = await browser.newPage();
    const trouble = [];
    page.on('pageerror', (error) => trouble.push(String(error)));
    page.on('request', (request) => {
      const url = request.url();
      if (!/^(blob:|data:)/.test(url) && !url.startsWith(site.address)) trouble.push(url);
    });
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.documentElement?.hasAttribute('data-drawn') && !window.firstFrame) window.firstFrame = performance.now();
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-drawn'] });
    });
    await page.goto(site.address);
    await page.waitForFunction(() => window.firstFrame);
    const timing = await page.evaluate(() => ({
      editor: Math.round(window.firstFrame),
      firstPaint: performance.getEntriesByName('first-paint')[0]?.startTime,
    }));
    const shown = (text) => page.waitForFunction((text) => document.querySelector('[data-rune-a11y]')?.innerText.includes(text), text);
    await shown('not saved yet');
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# Intro <!-- section:id="intro" -->\n\nOriginal paragraph.\n'], 'one.md', { type: 'text/markdown' }));
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    await shown('Original paragraph.');
    await page.evaluate(() => history.replaceState(null, '', '#/s/one#intro'));
    await page.reload();
    await shown('Original paragraph.');
    assert.equal(new URL(page.url()).hash, '#/s/one#intro');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Text');
    await page.keyboard.type(' Edited paragraph.');
    await page.keyboard.press('Control+Enter');
    await shown('Original paragraph. Edited paragraph.');
    await page.reload();
    await shown('Original paragraph. Edited paragraph.');
    assert.equal(await page.evaluate(() => 'sakubanProbe' in window), false);
    await page.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (store, mode, ...args) {
        if (store === "chapters" && mode === "readwrite") throw new DOMException("denied", "NotAllowedError");
        return transaction.call(this, store, mode, ...args);
      };
      FileSystemFileHandle.prototype.createWritable = async () => { throw new DOMException('denied', 'NotAllowedError'); };
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Text');
    await page.keyboard.type(' discarded');
    await page.keyboard.press('Control+Enter');
    await shown('Not saved');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await shown('Original paragraph. Edited paragraph.');
    await page.reload();
    await shown('Original paragraph. Edited paragraph.');
    assert.ok(!(await page.locator('[data-rune-a11y]').innerText()).includes('discarded'));
    console.log(engine, browser.version(), 'saved and reloaded', timing);
    assert.deepEqual(trouble, []);
  } finally {
    await browser.close();
  }
}

try {
  for (const engine of wanted.split(',')) await check(engine);
} finally {
  await site.stop();
  if (process.platform === 'darwin') execFileSync('chmod', ['-RN', work]);
  await rm(work, { recursive: true, force: true });
}
