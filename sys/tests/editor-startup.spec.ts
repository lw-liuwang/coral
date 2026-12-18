import { test as base, expect, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { editorContent } from './editor-content.js';

declare global {
  interface Window {
    startupEngine: { ready: boolean; imports: string[]; conversions: string[]; returnedHTML: boolean[] };
    startupAfterImport?: () => void;
    startupCopied?: string[];
    startupHandoff?: {
      mode: string | undefined; pressed: (string | null)[]; text: string;
      anchor: number | null; focus: number | null; focused: boolean; source: string;
    };
  }
}

const test = base.extend<{ applicationUrl: string }>({
  applicationUrl: async ({}, use) => {
    const temporaryRoot = resolve(process.env.CORAL_TEST_TMP ?? '../tmp');
    mkdirSync(temporaryRoot, { recursive: true });
    const directory = mkdtempSync(join(temporaryRoot, 'coral-editor-startup-'));
    const config = join(directory, 'config.yaml');
    writeFileSync(config, JSON.stringify({ data_dir: directory }));
    const child = spawn(resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral'), ['--config', config, '--listen', '127.0.0.1:0'], {
      env: { ...process.env, CORAL_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    let output = '';
    try {
      const applicationUrl = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Rust server startup timed out: ' + output)), 15000);
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Rust server exited ${code}: ${output}`)); });
        child.stderr.on('data', data => { output += data.toString(); });
        child.stdout.on('data', data => {
          output += data.toString();
          const match = /coral: (http:\/\/[^\s]+)/.exec(output);
          if (match) { clearTimeout(timeout); resolve(match[1]); }
        });
      });
      await use(applicationUrl);
    } finally {
      child.kill();
      await exited;
      rmSync(directory, { recursive: true, force: true });
    }
  },
});

async function createNote(page: Page, applicationUrl: string, title: string, content: string) {
  const response = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title, content }, headers: { Accept: 'application/json' },
  });
  expect(response.ok()).toBeTruthy();
  const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
  const downloadUrl = applicationUrl + '/download?' + new URLSearchParams({ uri });
  const downloaded = await page.request.get(downloadUrl);
  expect(downloaded.ok()).toBeTruthy();
  return { uri, downloadUrl, original: await downloaded.text() };
}

async function openVditorPending(page: Page, applicationUrl: string, title: string, content: string,
  resource = '**/static/vditor/index.js') {
  const note = await createNote(page, applicationUrl, title, content);
  await page.route('**/static/vditor/index.js', route => route.fulfill({ contentType: 'text/javascript', body: `
    import Vditor from '/static/vditor/index.js?startup-engine';
    export default class extends Vditor {
      constructor(...args) {
        super(...args);
        const probe = window.startupEngine = { ready: false, imports: [], conversions: [], returnedHTML: [] };
        this.ready = this.ready.then(() => {
          const convert = this.vditor.lute.Md2VditorIRDOM;
          this.vditor.lute.Md2VditorIRDOM = markdown => {
            probe.conversions.push(markdown);
            return convert.call(this.vditor.lute, markdown);
          };
          const setValue = this.setValue;
          this.setValue = (markdown, clearStack) => {
            probe.imports.push(markdown);
            const result = setValue.call(this, markdown, clearStack);
            probe.returnedHTML.push(typeof result === 'string');
            const afterImport = window.startupAfterImport;
            window.startupAfterImport = undefined;
            afterImport?.();
            return result;
          };
          probe.ready = true;
        });
      }
    }` }));
  let release!: () => void;
  let observed!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { observed = resolve; });
  await page.route(resource, async route => {
    observed();
    await gate;
    await route.fallback();
  });
  try {
    const editorLoaded = page.waitForResponse(response => /\/chunks\/editor-[^/]+\.js$/.test(response.url()));
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: note.uri }), { waitUntil: 'domcontentloaded' });
    await requested;
    await editorLoaded;
    await expect(page.locator('[data-editor-command="bold"]')).toBeEnabled();
    await expect(page.locator('textarea#editor')).toBeVisible();
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    return { ...note, release };
  } catch (error) {
    release();
    throw error;
  }
}

async function releaseLive(page: Page, release: () => void) {
  release();
  await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
  await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
  await expect(page.locator('#live-markdown-editor [contenteditable="true"]')).toBeVisible();
  await expect(page.locator('.cm-editor, button[data-mode], .writing-modes')).toHaveCount(0);
}

async function activeDraft(page: Page, uri: string) {
  return page.evaluate(uri => {
    const editor = new URL(location.href).searchParams.get('draft');
    return Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))
      .map(key => JSON.parse(localStorage.getItem(key)!))
      .filter(record => record.format === 2 && record.resource === uri && record.editor === editor
        && record.state === 'active' && localStorage.getItem('coral:draft-resolved:' + record.id) !== '1')
      .sort((left, right) => right.updated - left.updated)
      .map(record => ({ content: record.content as string, version: record.version as string }))[0] ?? null;
  }, uri);
}

for (const [command, content, selector] of [
  ['bold', 'Before **Alpha 中文😀 Omega** after', '[data-type="strong"]'],
  ['italic', 'Before *Alpha 中文😀 Omega* after', '[data-type="em"]'],
  ['link', 'Before [Alpha 中文😀 Omega](https://example.invalid/manual) after', '[data-type="a"]'],
  ['code', '```js\nAlpha 中文😀 Omega\n```', '[data-type="code-block"]'],
]) for (const direction of ['forward', 'backward', 'caret']) {
  test(`ready toolbar matches early ${command} ${direction} selection`, async ({ page, applicationUrl }) => {
    const pending = await openVditorPending(page, applicationUrl, 'Ready format ' + command + ' ' + direction, content);
    const payload = 'Alpha 中文😀 Omega';
    const from = payload.indexOf('中文😀');
    const to = from + '中文😀'.length;
    const anchor = direction === 'forward' ? from : to;
    const focus = direction === 'backward' ? from : to;
    try {
      await page.locator('textarea#editor').evaluate((field, { payload, anchor, focus, direction }) => {
        const start = field.value.indexOf(payload);
        field.focus();
        field.setSelectionRange(start + Math.min(anchor, focus), start + Math.max(anchor, focus),
          direction === 'backward' ? 'backward' : 'forward');
      }, { payload, anchor, focus, direction });
      expect(await page.locator('textarea#editor').evaluate(field => ({
        anchor: field.selectionDirection === 'backward' ? field.selectionEnd : field.selectionStart,
        focus: field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd,
      }))).toEqual({ anchor: pending.original.indexOf(payload) + anchor, focus: pending.original.indexOf(payload) + focus });
      await page.evaluate(({ payload, selector }) => {
        const surface = document.querySelector<HTMLElement>('.writing-surface')!;
        const observer = new MutationObserver(() => {
          if (surface.dataset.editorReady !== 'true') return;
          observer.disconnect();
          const live = surface.querySelector<HTMLElement>('#live-markdown-editor [contenteditable="true"]')!;
          const selection = getSelection();
          const point = (node: Node | null | undefined, offset: number | undefined) => {
            if (!(node instanceof Text) || !live.contains(node) || node.parentElement?.closest('.vditor-ir__preview')
              || !node.parentElement?.closest(selector)) return null;
            const start = node.data.indexOf(payload);
            return start < 0 ? null : offset! - start;
          };
          window.startupHandoff = {
            mode: surface.dataset.mode,
            pressed: ['bold', 'italic', 'link', 'code'].map(command => surface.querySelector(`[data-editor-command="${command}"]`)!.getAttribute('aria-pressed')),
            text: selection?.toString() ?? '',
            anchor: point(selection?.anchorNode, selection?.anchorOffset),
            focus: point(selection?.focusNode, selection?.focusOffset),
            focused: document.activeElement === live,
            source: new FormData(surface.closest('form')!).get('content') as string,
          };
        });
        observer.observe(surface, { attributes: true, attributeFilter: ['data-editor-ready'] });
      }, { payload, selector });
      await releaseLive(page, pending.release);
      expect(await page.evaluate(() => window.startupHandoff)).toEqual({
        mode: 'live', pressed: ['bold', 'italic', 'link', 'code'].map(value => String(value === command)),
        text: direction === 'caret' ? '' : '中文😀', anchor, focus, focused: true, source: pending.original,
      });
      await expect.poll(() => editorContent(page)).toBe(pending.original);
      await expect(page.locator('#save-status')).toHaveText('未修改');
    } finally {
      pending.release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

for (const [kind, content] of Object.entries({
  plain: 'Plain 中文😀\n\nTail',
  rich: '## Heading\n\n**Marked** and *italic* with `inline code`.\n\nTail',
  code: '```js\nconst value = 1;\n```',
  wiki: 'Before [[Missing note|Label]] after\n\nTail',
  math: 'Before \\(x + y\\) after\n\nTail',
  html: '<div>Safe HTML</div>',
  image: '![image](missing-image.png)\n\nTail',
  reference: '![image][picture]\n\n[picture]: missing-image.png "Title"\n\nTail',
})) {
  test(`untouched ${kind} startup preserves exact source through history edits drafts and save`, async ({ page, applicationUrl }) => {
    const pending = await openVditorPending(page, applicationUrl, 'Untouched ' + kind, content);
    const save = page.getByRole('button', { name: '保存', exact: true });
    try {
      await save.focus();
      await releaseLive(page, pending.release);
      await expect(save).toBeFocused();
      await expect(page.locator('#save-status')).toHaveText('未修改');
      await expect.poll(() => editorContent(page)).toBe(pending.original);
      await expect(page.locator('#save-status')).toHaveText('未修改');
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(pending.original);
      await expect(page.locator('#save-status')).toHaveText('未修改');
      if (kind === 'code') {
        await page.evaluate(() => {
          window.startupCopied = [];
          document.execCommand = command => {
            if (command === 'copy') {
              const textarea = document.activeElement as HTMLTextAreaElement;
              window.startupCopied!.push(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd));
            }
            return true;
          };
        });
        await page.locator('#live-markdown-editor pre.vditor-ir__preview').hover();
        await page.locator('#live-markdown-editor .vditor-copy__button').click();
        expect(await page.evaluate(() => window.startupCopied)).toEqual(['const value = 1;']);
      }
      const live = page.locator('#live-markdown-editor [contenteditable="true"]').first();
      expect(pending.original.endsWith(content)).toBe(true);
      let typed: string;
      if (kind === 'code') {
        await live.locator('pre.vditor-ir__preview').click();
        await page.keyboard.press('End');
        await page.keyboard.insertText(' // Changed 中文😀');
        typed = pending.original.replace('const value = 1;', 'const value = 1; // Changed 中文😀');
      } else {
        await live.locator(':scope > p').last().click();
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.insertText('Replacement 中文😀');
        typed = pending.original.slice(0, -content.length) + 'Replacement 中文😀';
      }
      await expect.poll(() => editorContent(page)).toBe(typed);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(pending.original);
      await expect(page.locator('#save-status')).toHaveText('未修改');
      await page.getByRole('button', { name: '重做', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(typed);
      await expect.poll(async () => (await activeDraft(page, pending.uri))?.content).toBe(typed);
      await save.click();
      await expect(page.locator('#save-status')).toHaveText('已保存');
      expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(typed, 'utf8'));
    } finally {
      pending.release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

for (const resource of ['**/static/vditor/index.js', '**/static/vditor/dist/js/lute/lute.min.js']) {
  for (const [seed, body] of ['Plain 中文😀', '**Marked** and `code`', '| A | B |\n| --- | --- |\n| 中 | 😀 |'].entries()) {
    test(`first real import uses current input after ${resource.endsWith('index.js') ? 'module' : 'Lute'} loading, seed ${seed}`, async ({ page, applicationUrl }) => {
      const content = `## Body ${seed}\n\n${body}\n\nTail`;
      const pending = await openVditorPending(page, applicationUrl, 'Latest startup ' + seed, content, resource);
      const textarea = page.locator('textarea#editor');
      const inserted = ' EARLY' + seed;
      try {
        await textarea.press('ControlOrMeta+End');
        await page.keyboard.insertText(inserted);
        const typed = pending.original + inserted;
        await expect.poll(() => editorContent(page)).toBe(typed);
        await releaseLive(page, pending.release);
        expect(await page.evaluate(() => window.startupEngine.imports)).toEqual([content + inserted]);
        const probe = await page.evaluate(() => window.startupEngine);
        expect(probe.returnedHTML).toEqual([true]);
        expect(probe.conversions).toHaveLength(2);
        await expect.poll(() => editorContent(page)).toBe(typed);
        await page.getByRole('button', { name: '撤销', exact: true }).click();
        await expect.poll(() => editorContent(page)).toBe(pending.original);
        await page.getByRole('button', { name: '重做', exact: true }).click();
        await expect.poll(() => editorContent(page)).toBe(typed);
        await page.getByRole('button', { name: '保存', exact: true }).click();
        await expect(page.locator('#save-status')).toHaveText('已保存');
        expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(typed, 'utf8'));
      } finally {
        pending.release();
        await page.unrouteAll({ behavior: 'wait' });
      }
    });
  }
}

test('input after the initial source read is imported before live handoff', async ({ page, applicationUrl }) => {
  const content = 'Before\n\nTail';
  const pending = await openVditorPending(page, applicationUrl, 'Late startup input', content);
  const textarea = page.locator('textarea#editor');
  try {
    await textarea.press('ControlOrMeta+End');
    await page.keyboard.insertText(' EARLY');
    await page.evaluate(() => {
      window.startupAfterImport = () => {
        const textarea = document.querySelector<HTMLTextAreaElement>('textarea#editor')!;
        textarea.value += ' LATE';
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: ' LATE' }));
      };
    });
    await releaseLive(page, pending.release);
    const typed = pending.original + ' EARLY LATE';
    expect(await page.evaluate(() => window.startupEngine.imports)).toEqual([content + ' EARLY', content + ' EARLY LATE']);
    expect(await page.evaluate(() => window.startupEngine.returnedHTML)).toEqual([true, true]);
    expect(await page.evaluate(() => window.startupEngine.conversions)).toHaveLength(3);
    await expect.poll(() => editorContent(page)).toBe(typed);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(pending.original + ' EARLY');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(typed);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(typed, 'utf8'));
  } finally {
    pending.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

for (const replace of [false, true]) {
  test(`pending native ${replace ? 'selected replacement' : 'append'} composition survives engine release as one history step`, async ({ page, applicationUrl }) => {
    const time = Date.now();
    await page.clock.setFixedTime(new Date(time));
    const pending = await openVditorPending(page, applicationUrl, 'Startup composition ' + replace, 'Before\n\nTail');
    const textarea = page.locator('textarea#editor');
    const session = await page.context().newCDPSession(page);
    try {
      await textarea.press('ControlOrMeta+End');
      if (replace) {
        await textarea.evaluate(element => element.setSelectionRange(element.value.indexOf('Before\n\nTail'), element.value.length, 'backward'));
        expect(await textarea.evaluate(element => element.value.slice(element.selectionStart, element.selectionEnd))).toBe('Before\n\nTail');
      }
      const source = await textarea.elementHandle();
      await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      await expect(textarea).toHaveValue(replace ? pending.original.replace('Before\n\nTail', '中') : pending.original + '中');
      pending.release();
      const live = page.locator('#live-markdown-editor [contenteditable="true"]');
      await expect.poll(() => page.evaluate(() => window.startupEngine?.ready)).toBe(true);
      expect(await page.evaluate(() => window.startupEngine.imports)).toEqual([]);
      await expect(live).toBeHidden();
      expect(await source!.evaluate(element => element.isConnected)).toBeTruthy();
      await expect(textarea).toBeVisible();
      await expect(textarea).toBeFocused();
      await expect(page.locator('.cm-editor')).toHaveCount(0);
      await expect(page.locator('.writing-surface')).not.toHaveAttribute('data-editor-ready', 'true');
      await page.clock.setFixedTime(new Date(time + 60000));
      await session.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
      await expect(textarea).toHaveValue(replace ? pending.original.replace('Before\n\nTail', '中文') : pending.original + '中文');
      await session.send('Input.insertText', { text: '中文' });
      await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
      await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
      await expect(live).toBeVisible();
      await expect(live).toBeFocused();
      await expect(page.locator('.cm-editor, button[data-mode], .writing-modes')).toHaveCount(0);
      const typed = replace ? pending.original.replace('Before\n\nTail', '中文') : pending.original + '中文';
      await expect.poll(() => editorContent(page)).toBe(typed);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(pending.original);
      await page.getByRole('button', { name: '重做', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(typed);
      await page.keyboard.insertText('x');
      await expect.poll(() => editorContent(page)).toBe(typed + 'x');
      await live.press('ControlOrMeta+z');
      await expect.poll(() => editorContent(page)).toBe(typed);
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator('#save-status')).toHaveText('已保存');
      expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(typed, 'utf8'));
    } finally {
      pending.release();
      await session.detach();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

test('pending save acknowledgement keeps later input dirty through live handoff', async ({ page, applicationUrl }) => {
  const pending = await openVditorPending(page, applicationUrl, 'Startup save', 'Before\n\nTail');
  const textarea = page.locator('textarea#editor');
  const submitted = pending.original + 'A';
  let releaseSave!: () => void;
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
  let committed!: (version: string) => void;
  let rejectCommit!: (reason: unknown) => void;
  const committedVersion = new Promise<string>((resolve, reject) => { committed = resolve; rejectCommit = reject; });
  let held = false;
  await page.route('**/edit', async route => {
    if (route.request().method() !== 'POST' || held) { await route.continue(); return; }
    held = true;
    try {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      committed((await response.json()).version);
      await saveGate;
      await route.fulfill({ response });
    } catch (error) { rejectCommit(error); throw error; }
  });
  try {
    await textarea.press('ControlOrMeta+End');
    await page.keyboard.insertText('A');
    await expect.poll(() => editorContent(page)).toBe(submitted);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('正在保存…');
    const version = await committedVersion;
    await textarea.press('ControlOrMeta+End');
    await page.keyboard.insertText('B');
    const later = submitted + 'B';
    await expect.poll(() => editorContent(page)).toBe(later);
    await expect.poll(async () => (await activeDraft(page, pending.uri))?.content).toBe(later);
    await releaseLive(page, pending.release);
    await expect.poll(() => editorContent(page)).toBe(later);
    await expect(page.locator('#save-status')).toHaveText('正在保存…');
    releaseSave();
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    await expect.poll(() => activeDraft(page, pending.uri)).toEqual({ content: later, version });
    await expect.poll(() => editorContent(page)).toBe(later);
    expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(submitted, 'utf8'));
    await expect(page.locator('[name="version"]')).toHaveValue(version);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(submitted);
    await expect(page.locator('#save-status')).toHaveText('未修改');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(later);
    await expect.poll(() => activeDraft(page, pending.uri)).toEqual({ content: later, version });
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(later, 'utf8'));
  } finally {
    pending.release();
    releaseSave();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('pending draft reload keeps CRLF source exact until a real edit', async ({ page, applicationUrl }) => {
  await page.clock.setFixedTime(new Date());
  const pending = await openVditorPending(page, applicationUrl, 'Startup CRLF', 'Before\n\nTail');
  const textarea = page.locator('textarea#editor');
  let releaseReload = () => {};
  try {
    await textarea.press('ControlOrMeta+End');
    await page.keyboard.insertText('A');
    await expect.poll(async () => (await activeDraft(page, pending.uri))?.content).toBe(pending.original + 'A');
    await releaseLive(page, pending.release);
    const draft = (pending.original + 'A').replace(/\n/g, '\r\n');
    await page.addInitScript(({ uri, draft }) => {
      for (const key of Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))) {
        const record = JSON.parse(localStorage.getItem(key)!);
        if (record.resource === uri && record.state === 'active') localStorage.setItem(key, JSON.stringify({ ...record, content: draft }));
      }
    }, { uri: pending.uri, draft });
    await page.unroute('**/static/vditor/index.js');
    let observedReload!: () => void;
    const reloadGate = new Promise<void>(resolve => { releaseReload = resolve; });
    const requestedReload = new Promise<void>(resolve => { observedReload = resolve; });
    await page.route('**/static/vditor/index.js', async route => {
      observedReload();
      await reloadGate;
      await route.continue();
    });
    page.once('dialog', dialog => dialog.accept());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await requestedReload;
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue(pending.original + 'A');
    await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
    await expect.poll(() => editorContent(page)).toBe(draft);
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    await textarea.press('ControlOrMeta+End');
    await textarea.dispatchEvent('compositionstart', { data: '' });
    await textarea.dispatchEvent('compositionend', { data: '' });
    await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    await expect.poll(() => editorContent(page)).toBe(draft);
    await page.keyboard.insertText('中');
    const edited = pending.original + 'A中';
    await expect.poll(() => editorContent(page)).toBe(edited);
    await textarea.press('ControlOrMeta+z');
    await expect.poll(() => editorContent(page)).toBe(draft);
    await textarea.press('ControlOrMeta+Shift+Z');
    await expect.poll(() => editorContent(page)).toBe(edited);
    await releaseLive(page, releaseReload);
    await expect.poll(() => editorContent(page)).toBe(edited);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(edited, 'utf8'));
  } finally {
    pending.release();
    releaseReload();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

for (const resource of ['**/static/vditor/index.js', '**/static/vditor/index.css']) {
  test(`Vditor ${resource.endsWith('.css') ? 'CSS' : 'JavaScript'} failure keeps source history and save`, async ({ page, applicationUrl }) => {
    const pending = await createNote(page, applicationUrl, 'Startup failure', 'Before\n\nTail');
    await page.route(resource, route => route.abort('failed'));
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: pending.uri }));
    await expect(page.locator('.cm-content')).toBeVisible();
    await expect(page.locator('#save-status')).toHaveText('实时编辑暂不可用，仍可书写和保存');
    const editor = page.locator('.cm-content');
    await editor.press('ControlOrMeta+End');
    await page.keyboard.insertText('A');
    await expect.poll(() => editorContent(page)).toBe(pending.original + 'A');
    await editor.press('ControlOrMeta+z');
    await expect.poll(() => editorContent(page)).toBe(pending.original);
    await editor.press('ControlOrMeta+Shift+Z');
    await expect.poll(() => editorContent(page)).toBe(pending.original + 'A');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(pending.original + 'A', 'utf8'));
    await page.unrouteAll({ behavior: 'wait' });
  });
}

test('editor module failure leaves native textarea submit path usable', async ({ page, applicationUrl }) => {
  const pending = await createNote(page, applicationUrl, 'Startup module failure', 'Tail');
  await page.route('**/chunks/editor-*.js', route => route.abort('failed'));
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: pending.uri }));
  const textarea = page.locator('textarea#editor');
  await expect(textarea).toBeVisible();
  await expect(page.locator('#save-status')).toHaveText('增强编辑暂不可用，仍可书写和保存');
  await expect(page.locator('.cm-editor')).toHaveCount(0);
  await textarea.fill(pending.original + 'A');
  await expect.poll(() => editorContent(page)).toBe(pending.original + 'A');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page).toHaveURL(/\/document\?uri=/);
  expect(await (await page.request.get(pending.downloadUrl)).body()).toEqual(Buffer.from(pending.original + 'A', 'utf8'));
  await page.unrouteAll({ behavior: 'wait' });
});
