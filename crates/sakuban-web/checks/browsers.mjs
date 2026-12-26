import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { serve } from './serve.mjs';

const [folder = 'target/web-probe', wanted = 'chromium,firefox,webkit', only = ''] = process.argv.slice(2);
const playwright = createRequire(join(resolve(process.env.PLAYWRIGHT_HOME ?? '.'), 'package.json'))('playwright');
const ODD = '\ufeff# Intro <!-- section:id="intro" -->\r\n\r\nSee [[02-other]]. 策盤 🎴\r\nno end';

const site = await serve(resolve(folder));
const work = await mkdtemp(join(tmpdir(), 'sakuban-web-'));
let failures = 0;

class Tab {
  static async open(context, prepare) {
    const tab = new Tab();
    tab.page = await context.newPage();
    tab.seen = [];
    tab.trouble = [];
    tab.page.on('console', (message) => ['error', 'warning'].includes(message.type()) && tab.trouble.push(message.text()));
    tab.page.on('pageerror', (error) => tab.trouble.push(String(error)));
    tab.page.on('request', (request) => !/^(blob:|data:)/.test(request.url()) && !request.url().startsWith(site.address) && tab.trouble.push(`asked ${request.url()}`));
    if (prepare) await tab.page.addInitScript(prepare);
    await tab.load();
    return tab;
  }

  async load(how = () => this.page.goto(site.address)) {
    this.seen = [];
    await how();
    await this.page.waitForFunction(() => window.sakubanProbe !== undefined, null, { timeout: 30_000 });
    return this;
  }

  probe(op, fields = {}) {
    return this.page.evaluate((asked) => JSON.parse(window.sakubanProbe(asked)), JSON.stringify({ op, ...fields }));
  }

  async until(wantedMessage, what, timeout = 10_000) {
    const end = Date.now() + timeout;
    for (;;) {
      this.seen.push(...(await this.probe('messages')));
      const at = this.seen.findIndex(wantedMessage);
      if (at >= 0) return this.seen.splice(at, 1)[0];
      if (Date.now() > end) throw new Error(`${what} never came; seen: ${JSON.stringify(this.seen).slice(0, 1500)}`);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  async opened() {
    return (await this.until((message) => message.host?.open, 'an open document')).host;
  }

  said() {
    return this.until((message) => message.host?.notice || message.host?.problem, 'a message').then((message) => message.host);
  }

  async ask(op, fields) {
    const ticket = await this.probe(op, fields);
    return this.until((message) => message.ticket === ticket, `the answer to ${op}`);
  }

  async write(path, content, base = null) {
    const answer = await this.ask('write', { path, content, base });
    assert.ok(answer.ok, JSON.stringify(answer));
    return answer.ok;
  }

  async files() {
    const answer = await this.ask('workspace');
    assert.ok(answer.ok, JSON.stringify(answer));
    return Object.fromEntries(answer.ok.files.map((file) => [file.path, file]));
  }

  async click(op, fields = {}) {
    await this.page.evaluate((asked) => {
      window.addEventListener('click', () => window.sakubanProbe(asked), { once: true });
    }, JSON.stringify({ op, ...fields }));
    await this.page.mouse.click(300, 300);
  }
}

const privateFiles = (page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names = [];
    try {
      for await (const [name, handle] of (await root.getDirectoryHandle('document')).entries()) if (handle.kind === 'file') names.push(name);
    } catch {}
    return names.sort();
  });

const databaseFiles = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('sakuban', 1);
        request.onsuccess = () => {
          const keys = request.result.transaction('chapters').objectStore('chapters').getAllKeys();
          keys.onsuccess = () => (request.result.close(), resolve(keys.result));
        };
      })
  );

const withoutWriting = () => {
  if (globalThis.FileSystemFileHandle) delete FileSystemFileHandle.prototype.createWritable;
};

const withoutStorage = () => {
  if (globalThis.FileSystemFileHandle) delete FileSystemFileHandle.prototype.createWritable;
  Object.defineProperty(window, 'indexedDB', { get: () => undefined });
};

const withAPickedFolder = () => {
  window.showDirectoryPicker = async () => {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(localStorage.getItem('picked') ?? 'project', { create: true });
  };
};

const fill = (page, name, files) =>
  page.evaluate(
    async ([name, files]) => {
      let root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
      for (const [path, text] of Object.entries(files)) {
        const parts = path.split('/');
        const last = parts.pop();
        let folder = root;
        for (const part of parts) folder = await folder.getDirectoryHandle(part, { create: true });
        const stream = await (await folder.getFileHandle(last, { create: true })).createWritable();
        await stream.write(new TextEncoder().encode(text));
        await stream.close();
      }
    },
    [name, files]
  );

