import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from '@playwright/test';

const executablePath = process.env.CORAL_BROWSER_EXECUTABLE
  ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : chromium.executablePath());
const available = existsSync(executablePath);
let browser: Browser;
let bundle: string;
before(async () => {
  if (!available) return;
  browser = await chromium.launch({ executablePath, headless: true });
  const built = await build({ stdin: {
    contents: 'export { mountReading } from "./reading.ts"; export { mountEditor } from "./editor.ts"; export { mountDirectoryDrafts } from "./drafts.ts";',
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', globalName: 'CoralClients', platform: 'browser' });
  bundle = built.outputFiles[0].text;
});
after(async () => { await browser?.close(); });

const fixture = (editing: boolean, isNew = false) => `<!doctype html><html><head><meta charset="utf-8"><meta name="editor-style-nonce" content="test-nonce"><style>[hidden]{display:none!important}.cm-editor{height:250px}.topbar{height:40px}</style></head><body>
  <header class="topbar"></header>${editing ? `<button type="submit" form="editor-form">保存</button><form id="editor-form" action="/${isNew ? 'new' : 'edit'}" method="post">
  ${isNew ? '<input name="title" value=""><input name="directory" value="">' : '<input name="uri" value="coral://vault/default/note.md"><input name="version" value="v1"><input id="preview-uri" value="coral://vault/default/note.md">'}
  <input id="preview-vault" value="default"><section class="writing-surface" data-mode="write"><div class="writing-toolbar"><button type="button" data-mode="write">源码</button><button type="button" data-mode="live" disabled>即时渲染</button></div><div class="draft-notice" hidden><span data-draft-message>有未保存的本地草稿</span><button type="button" data-restore-draft>恢复草稿</button><button type="button" data-discard-draft>丢弃草稿</button></div><textarea id="editor" name="content">${isNew ? '' : '# Original\n\nOriginal body'}</textarea><div id="markdown-editor"></div><div id="preview"></div><button type="button" data-focus-editor>专注模式</button><div id="save-status"></div><div id="word-count"></div><div id="save-error" hidden></div><div id="conflict-actions" hidden><a data-latest-document href="/document?uri=coral%3A%2F%2Fvault%2Fdefault%2Fnote.md" target="_blank">打开最新版本</a><button type="button" data-download-draft>下载当前草稿</button></div></section></form>`
    : '<div data-document-update-error hidden></div><div data-reading-update hidden style="position:fixed;bottom:12px;right:12px"><span>笔记已更新</span><button type="button" data-load-update>加载更新</button></div><article data-reading-document="coral://vault/default/note.md" data-reading-directory="coral://vault/default/" data-reading-version="v1"><h2 id="first">First</h2><div style="height:1800px">Body</div><h2 id="second">Second</h2><div style="height:1800px">End</div></article>'}</body></html>`;

async function mount(page: Page, editing: boolean) {
  await page.addScriptTag({ content: bundle });
  await page.evaluate(edit => {
    const clients = (window as unknown as { CoralClients: { mountEditor(): void; mountReading(): void } }).CoralClients;
    if (edit) clients.mountEditor(); else clients.mountReading();
  }, editing);
}

test('directory reading refreshes change only markers whose visibility changes', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext();
  const failures: string[] = [];
  try {
    for (const count of [0, 1, 25, 200]) {
      const page = await context.newPage();
      const directory = 'coral://vault/default/docs';
      const uris = Array.from({ length: count }, (_, index) => directory + '/' + index + '.md');
      await page.route('http://coral.test/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>
        <ul data-reading-list="${directory}">${uris.map((uri, index) => `<li data-document-uri="${uri}"><a class="page-link" href="/document?uri=${encodeURIComponent(uri)}">Note ${index}</a><span class="reading-marker" hidden>Last read</span></li>`).join('')}</ul>
        <section data-reading-resume hidden><a data-resume-title></a><a data-resume-open></a><a data-resume-next></a></section></body>` }));
      await page.goto('http://coral.test/');
      await page.evaluate(() => {
        let count = 0;
        const observer = new MutationObserver(records => { count += records.length; });
        observer.observe(document.querySelector('[data-reading-list]')!, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
        (window as unknown as { markerMutations(): number }).markerMutations = () => {
          const total = count + observer.takeRecords().length;
          count = 0;
          return total;
        };
      });
      await mount(page, false);
      let previous: number | null = null;
      for (const [step, index] of [null, 0, 0, count - 1, count - 1, null, null].entries()) {
        const selected = index !== null && index >= 0 && index < count ? index : null;
        if (step > 0) {
          await page.evaluate(({ directory, uri }) => {
            localStorage.setItem('coral:reading:' + directory, uri);
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          }, { directory, uri: selected === null ? directory + '/missing.md' : uris[selected] });
        }
        const observed = await page.evaluate(() => {
          const list = document.querySelector('[data-reading-list]')!;
          const resume = document.querySelector<HTMLElement>('[data-reading-resume]')!;
          const next = resume.querySelector<HTMLAnchorElement>('[data-resume-next]')!;
          return {
            mutations: (window as unknown as { markerMutations(): number }).markerMutations(),
            selected: Array.from(list.querySelectorAll<HTMLElement>('.is-last-read')).map(row => row.dataset.documentUri),
            visible: Array.from(list.querySelectorAll<HTMLElement>('.reading-marker')).filter(marker => !marker.hidden).map(marker => marker.parentElement!.dataset.documentUri),
            href: resume.hidden ? null : resume.querySelector<HTMLAnchorElement>('[data-resume-open]')!.getAttribute('href'),
            title: resume.hidden ? null : resume.querySelector('[data-resume-title]')!.textContent,
            next: resume.hidden || next.hidden ? null : next.href,
          };
        });
        const changes = previous === selected ? 0 : Number(previous !== null) + Number(selected !== null);
        if (observed.mutations !== changes) failures.push(`${count}/${index}: ${observed.mutations} mutations, expected ${changes}`);
        const expected = selected === null ? [] : [uris[selected]];
        assert.deepEqual(observed.selected, expected);
        assert.deepEqual(observed.visible, expected);
        assert.equal(observed.title, selected === null ? null : 'Note ' + selected);
        assert.equal(observed.href === null ? null : new URL(observed.href, page.url()).searchParams.get('uri'), selected === null ? null : uris[selected]);
        const next = selected !== null && selected + 1 < count ? uris[selected + 1] : null;
        assert.equal(observed.next === null ? null : new URL(observed.next).searchParams.get('uri'), next);
        if (observed.next) assert.equal(new URL(observed.next).searchParams.get('reading'), 'start');
        previous = selected;
      }
      await page.close();
    }
    assert.deepEqual(failures, []);
  } finally { await context.close(); }
});

test('directory drafts ignore unrelated storage writes and retain peer recovery updates', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext();
  try {
    await context.route('http://coral.test/**', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><body><section data-directory-drafts data-vault="default" data-directory="" hidden></section></body>' }));
    const writer = await context.newPage();
    await writer.goto('http://coral.test/writer');
    for (const count of [0, 1, 16]) {
      const page = await context.newPage();
      await page.goto('http://coral.test/');
      const records = Array.from({ length: count }, (_, index) => ({
        format: 2, id: 'draft-' + index, writer: 'writer-' + index, editor: 'editor-' + index,
        resource: 'coral://vault/default/note-' + index + '.md', vault: 'default', folder: '',
        url: '/edit?uri=' + encodeURIComponent('coral://vault/default/note-' + index + '.md'),
        state: 'active', consumed: [], content: 'draft-work-count 中文 😀\n'.repeat(32),
        title: 'Draft ' + index, directory: '', version: 'v1', updated: index,
      }));
      await page.evaluate(records => {
        localStorage.clear();
        for (const record of records) localStorage.setItem('coral:draft:v2:' + record.id, JSON.stringify(record));
        const probe = { reads: 0, parses: 0, events: 0, children: [] as Node[] };
        (window as unknown as { draftProbe: typeof probe }).draftProbe = probe;
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function(key: string) {
          if (key.startsWith('coral:draft:v2:')) probe.reads++;
          return getItem.call(this, key);
        };
        const parse = JSON.parse;
        JSON.parse = (...args: Parameters<typeof JSON.parse>) => {
          if (args[0].includes('draft-work-count')) probe.parses++;
          return parse(...args);
        };
        window.addEventListener('storage', () => probe.events++);
      }, records);
      await page.addScriptTag({ content: bundle });
      await page.evaluate(() => (window as unknown as { CoralClients: { mountDirectoryDrafts(): void } }).CoralClients.mountDirectoryDrafts());
      const snapshot = () => page.evaluate(() => {
        const probe = (window as unknown as { draftProbe: { reads: number; parses: number; events: number; children: Node[] } }).draftProbe;
        const container = document.querySelector<HTMLElement>('section')!;
        return { reads: probe.reads, parses: probe.parses, events: probe.events, hidden: container.hidden,
          sameChildren: probe.children.every((node, index) => node === container.childNodes[index]),
          active: Array.from(container.querySelectorAll<HTMLAnchorElement>(':scope > ul > li > a')).map(link => link.textContent),
          older: Array.from(container.querySelectorAll<HTMLAnchorElement>('details a')).map(link => link.textContent) };
      });
      const initial = await snapshot();
      assert.equal(initial.reads, count);
      assert.equal(initial.parses, count);
      assert.equal(initial.hidden, count === 0);
      assert.deepEqual(initial.active, records.toReversed().map(record => record.title));
      await page.evaluate(() => {
        (window as unknown as { draftProbe: { children: Node[] } }).draftProbe.children = Array.from(document.querySelector('section')!.childNodes);
      });
      let events = 0;
      const write = async (key: string, value: string | null) => {
        await writer.evaluate(({ key, value }) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value), { key, value });
        await page.waitForFunction(expected => (window as unknown as { draftProbe: { events: number } }).draftProbe.events === expected, ++events);
      };
      for (const key of ['coral:reading-position:note', 'coral:reading:directory', 'coral:drawer:v2:folders', 'another-app:key']) {
        await write(key, 'value-' + count);
        const unchanged = await snapshot();
        assert.equal(unchanged.reads, count, key);
        assert.equal(unchanged.parses, count, key);
        assert.equal(unchanged.sameChildren, true, key);
        assert.deepEqual(unchanged.active, initial.active, key);
      }
      const added = { ...records[0], format: 2, id: 'added', writer: 'added-writer', editor: 'added-editor',
        resource: 'coral://vault/default/added.md', vault: 'default', folder: '', url: '/edit?uri=added',
        state: 'active', consumed: [], content: 'draft-work-count Added 中文 😀', title: 'Added draft', directory: '', version: 'v1', updated: 100 };
      await write('coral:draft:v2:added', JSON.stringify(added));
      assert.deepEqual((await snapshot()).active, ['Added draft', ...initial.active]);
      await write('coral:draft-resolved:added', '1');
      assert.deepEqual((await snapshot()).active, initial.active);
      assert.deepEqual((await snapshot()).older, ['Added draft']);
      await write('coral:draft-resolved:added', null);
      assert.deepEqual((await snapshot()).active, ['Added draft', ...initial.active]);
      await write('coral:draft:v2:added', null);
      assert.deepEqual((await snapshot()).active, initial.active);
      await page.evaluate(() => {
        localStorage.setItem('coral:draft-resolved:draft-0', '1');
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      assert.deepEqual((await snapshot()).active, initial.active.filter(title => title !== 'Draft 0'));
      assert.deepEqual((await snapshot()).older, count ? ['Draft 0'] : []);
      await writer.evaluate(() => localStorage.clear());
      await page.waitForFunction(expected => (window as unknown as { draftProbe: { events: number } }).draftProbe.events === expected, ++events);
      assert.deepEqual((await snapshot()).active, []);
      assert.deepEqual((await snapshot()).older, []);
      assert.equal((await snapshot()).hidden, true);
      await page.close();
    }
  } finally { await context.close(); }
});

test('new notes keep independent editor IDs and auto-recover a migrated draft while preserving its legacy copy', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext();
  try {
    await context.route('http://coral.test/**', route => route.fulfill({ contentType: route.request().url().includes('/api/') ? 'application/json' : 'text/html',
      body: route.request().url().includes('/api/') ? '{"html":"Preview"}' : fixture(true, true) }));
    const first = await context.newPage(), second = await context.newPage();
    await first.goto('http://coral.test/new?vault=default');
    await first.evaluate(() => localStorage.setItem('coral:draft:new:default', JSON.stringify({ content: 'Legacy draft', title: 'Legacy title', directory: 'old', version: '', updated: 1 })));
    await mount(first, true);
    assert.equal(await first.locator('.draft-notice').isVisible(), true);
    assert.equal(await first.locator('[data-draft-message]').textContent(), '已恢复本地草稿');
    assert.equal(await first.locator('[data-restore-draft]').isHidden(), true);
    const firstId = new URL(first.url()).searchParams.get('draft');
    assert.ok(firstId);
    await second.goto('http://coral.test/new?vault=default');
    await mount(second, true);
    const secondId = new URL(second.url()).searchParams.get('draft');
    assert.ok(secondId && secondId !== firstId);
    assert.equal(await second.locator('[name="title"]').inputValue(), '');
    assert.equal(await first.locator('.cm-content').textContent(), 'Legacy draft');
    const legacy = await first.evaluate(() => localStorage.getItem('coral:draft:new:default'));
    assert.equal(JSON.parse(legacy!).content, 'Legacy draft');
    assert.equal(await first.evaluate(() => localStorage.getItem('coral:migrated-draft:coral:draft:new:default')), legacy);
    await second.locator('[name="title"]').fill('Second title');
    await second.locator('.cm-content').fill('Independent second draft');
    await second.waitForFunction(() => document.querySelector('#save-status')?.textContent === '草稿已存于本机');
    first.on('dialog', dialog => dialog.accept());
    await first.reload();
    await mount(first, true);
    assert.equal(new URL(first.url()).searchParams.get('draft'), firstId);
    assert.equal(await first.locator('[data-restore-draft]').isHidden(), true);
    assert.equal(await first.locator('.cm-content').textContent(), 'Legacy draft');
    assert.equal(await first.locator('[name="title"]').inputValue(), 'Legacy title');
    assert.equal(await first.locator('[name="directory"]').inputValue(), 'old');
    assert.equal(await second.locator('.cm-content').textContent(), 'Independent second draft');
  } finally { await context.close(); }
});

test('edits made during saving remain a local draft and conflicts retain the old version with a complete download', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext({ acceptDownloads: true });
  try {
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let requestStarted: () => void = () => {};
    const started = new Promise<void>(resolve => { requestStarted = resolve; });
    let saves = 0;
    const submitted: URLSearchParams[] = [];
    await context.route('http://coral.test/**', async route => {
      const request = route.request();
      if (request.url().includes('/api/preview')) { await route.fulfill({ json: { html: 'Preview' } }); return; }
      if (request.method() === 'POST') {
        saves++;
        submitted.push(new URLSearchParams(request.postData()!));
        if (saves === 1) { requestStarted(); await held; await route.fulfill({ json: { version: 'v2', url: '/document' } }); }
        else await route.fulfill({ status: 409, json: { error: '文档已被修改，请重新打开后再保存' } });
        return;
      }
      await route.fulfill({ contentType: 'text/html', body: fixture(true) });
    });
    const page = await context.newPage();
    await page.goto('http://coral.test/edit');
    await mount(page, true);
    await page.locator('.cm-content').fill('Submitted version');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await started;
    assert.deepEqual(submitted[0].getAll('content'), ['Submitted version']);
    await page.locator('.cm-content').fill('---\ntitle: Current draft\n---\nComplete current body');
    release();
    await page.waitForFunction(() => document.querySelector('#save-status')?.textContent === '草稿已存于本机');
    assert.equal(await page.locator('[name="version"]').inputValue(), 'v2');
    const drafts = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))
      .map(key => JSON.parse(localStorage.getItem(key)!)).filter(record => record.resource === 'coral://vault/default/note.md' && record.state === 'active'));
    assert.equal(drafts.length, 1);
    const draft = drafts[0];
    assert.equal(draft.content, '---\ntitle: Current draft\n---\nComplete current body');
    assert.equal(draft.version, 'v2');
    assert.equal(draft.editor, new URL(page.url()).searchParams.get('draft'));
    assert.equal(typeof draft.writer, 'string');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#save-status')?.textContent === '保存失败');
    assert.deepEqual(submitted[1].getAll('content'), [draft.content]);
    assert.equal(await page.locator('#conflict-actions').isVisible(), true);
    assert.equal(await page.locator('[name="version"]').inputValue(), 'v2');
    const downloadEvent = page.waitForEvent('download');
    await page.locator('[data-download-draft]').click();
    const download = await downloadEvent;
    const stream = await download.createReadStream();
    let downloaded = '';
    for await (const chunk of stream) downloaded += chunk;
    assert.equal(downloaded, draft.content);
  } finally { await context.close(); }
});

test('reading preserves position and selection until an explicit update, honors navigation and reports failures', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext();
  try {
    let version = 'v1', fail = false;
    await context.route('http://coral.test/**', route => {
      if (new URL(route.request().url()).pathname === '/api/document/version') return route.fulfill({ status: fail ? 404 : 200, json: fail ? { error: '文档不存在' } : { version } });
      let html = fixture(false).replace('data-reading-version="v1"', `data-reading-version="${version}"`);
      if (version === 'v2') html = html.replace('<h2 id="second">', '<div style="height:400px">New material</div><h2 id="second">');
      return route.fulfill({ contentType: 'text/html', body: html });
    });
    const page = await context.newPage();
    await page.goto('http://coral.test/document');
    await mount(page, false);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => window.scrollTo(0, 2200));
    await page.waitForFunction(() => localStorage.getItem('coral:reading-position:coral://vault/default/note.md') !== null);
    const y = await page.evaluate(() => window.scrollY);
    await page.reload();
    await mount(page, false);
    await page.waitForFunction(expected => Math.abs(window.scrollY - expected) < 3, y);
    fail = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => !document.querySelector<HTMLElement>('[data-document-update-error]')!.hidden);
    assert.equal(await page.locator('[data-document-update-error]').textContent(), '文档不存在');
    fail = false; version = 'v2';
    let navigations = 0;
    page.on('framenavigated', () => navigations++);
    await page.evaluate(() => {
      const range = document.createRange(); range.selectNodeContents(document.querySelector('#second')!);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => !document.querySelector<HTMLElement>('[data-reading-update]')!.hidden);
    assert.equal(navigations, 0);
    assert.equal(await page.locator('article').getAttribute('data-reading-version'), 'v1');
    assert.equal(await page.evaluate(() => getSelection()!.toString()), 'Second');
    assert.equal(await page.evaluate(() => scrollY), y);
    assert.equal(await page.locator('[data-document-update-error]').isHidden(), true);
    const reload = page.waitForEvent('domcontentloaded');
    await page.locator('[data-load-update]').click();
    await reload;
    await mount(page, false);
    await page.waitForFunction(expected => Math.abs(window.scrollY - expected) < 3, y + 400);
    await page.goto('http://coral.test/document?reading=start#first');
    await mount(page, false);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(new URL(page.url()).searchParams.has('reading'), false);
    assert.equal(new URL(page.url()).hash, '#first');
    assert.ok(await page.evaluate(() => window.scrollY < 100));
  } finally { await context.close(); }
});

const readingVersions = {
  unchanged: { status: 200, json: { version: 'v1', note_version: 'n1' }, update: false, error: false },
  file: { status: 200, json: { version: 'v2', note_version: 'n1' }, update: true, error: false },
  note: { status: 200, json: { version: 'v1', note_version: 'n2' }, update: true, error: false },
  error: { status: 503, json: { error: 'Version check unavailable.' }, update: false, error: true },
} as const;
type ReadingVersionResponse = keyof typeof readingVersions;
const readingVersionTraces: ReadonlyArray<ReadonlyArray<ReadingVersionResponse>> = [
  ['unchanged', 'file', 'unchanged', 'note', 'file'],
  ['note', 'unchanged', 'error', 'file', 'file'],
  ['file', 'note', 'file', 'error', 'file'],
  ['error', 'note', 'error', 'unchanged', 'file'],
];
const readingVersionEvents = ['focus', 'pageshow', 'visibilitychange'] as const;

function readingVersionFixture(updated: boolean) {
  let html = fixture(false)
    .replace('data-document-update-error hidden', 'data-document-update-error hidden style="position:fixed;bottom:12px;left:12px"')
    .replace('data-reading-version="v1"', `data-reading-version="${updated ? 'v2' : 'v1'}" data-reading-note-version="n1"`)
    .replace('>Second</h2>', '>Second 中文😀 chapter</h2>');
  if (updated) html = html.replace('<h2 id="second">', '<div style="height:400px">Updated after explicit load.</div><h2 id="second">');
  return html;
}

async function settleReadingVersion(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function readingVersionCheckpoint(page: Page) {
  return page.evaluate(() => {
    const article = document.querySelector<HTMLElement>('article')!;
    const selected = getSelection()!;
    return {
      body: article.innerHTML,
      version: article.dataset.readingVersion,
      noteVersion: article.dataset.readingNoteVersion,
      selection: {
        text: selected.toString(),
        anchor: { parent: selected.anchorNode?.parentElement?.id, text: selected.anchorNode?.textContent, offset: selected.anchorOffset },
        focus: { parent: selected.focusNode?.parentElement?.id, text: selected.focusNode?.textContent, offset: selected.focusOffset },
        ranges: Array.from({ length: selected.rangeCount }, (_, index) => {
          const range = selected.getRangeAt(index);
          return {
            start: { parent: range.startContainer.parentElement?.id, text: range.startContainer.textContent, offset: range.startOffset },
            end: { parent: range.endContainer.parentElement?.id, text: range.endContainer.textContent, offset: range.endOffset },
          };
        }),
      },
      y: scrollY,
      headingTop: document.querySelector('#second')!.getBoundingClientRect().top,
    };
  });
}

for (const [traceIndex, trace] of readingVersionTraces.entries()) for (let eventOffset = 0; eventOffset < readingVersionEvents.length; eventOffset++) {
  const caseId = `${traceIndex + 1}-${readingVersionEvents[eventOffset]}`;
  test('generated reading version checks preserve the reader until explicit load ' + caseId, { skip: !available, timeout: 30000 }, async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
      let result: ReadingVersionResponse = 'unchanged';
      let updated = false;
      let documentLoads = 0;
      let checks = 0;
      await context.route('http://coral.test/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname;
        if (path === '/api/document/version') {
          assert.deepEqual(Array.from(url.searchParams), [['uri', 'coral://vault/default/note.md']]);
          checks++;
          const response = readingVersions[result];
          await route.fulfill({ status: response.status, json: response.json });
        } else if (path === '/document' && request.isNavigationRequest()) {
          documentLoads++;
          await route.fulfill({ contentType: 'text/html', body: readingVersionFixture(updated) });
        } else await route.fulfill({ status: 404, body: '' });
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto('http://coral.test/document');
      await mount(page, false);
      await settleReadingVersion(page);
      assert.equal(await page.evaluate(() => document.visibilityState), 'visible');
      await page.evaluate(() => {
        scrollTo(0, 2200);
        const text = document.querySelector('#second')!.firstChild!;
        const range = document.createRange();
        range.setStart(text, 7);
        range.setEnd(text, 11);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
      await settleReadingVersion(page);
      await page.waitForFunction(() => localStorage.getItem('coral:reading-position:coral://vault/default/note.md') !== null);
      const before = await readingVersionCheckpoint(page);
      assert.equal(before.selection.text, '中文😀');
      assert.ok(before.y > 2000);
      let navigations = 0;
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
      for (const [step, outcome] of trace.entries()) {
        result = outcome;
        const event = readingVersionEvents[(step + eventOffset) % readingVersionEvents.length];
        const expected = readingVersions[outcome];
        const checksBefore = checks;
        const received = page.waitForResponse(response => new URL(response.url()).pathname === '/api/document/version');
        await page.evaluate(name => {
          if (name === 'visibilitychange') document.dispatchEvent(new Event(name));
          else if (name === 'pageshow') window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
          else window.dispatchEvent(new Event(name));
        }, event);
        const response = await received;
        assert.equal(response.status(), expected.status, `${caseId}: ${step} ${outcome} status`);
        await response.finished();
        await settleReadingVersion(page);
        await page.waitForFunction(({ update, error }) =>
          document.querySelector<HTMLElement>('[data-reading-update]')!.hidden === !update
          && document.querySelector<HTMLElement>('[data-document-update-error]')!.hidden === !error,
        { update: expected.update, error: expected.error });
        assert.equal(checks, checksBefore + 1, `${caseId}: ${step} ${event} request`);
        assert.deepEqual(await readingVersionCheckpoint(page), before, `${caseId}: ${step} ${event} ${outcome} preserves reading`);
        assert.equal(navigations, 0, `${caseId}: ${step} must not reload`);
        assert.equal(documentLoads, 1, `${caseId}: ${step} must not request a new document`);
        if (outcome === 'error') assert.equal(await page.locator('[data-document-update-error]').textContent(), 'Version check unavailable.');
        assert.deepEqual(errors, []);
      }
      updated = true;
      const loaded = page.waitForEvent('domcontentloaded');
      await page.locator('[data-load-update]').click();
      await loaded;
      await mount(page, false);
      await settleReadingVersion(page);
      await page.waitForFunction(y => Math.abs(scrollY - (y + 400)) < 3, before.y);
      const after = await readingVersionCheckpoint(page);
      assert.equal(after.version, 'v2');
      assert.equal(after.noteVersion, 'n1');
      assert.ok(after.body.includes('Updated after explicit load.'));
      assert.ok(Math.abs(after.headingTop - before.headingTop) < 3);
      assert.equal(navigations, 1);
      assert.equal(documentLoads, 2);
      assert.equal(await page.locator('[data-reading-update]').isHidden(), true);
      assert.equal(await page.locator('[data-document-update-error]').isHidden(), true);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

const tocFixture = () => `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0}.topbar{height:40px;position:sticky;top:0;background:white}
  details{position:fixed;top:50px;left:0;width:210px}.article-toc-scroll{height:120px;overflow:auto}
  nav a{display:block;height:28px}article{margin-left:230px;padding-top:40px}h2{margin:0;height:40px;scroll-margin-top:56px}
  section{height:300px}section:last-child{height:100px}
  </style></head><body><header class="topbar"></header><details open><summary>文章目录</summary>
  <nav class="article-toc-scroll" data-article-toc>${Array.from({ length: 24 }, (_, i) => `<a href="#${encodeURIComponent('章节-' + i)}">章节 ${i}</a>`).join('')}<a href="#%ZZ">无效目标</a></nav></details>
  <article data-reading-document="coral://vault/default/toc.md" data-reading-directory="coral://vault/default/">${Array.from({ length: 24 }, (_, i) => `<section><h2 id="章节-${i}">章节 ${i}</h2>正文 ${i}</section>`).join('')}</article></body></html>`;

test('article TOC follows restored reading positions and scrolls its own container without moving the article', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    await context.route('http://coral.test/**', route => route.fulfill({ contentType: 'text/html', body: tocFixture() }));
    const page = await context.newPage();
    await page.goto('http://coral.test/document?return_to=%2Fsearch%3Fq%3Dtoc');
    await page.evaluate(() => localStorage.setItem('coral:reading-position:coral://vault/default/toc.md', JSON.stringify({ heading: '章节-16', offset: 0, y: 0 })));
    await mount(page, false);
    const active = page.locator('[data-article-toc] [aria-current="location"]');
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 16');
    const restoredY = await page.evaluate(() => scrollY);
    assert.ok(restoredY > 4000);
    assert.equal(await active.count(), 1);
    assert.equal(await active.evaluate(link => {
      const viewport = link.parentElement!.getBoundingClientRect(), item = link.getBoundingClientRect();
      return item.top >= viewport.top && item.bottom <= viewport.bottom;
    }), true);
    assert.equal(await page.evaluate(() => scrollY), restoredY);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 0');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 23');
    const bottomY = await page.evaluate(() => scrollY);
    assert.ok(await page.locator('[data-article-toc]').evaluate(nav => nav.scrollTop > 0));
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await page.evaluate(() => scrollY), bottomY);

    const chapter = (number: number) => page.getByRole('link', { name: '章节 ' + number, exact: true });
    for (const number of [8, 18]) {
      await chapter(number).focus();
      await chapter(number).press('Enter');
      await page.waitForFunction(number => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 ' + number, number);
      assert.equal(decodeURIComponent(new URL(page.url()).hash), '#章节-' + number);
      assert.equal(new URL(page.url()).searchParams.get('return_to'), '/search?q=toc');
    }
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 8');
    await page.goForward();
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 18');
    await page.setViewportSize({ width: 1280, height: 600 });
    assert.equal(await active.textContent(), '章节 18');
  } finally { await context.close(); }
});

test('article TOC honors explicit hashes and works when reading storage is unavailable', { skip: !available, timeout: 30000 }, async () => {
  const context = await browser.newContext();
  try {
    await context.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage disabled'); } }));
    await context.route('http://coral.test/**', route => route.fulfill({ contentType: 'text/html', body: tocFixture() }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://coral.test/document?reading=start#' + encodeURIComponent('章节-12'));
    await mount(page, false);
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 12');
    assert.equal(new URL(page.url()).searchParams.has('reading'), false);
    assert.equal(decodeURIComponent(new URL(page.url()).hash), '#章节-12');
    await page.getByRole('link', { name: '章节 3', exact: true }).focus();
    await page.getByRole('link', { name: '章节 3', exact: true }).press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-article-toc] [aria-current]')?.textContent === '章节 3');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