async function showsOneWhileAnotherIsOpen(context) {
  const tab = await Tab.open(context, withAPickedFolder);
  await tab.opened();
  await fill(tab.page, 'one', { 'a.md': 'same' });
  await fill(tab.page, 'two', { 'a.md': 'same' });
  const pick = async (name) => {
    const before = await tab.page.evaluate((name) => {
      localStorage.setItem('picked', name);
      return localStorage.getItem('sakuban_open_document');
    }, name);
    await tab.click('chooseFolder');
    await tab.page.waitForFunction((before) => localStorage.getItem('sakuban_open_document') !== before, before);
  };
  await pick('one');
  assert.equal((await tab.opened()).open, 'one');
  const base = (await tab.files())['a.md'].hash;
  await pick('two');
  return { tab, base };
}

async function keepsADocument(context, prepare, where) {
  return checkDocument(await Tab.open(context, prepare), where);
}

async function checkDocument(tab, where) {
  const host = await tab.opened();
  assert.equal(host.open, 'In this browser');
  assert.match(host.notice, /kept in this browser only/);

  const intro = await tab.write('01-intro.md', ODD);
  const other = await tab.write('part/02-other.md', '# Other\n');
  await tab.load(() => tab.page.reload());
  await tab.opened();
  const files = await tab.files();
  assert.deepEqual(Object.keys(files).sort(), ['01-intro.md', 'part/02-other.md']);
  assert.equal(files['01-intro.md'].content, ODD);
  assert.equal(files['01-intro.md'].hash, intro.hash);

  await tab.write('01-intro.md', `${ODD}!`, intro.hash);
  const stale = await tab.ask('write', { path: '01-intro.md', content: 'clobber', base: intro.hash });
  assert.equal(stale.error, 'conflict');
  assert.equal(stale.file.content, `${ODD}!`);

  const renamed = await tab.ask('rename', { from: 'part/02-other.md', to: '02-rest.md' });
  assert.equal(renamed.ok.file.path, '02-rest.md');
  assert.deepEqual(renamed.ok.rewritten.map((file) => file.path), ['01-intro.md']);
  assert.match((await tab.files())['01-intro.md'].content, /See \[\[02-rest\]\]/);
  assert.equal((await tab.ask('delete', { path: '02-rest.md', base: other.hash })).error, undefined);
  assert.deepEqual(Object.keys(await tab.files()), ['01-intro.md']);
  assert.equal((await tab.ask('write', { path: '../x.md', content: 'x', base: null })).error, 'invalid');
  assert.equal((await tab.ask('runs')).error, 'unsupported');
  assert.deepEqual(await where(tab.page), ['01-intro.md']);
  return tab;
}

const checks = {
  ...Object.fromEntries(['private storage fails', 'choice cannot be saved'].map((failure) => [
    `legacy storage keeps drafts when ${failure}`,
    async ({ context }) => {
      const tab = await Tab.open(context);
      await tab.opened();
      await tab.write('a.md', 'original');
      await tab.page.evaluate(() => {
        localStorage.removeItem('sakuban_browser_store');
        localStorage.setItem('sakuban_unfinished:legacy', JSON.stringify([{ document: 'browser', path: 'b.md', content: 'draft', baseHash: null }]));
      });
      await tab.page.addInitScript((failure) => {
        if (sessionStorage.getItem('retried')) return;
        sessionStorage.setItem('retried', '1');
        if (failure === 'private storage fails') {
          navigator.storage.getDirectory = async () => { throw new DOMException('temporarily unavailable', 'NotAllowedError'); };
        } else {
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key === 'sakuban_browser_store') throw new DOMException('full', 'QuotaExceededError');
            return set.call(this, key, value);
          };
        }
      }, failure);
      await tab.load(() => tab.page.reload());
      assert.ok((await tab.until((m) => m.host, 'storage error')).host.problem);
      assert.equal(await tab.page.evaluate(() => localStorage.getItem('sakuban_browser_store')), null);
      assert.ok(await tab.page.evaluate(() => localStorage.getItem('sakuban_unfinished:legacy')));
      assert.deepEqual(await databaseFiles(tab.page), []);
      await tab.load(() => tab.page.reload());
      await tab.opened();
      const files = await tab.files();
      assert.equal(files['a.md'].content, 'original');
      assert.equal(files['b.md'].content, 'draft');
      assert.equal(await tab.page.evaluate(() => localStorage.getItem('sakuban_unfinished:legacy')), null);
      return tab;
    },
  ])),

  async 'review reading mode blocks imports'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.probe('keep', { key:'sakuban_read_only', value:'true' });
    await tab.page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['draft'], 'x.md'));
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer:data, bubbles:true, cancelable:true }));
    });
    assert.match((await tab.said()).problem ?? '', /reading mode/i);
    await tab.probe('import');
    assert.match((await tab.said()).problem ?? '', /reading mode/i);
    assert.deepEqual(await tab.files(), {});
    return tab;
  },

  async 'review private store unavailable'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.write('a.md', 'original');
    await tab.page.evaluate(() => localStorage.setItem('sakuban_unfinished:test', JSON.stringify([{document:'browser', path:'b.md', content:'draft', baseHash:null}])));
    await tab.page.addInitScript(withoutWriting);
    await tab.load(() => tab.page.reload());
    assert.ok((await tab.until(m => m.host, 'storage error')).host.problem);
    assert.ok(await tab.page.evaluate(() => localStorage.getItem('sakuban_unfinished:test')));
    assert.deepEqual(await databaseFiles(tab.page), []);
    return tab;
  },

  async 'review rename continues past denied links'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.write('a.md', 'old');
    for (const path of ['c.md','d.md']) await tab.write(path, '[[a]]');
    await tab.page.evaluate(() => {
      const create = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = function (...args) {
        if (this.name === 'c.md') return Promise.reject(new DOMException('denied','NotAllowedError'));
        return create.apply(this,args);
      };
    });
    const reply = await tab.ask('rename',{from:'a.md',to:'b.md'});
    assert.deepEqual(reply.ok?.skipped, ['c.md']);
    assert.deepEqual(reply.ok.rewritten.map(file => file.path), ['d.md']);
    return tab;
  },

  async 'review committed write survives lost readback'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    const file = await tab.write('a.md','old');
    await tab.page.evaluate(() => {
      const create = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        const stream = await create.apply(this,args);
        const close = stream.close.bind(stream);
        stream.close = async () => {
          await close();
          FileSystemFileHandle.prototype.getFile = () => Promise.reject(new DOMException('denied','NotAllowedError'));
        };
        return stream;
      };
    });
    const saved = await tab.write('a.md','new',file.hash);
    assert.equal(saved.content,'new');
    assert.notEqual(saved.hash,file.hash);
    assert.ok((await tab.said()).problem);
    return tab;
  },

  async 'review recent eviction preserves recovery'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const tab = await Tab.open(context, withAPickedFolder);
    await tab.opened();
    const pick = async name => {
      await tab.page.evaluate(name => localStorage.setItem('picked',name),name);
      await tab.click('chooseFolder');
      return tab.opened();
    };
    const id = (await pick('one')).recent[0].id;
    await tab.page.evaluate(document => localStorage.setItem('sakuban_unfinished:test',JSON.stringify([{document,path:'a.md',content:'draft',baseHash:null}])),id);
    for (let i=0;i<8;i++) await pick('folder'+i);
    await tab.load(() => tab.page.reload());
    assert.equal((await tab.opened()).recent.length,9);
    assert.equal((await pick('one')).recent[0].id,id);
    assert.equal((await tab.files())['a.md'].content,'draft');
    return tab;
  },

  async 'review database callbacks detach'({ context }) {
    const tab = await Tab.open(context, withoutWriting);
    await tab.opened();
    await tab.page.evaluate(() => {
      window.scans = [];
      for (const name of ['getAll','put']) {
        const original = IDBObjectStore.prototype[name];
        IDBObjectStore.prototype[name] = function (...args) {
          const request = original.apply(this,args);
          window.scans.push(request);
          return request;
        };
      }
    });
    await tab.write('a.md','test');
    assert.ok(await tab.page.evaluate(() => window.scans.length >= 2 && window.scans.every(r => !r.onerror && !r.onsuccess && !r.transaction.onabort && !r.transaction.oncomplete)));
    return tab;
  },

  async 'text of the folder on screen is saved there while another one is ready'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const { tab, base } = await showsOneWhileAnotherIsOpen(context);
    const { ticket, notes } = await tab.page.evaluate((asked) => {
      const ticket = JSON.parse(window.sakubanProbe(asked));
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      const kept = Object.entries(localStorage).filter(([key]) => key.startsWith('sakuban_unfinished'));
      return { ticket, notes: kept.map(([, notes]) => JSON.parse(notes)[0].document) };
    }, JSON.stringify({ op: 'write', path: 'a.md', content: 'text of one', base }));
    assert.equal(notes.length, 1);
    assert.notEqual(notes[0], await tab.page.evaluate(() => localStorage.getItem('sakuban_open_document')));
    const saved = await tab.until((message) => message.ticket === ticket, 'the answer to the write');
    assert.equal(saved.ok?.content, 'text of one', JSON.stringify(saved));
    const read = (name) =>
      tab.page.evaluate(async (name) => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
        return (await (await folder.getFileHandle('a.md')).getFile()).text();
      }, name);
    assert.deepEqual([await read('one'), await read('two')], ['text of one', 'same']);
    assert.equal((await tab.opened()).open, 'two');
    assert.equal((await tab.files())['a.md'].content, 'same');
    await tab.load(() => tab.page.reload());
    assert.equal((await tab.opened()).open, 'two');
    assert.equal((await tab.files())['a.md'].content, 'same');
    return tab;
  },

  async 'files and exports belong to the document on screen'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const { tab } = await showsOneWhileAnotherIsOpen(context);
    const downloads = [];
    tab.page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await tab.page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['dropped on one'], 'dropped.md', { type: 'text/markdown' }));
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    const chooser = tab.page.waitForEvent('filechooser');
    await tab.click('import');
    await (await chooser).setFiles({ name: 'chosen.md', mimeType: 'text/markdown', buffer: Buffer.from('chosen on one') });
    await tab.click('export');
    for (const what of ['drop', 'import', 'export']) {
      const said = await tab.until((message) => message.host && !message.host.open, `the answer to the ${what}`);
      assert.match(said.host.problem ?? '', /Another document was opened/, what);
    }
    assert.deepEqual(Object.keys(await tab.files()), ['a.md']);
    assert.deepEqual(downloads, []);
    await tab.click('export');
    await tab.page.waitForEvent('download');
    return tab;
  },

  async 'import on the welcome page uses the browser document'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const tab = await Tab.open(context, withAPickedFolder);
    await tab.opened();
    await tab.click('chooseFolder');
    await tab.opened();
    await tab.page.addInitScript(() => { FileSystemHandle.prototype.queryPermission = async () => 'prompt'; });
    await tab.load(() => tab.page.reload());
    const waiting = await tab.until((message) => message.host, 'the list of folders');
    assert.equal(waiting.host.open, null);
    const chooser = tab.page.waitForEvent('filechooser');
    await tab.click('import');
    await (await chooser).setFiles({ name: 'a.md', mimeType: 'text/markdown', buffer: Buffer.from(ODD) });
    const first = await tab.until((message) => message.host, 'the newly opened document');
    assert.equal(first.host.open, 'In this browser');
    assert.equal((await tab.files())['a.md'].content, ODD);
    return tab;
  },

  async 'pictures respect the protocol, privacy, timeout and byte limit'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.page.evaluate(() => {
      const original = window.fetch;
      const schedule = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 60000 ? 100 : ms, ...args);
      window.fetch = (url, options) => {
        if (!String(url).includes('fixture.invalid')) return original(url, options);
        if (options.credentials !== 'omit' || options.referrerPolicy !== 'no-referrer' || options.redirect !== 'error') throw Error('Unsafe request');
        if (url.endsWith('slow')) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('Aborted'))));
        if (url.endsWith('lost')) return Promise.resolve(new Response(null, { status: 404 }));
        return Promise.resolve(new Response(new Uint8Array(url.endsWith('large') ? 16777217 : 3)));
      };
    });
    for (const [url, ok] of [['http://fixture.invalid/x', false], ['https://fixture.invalid/x', true], ['https://fixture.invalid/lost', false], ['https://fixture.invalid/large', false], ['https://fixture.invalid/slow', false]]) {
      assert.equal(await tab.probe('picture', { url }), true);
      const reply = await tab.until((entry) => entry.picture === url, 'picture reply');
      assert.equal(reply.ok, ok, url);
    }
    return tab;
  },

  async 'draft remains during recovery until the write lands'({ context }) {
    const tab = await Tab.open(context, () => {
      localStorage.setItem('sakuban_unfinished:old', JSON.stringify([{ document: 'browser', path: 'a.md', content: 'saved', baseHash: null }]));
      const write = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        await new Promise((resolve) => { window.resumeWrite = resolve; });
        return write.apply(this, args);
      };
    });
    await tab.page.waitForFunction(() => window.resumeWrite !== undefined);
    assert.ok(await tab.page.evaluate(() => localStorage.getItem('sakuban_unfinished:old')));
    await tab.page.evaluate(() => window.resumeWrite());
    await tab.opened();
    assert.equal((await tab.files())['a.md'].content, 'saved');
    assert.equal(await tab.page.evaluate(() => localStorage.getItem('sakuban_unfinished:old')), null);
    return tab;
  },

  async 'section addresses round trip without adding history'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.page.evaluate(() => history.replaceState(null, '', '#/s/intro%23caf%C3%A9'));
    const length = await tab.page.evaluate(() => history.length);
    assert.equal(await tab.probe('address'), 'intro#café');
    await tab.probe('showAddress', { section: 'other#two' });
    assert.equal(await tab.page.evaluate(() => location.hash), '#/s/other#two');
    await tab.probe('showAddress');
    assert.equal(await tab.page.evaluate(() => location.hash), '#/');
    assert.equal(await tab.page.evaluate(() => history.length), length);
    return tab;
  },

  async 'private files keep a document'({ context }) {
    return keepsADocument(context, null, privateFiles);
  },

  async 'a private window keeps a document or reports a failed storage open'({ engine }) {
    const browser = await playwright[engine].launch(await settings());
    try {
      const tab = await Tab.open(await browser.newContext());
      const host = await tab.until((message) => message.host, 'private storage result');
      if (host.host.problem) {
        assert.match(host.host.problem, /Cannot open the document in this browser right now/);
        assert.equal(host.host.open, null);
        assert.equal(await tab.page.evaluate(() => localStorage.getItem('sakuban_browser_store')), null);
        assert.ok(await tab.page.evaluate(() => navigator.storage.getDirectory().then(() => false, () => true)));
      } else {
        tab.seen.unshift(host);
        await checkDocument(tab, async () => ['01-intro.md']);
      }
      assert.deepEqual(tab.trouble, []);
      return tab;
    } finally {
      await browser.close();
    }
  },

  async 'rename preserves a replacement at the destination'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.write('a.md', 'chapter');
    await tab.page.evaluate(() => {
      const create = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        const stream = await create.apply(this, args);
        if (this.name === 'b.md') {
          const close = stream.close.bind(stream);
          stream.close = async () => {
            await close();
            const other = await create.call(this);
            await other.write('other');
            await other.close();
          };
        }
        return stream;
      };
    });
    assert.ok((await tab.ask('rename', { from: 'a.md', to: 'b.md' })).error);
    const files = await tab.files();
    assert.equal(files['a.md'].content, 'chapter');
    assert.equal(files['b.md'].content, 'other');
    return tab;
  },

  async 'database rename commits both changes in one transaction'({ context }) {
    const tab = await Tab.open(context, withoutWriting);
    await tab.opened();
    await tab.write('a.md', 'chapter');
    await tab.page.evaluate(() => {
      const transactions = new Set();
      for (const method of ['add', 'put', 'delete']) {
        const original = IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method] = function (...args) {
          if (this.name === 'chapters') transactions.add(this.transaction);
          return original.apply(this, args);
        };
      }
      window.transactions = transactions;
    });
    assert.ok((await tab.ask('rename', { from: 'a.md', to: 'b.md' })).ok);
    assert.equal(await tab.page.evaluate(() => window.transactions.size), 1);
    return tab;
  },

  async 'the database keeps it where files cannot be written, and goes on keeping it'({ context }) {
    const tab = await keepsADocument(context, withoutWriting, databaseFiles);
    const later = await Tab.open(context);
    await later.opened();
    assert.deepEqual(Object.keys(await later.files()), ['01-intro.md']);
    assert.deepEqual(await privateFiles(later.page), []);
    return tab;
  },

  async 'a browser that keeps nothing says so'({ context }) {
    const tab = await Tab.open(context, withoutStorage);
    assert.match((await tab.opened()).notice, /gone when you close the page/);
    await tab.write('01-a.md', '# A\n');
    assert.deepEqual(Object.keys(await tab.files()), ['01-a.md']);
    return tab;
  },

  async 'two tabs do not overwrite each other'({ context }) {
    const [one, two] = [await Tab.open(context), await Tab.open(context)];
    await one.opened();
    await two.opened();
    const start = await one.write('01-a.md', '# A\n');
    const heard = await two.until((message) => message.event === 'files', 'the change of the other tab');
    assert.deepEqual(heard.changed.map((file) => file.path), ['01-a.md']);
    for (let round = 0, base = start.hash; round < 10; round += 1) {
      const answers = await Promise.all([one, two].map((tab, at) => tab.ask('write', { path: '01-a.md', content: `# Round ${round} of ${at}\n`, base })));
      const landed = answers.filter((answer) => answer.ok);
      const refused = answers.filter((answer) => answer.error === 'conflict');
      assert.deepEqual([landed.length, refused.length], [1, 1], JSON.stringify(answers));
      assert.equal(refused[0].file.content, landed[0].ok.content);
      base = landed[0].ok.hash;
    }
    return one;
  },

  async 'files come in through the chooser and by dropping them'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.write('02-b.md', '# B\n');
    const chooser = tab.page.waitForEvent('filechooser');
    await tab.click('import');
    await (await chooser).setFiles([
      { name: '01-a.md', mimeType: 'text/markdown', buffer: Buffer.from(ODD) },
      { name: '02-b.md', mimeType: 'text/markdown', buffer: Buffer.from('# Another B\n') },
      { name: 'latin.md', mimeType: 'text/markdown', buffer: Buffer.from([0x63, 0xe9]) },
    ]);
    const said = await tab.said();
    assert.match(said.notice, /Imported 01-a\.md\. 02-b\.md was already here with other text, so the imported one is 02-b-2\.md/);
    assert.match(said.problem, /latin\.md was not imported: it is not text in UTF-8/);
    assert.equal((await tab.files())['01-a.md'].content, ODD);

    const over = await tab.page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# Dropped\n'], '03-c.md', { type: 'text/markdown' }));
      data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
      const target = document.body;
      const over = !target.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
      const drop = !target.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      return [over, drop];
    });
    assert.deepEqual(over, [true, true]);
    assert.equal((await tab.said()).notice, 'Imported 03-c.md.');
    assert.equal((await tab.files())['03-c.md'].content, '# Dropped\n');
    return tab;
  },

  async 'a dropped folder brings its chapters with their folders'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium lets a check drop a folder';
    const tab = await Tab.open(context);
    await tab.opened();
    const project = join(work, 'handbook');
    for (const [path, text] of Object.entries({ 'README.md': 'no', 'spec/01-a.md': ODD, 'spec/part/02-b.md': '# B\n', 'spec/.git/x.md': 'no', 'node_modules/x/y.md': 'no' })) {
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), text);
    }
    const devtools = await context.newCDPSession(tab.page);
    const data = { items: [], files: [project], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await devtools.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data });
    assert.equal((await tab.said()).notice, 'Imported 2 chapters.');
    const files = await tab.files();
    assert.deepEqual(Object.entries(files).map(([path, file]) => [path, file.content]), [['01-a.md', ODD], ['part/02-b.md', '# B\n']]);
    return tab;
  },

  async 'the document goes out as a file or as an archive'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.probe('export');
    assert.match((await tab.said()).problem, /no chapter to export/);
    const exported = async () => {
      const download = tab.page.waitForEvent('download');
      await tab.click('export');
      const file = join(work, `${Date.now()}`);
      await (await download).saveAs(file);
      return [(await download).suggestedFilename(), file];
    };
    await tab.write('part/01-a.md', ODD);
    const [name, one] = await exported();
    assert.equal(name, '01-a.md');
    assert.equal(await readFile(one, 'utf8'), ODD);
    await tab.write('02-策盤.md', '# B\n');
    const [zipped, archive] = await exported();
    assert.equal(zipped, 'In this browser.zip');
    const script = 'import sys, zipfile, json; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n: z.read(n).decode() for n in z.namelist()}))';
    const read = JSON.parse(execFileSync('python3', ['-I', '-c', script, archive], { encoding: 'utf8' }));
    assert.deepEqual(read, { 'spec/02-策盤.md': '# B\n', 'spec/part/01-a.md': ODD });
    return tab;
  },

  async 'what is being saved when the page goes away is not lost'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.write('01-a.md', '# A\n');
    for (let round = 0; round < 15; round += 1) {
      const base = (await tab.files())['01-a.md'].hash;
      const content = `# Typed in round ${round}\n`;
      await tab.load(() =>
        Promise.all([
          tab.page.waitForEvent('load'),
          tab.page.evaluate((asked) => {
            window.sakubanProbe(asked);
            location.reload();
          }, JSON.stringify({ op: 'write', path: '01-a.md', content, base })),
        ])
      );
      await tab.opened();
      const files = await tab.files();
      assert.equal(files['01-a.md'].content, content);
      assert.deepEqual(Object.keys(files), ['01-a.md']);
      assert.deepEqual(await tab.page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('sakuban_unfinished'))), []);
    }
    return tab;
  },

  async 'leaving with unsaved text asks first'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.page.mouse.click(300, 300);
    const asked = [];
    tab.page.on('dialog', async (dialog) => {
      asked.push(dialog.type());
      await dialog.dismiss();
    });
    await tab.probe('unsaved', { value: true });
    await tab.page.close({ runBeforeUnload: true });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual([asked, tab.page.isClosed()], [['beforeunload'], false]);
    await tab.probe('unsaved', { value: false });
    const closed = tab.page.waitForEvent('close');
    await tab.page.close({ runBeforeUnload: true });
    await closed;
    assert.deepEqual(asked, ['beforeunload']);
    return tab;
  },

  async 'links open in a tab that cannot reach back, and only web links'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>There</title>' }));
    const popup = context.waitForEvent('page');
    await tab.click('openLink', { url: 'https://example.com/x' });
    const there = await popup;
    await there.waitForLoadState();
    assert.deepEqual([there.url(), await there.evaluate(() => [window.opener, document.referrer])], ['https://example.com/x', [null, '']]);
    await tab.probe('openLink', { url: 'javascript:alert(1)' });
    assert.match((await tab.said()).problem, /Only http and https/);
    return tab;
  },

  async 'preferences are kept under the old keys'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    await tab.probe('keep', { key: 'sakuban_layout', value: 'page' });
    await tab.load(() => tab.page.reload());
    assert.equal(await tab.probe('preference', { key: 'sakuban_layout' }), 'page');
    assert.equal(await tab.page.evaluate(() => localStorage.getItem('sakuban_layout')), 'page');
    assert.equal(await tab.probe('preference', { key: 'nothing' }), null);
    return tab;
  },

  async 'a page that cannot start says so in words'({ context }) {
    const cases = [
      [(route) => route.fulfill({ status: 404, body: '' }), /could not start\. Load the page again/],
      [(route) => route.fulfill({ contentType: 'application/wasm', body: Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 255, 1, 0]) }), /too old for Sakuban/],
    ];
    for (const [answer, expected] of cases) {
      const page = await context.newPage();
      await page.route('**/app_bg.wasm*', answer);
      await page.goto(site.address);
      await page.waitForSelector('#status[data-failed]');
      assert.match(await page.innerText('#message'), expected);
      assert.equal(await page.isVisible('#status .slow'), false);
      await page.close();
    }
    const old = await context.newPage();
    await old.addInitScript(() => delete globalThis.WebAssembly);
    await old.goto(site.address);
    await old.waitForSelector('#status[data-failed]');
    assert.match(await old.innerText('#message'), /cannot run Sakuban/);
    await old.close();
  },

  async 'a program that stops says so and offers to load again'({ context }) {
    const tab = await Tab.open(context);
    await tab.opened();
    assert.equal(await tab.page.isVisible('#stopped'), false);
    await tab.page.evaluate(() => window.dispatchEvent(new CustomEvent('runepanic', { detail: {} })));
    assert.match(await tab.page.innerText('#stopped'), /Everything saved is safe/);
    await tab.load(() => Promise.all([tab.page.waitForEvent('load'), tab.page.click('#stopped button')]));
    assert.equal(await tab.page.isVisible('#stopped'), false);
    return tab;
  },

  async 'the program is downloaded once'({ context }) {
    const page = await context.newPage();
    const asked = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    await page.goto(site.address);
    await page.waitForFunction(() => window.sakubanProbe !== undefined);
    await page.waitForTimeout(500);
    assert.deepEqual(asked.filter((path) => path.endsWith('app_bg.wasm') || path.endsWith('app.js')).sort(), ['/app.js', '/app_bg.wasm']);
  },

  async 'the page names itself and everything it points at is there'({ context }) {
    const tab = await Tab.open(context);
    const named = await tab.page.evaluate(async () => {
      const links = [...document.querySelectorAll('link[href], script[src], img[src]')].map((element) => element.href || element.src);
      const manifest = await (await fetch(document.querySelector('link[rel=manifest]').href)).json();
      const icons = manifest.icons.map((icon) => new URL(icon.src, location.href).href);
      const missing = [];
      for (const address of [...links, ...icons]) if (!(await fetch(address)).ok) missing.push(address);
      return { missing, title: document.title, description: document.querySelector('meta[name=description]').content, unstamped: document.documentElement.outerHTML.match(/@[\w.]+@/g) };
    });
    assert.deepEqual([named.missing, named.unstamped], [[], null]);
    assert.match(named.title, /^Sakuban/);
    assert.match(named.description, /specification/);
    return tab;
  },

  async 'a real folder opens, is watched and opens again'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const tab = await Tab.open(context, withAPickedFolder);
    await tab.opened();
    assert.equal((await tab.probe('capabilities')).openFolder, true);
    await fill(tab.page, 'project', { 'sakuban.config.json': '{ "specDir": "docs/spec" }', 'README.md': 'no', 'docs/spec/01-a.md': ODD, 'docs/spec/.git/x.md': 'no' });
    await tab.click('chooseFolder');
    const host = await tab.opened();
    assert.deepEqual([host.open, host.recent.map((folder) => folder.name), host.notice], ['project', ['project', 'In this browser'], null]);
    const snapshot = await tab.ask('workspace');
    assert.deepEqual([snapshot.ok.name, snapshot.ok.specDir, snapshot.ok.files.map((file) => [file.path, file.content])], ['project', 'docs/spec', [['01-a.md', ODD]]]);

    await fill(tab.page, 'project', { 'docs/spec/part/02-b.md': '# From an editor\n' });
    const event = await tab.until((message) => message.event === 'files', 'the change of another program');
    assert.deepEqual(event.changed.map((file) => file.path), ['part/02-b.md']);

    const stale = (await tab.files())['01-a.md'].hash;
    await fill(tab.page, 'project', { 'docs/spec/01-a.md': '# Newer\n' });
    const refused = await tab.ask('write', { path: '01-a.md', content: 'clobber', base: stale });
    assert.deepEqual([refused.error, refused.file.content], ['conflict', '# Newer\n']);
    await tab.write('new/03-c.md', '# C\n');

    await tab.load(() => tab.page.reload());
    assert.equal((await tab.opened()).open, 'project');
    assert.deepEqual(Object.keys(await tab.files()), ['01-a.md', 'new/03-c.md', 'part/02-b.md']);

    await fill(tab.page, 'project', { 'docs/spec/04-d.md': '# D\n' });
    await tab.click('chooseFolder');
    assert.equal((await tab.opened()).recent.length, 2);
    assert.deepEqual((await tab.until((message) => message.event === 'files', 'what changed in between')).changed.map((file) => file.path), ['04-d.md']);
    await tab.click('openRecent', { id: 'browser' });
    assert.equal((await tab.opened()).open, 'In this browser');
    assert.deepEqual(await tab.files(), {});
    return tab;
  },

  async 'a folder is asked for again when the browser forgot the permission'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const tab = await Tab.open(context, withAPickedFolder);
    await tab.opened();
    await tab.page.evaluate(() => localStorage.setItem('picked', 'spec'));
    await fill(tab.page, 'spec', { '01-a.md': '# A\n' });
    await tab.click('chooseFolder');
    await tab.opened();
    await tab.page.addInitScript(() => {
      let answer = 'prompt';
      FileSystemHandle.prototype.queryPermission = async () => answer;
      FileSystemHandle.prototype.requestPermission = async () => (answer = navigator.userActivation.isActive ? (localStorage.getItem('refuse') ?? 'granted') : 'denied');
    });
    await tab.load(() => tab.page.reload());
    const waiting = await tab.until((message) => message.host, 'the list of folders');
    assert.deepEqual([waiting.host.open, waiting.host.recent.map((folder) => folder.name)], [null, ['spec', 'In this browser']]);
    assert.match(waiting.host.notice, /asks before it lets Sakuban use spec again/);
    assert.equal((await tab.ask('workspace')).error, 'failed');

    await tab.page.evaluate(() => localStorage.setItem('refuse', 'denied'));
    await tab.click('openRecent', { id: waiting.host.recent[0].id });
    assert.match((await tab.said()).problem, /may not change that folder/);
    await tab.page.evaluate(() => localStorage.removeItem('refuse'));
    await tab.click('openRecent', { id: waiting.host.recent[0].id });
    assert.equal((await tab.opened()).open, 'spec');
    assert.deepEqual(Object.keys(await tab.files()), ['01-a.md']);
    return tab;
  },

  async 'a folder that goes away is reported once and picked up again'({ context, engine }) {
    if (engine !== 'chromium') return 'only Chromium has a folder chooser';
    const tab = await Tab.open(context, withAPickedFolder);
    await tab.opened();
    await fill(tab.page, 'project', { 'spec/01-a.md': '# A\n' });
    await tab.click('chooseFolder');
    await tab.opened();
    await tab.files();
    await tab.page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('project', { recursive: true }));
    await tab.until((message) => message.connected === false, 'the lost folder');
    assert.match((await tab.said()).problem, /no longer where it was/);
    await fill(tab.page, 'project', { 'spec/01-a.md': '# Back\n' });
    await tab.until((message) => message.connected === true, 'the folder again');
    assert.equal((await tab.files())['01-a.md'].content, '# Back\n');
    return tab;
  },
};

let homes = 0;

async function settings() {
  const home = join(work, `home-${(homes += 1)}`);
  await mkdir(join(home, 'Library', 'Application Support'), { recursive: true });
  return { env: { ...process.env, CFFIXED_USER_HOME: home } };
}

for (const engine of wanted.split(',')) {
  try {
    const browser = await playwright[engine].launch(await settings());
    console.log(`${engine} ${browser.version()}`);
    await browser.close();
  } catch (error) {
    console.log(`${engine}: not checked, it did not start: ${String(error).split('\n')[0]}`);
    failures += 1;
    continue;
  }
  for (const [name, check] of Object.entries(checks)) {
    if (only && !name.includes(only)) continue;
    const context = await playwright[engine].launchPersistentContext(join(work, `profile-${homes}`), { ...(await settings()), acceptDownloads: true });
    try {
      const outcome = await Promise.race([check({ context, engine }), new Promise((_, reject) => setTimeout(() => reject(new Error('took over 60 s')), 60_000).unref())]);
      if (outcome instanceof Tab) assert.deepEqual(outcome.trouble, []);
      console.log(typeof outcome === 'string' ? `  -     ${name}: ${outcome}` : `  ok    ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`  FAIL  ${name}\n        ${String(error.stack).split('\n').slice(0, 14).join('\n        ')}`);
    }
    await context.close().catch(() => {});
  }
}
await site.stop();
if (process.platform === 'darwin') execFileSync('chmod', ['-RN', work]);
await rm(work, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
