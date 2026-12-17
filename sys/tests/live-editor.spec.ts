import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { editorContent } from './editor-content.js';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

interface LiveInputWork {
  modelReads: number;
  rawReads: number;
  modelSourceReads: number;
  canonicalReads: number;
  markdownReads: number;
  transactions: number;
  changedTransactions: number;
  trustedInputs: string[];
}

declare global {
  interface Window {
    liveSourceMemo: {
      retain(): { markdown: string; version: number };
      deliver(): { canonicalReads: number; dispatches: number; documentChanged: boolean };
      setMarkdown(markdown: string): void;
      replaceCanonical(markdown: string): void;
      filterNextDisplay(): void;
      filterNextInput(): void;
      document(): string;
      snapshot(): { html: string; selection: unknown; expectedSelection: unknown; actualHTML: string; actualSelection: unknown };
    };
    liveInputWork: { start(): void; snapshot(): LiveInputWork; stop(): LiveInputWork };
    observeLiveInput(receive: (capture: unknown, userEvent: string) => void, capture: unknown, userEvent: string): void;
    recordLiveInput(inputType: string): void;
  }
}

let sourceMemoModule: Promise<string> | undefined;
async function probeSourceMemo(page: Page) {
  sourceMemoModule ??= build({
    stdin: { resolveDir: resolve('src'), contents: `
      import { Text, Transaction, StateEffect, EditorState } from '@codemirror/state';
      import { EditorView } from '@codemirror/view';
      import { liveSnapshot } from './editor-history.ts';
      import { IRDocument } from './vditor-document.ts';
      export { mountEditor } from './editor.ts';
      const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor'));
      let held;
      const versions = new Map();
      const rawSources = new WeakSet();
      const modelSources = new WeakSet();
      const canonicalSources = new WeakSet();
      let measuring = false, captureWindows = 0;
      const emptyWork = () => ({ modelReads: 0, rawReads: 0, modelSourceReads: 0, canonicalReads: 0,
        markdownReads: 0, transactions: 0, changedTransactions: 0, trustedInputs: [] });
      let work = emptyWork(), stringifications = [];
      const stringify = Text.prototype.toString;
      Text.prototype.toString = function() {
        if (measuring && captureWindows) {
          stringifications.push(this);
          if (this === view()?.state.doc) canonicalSources.add(this);
        }
        return stringify.call(this);
      };
      const readDocument = IRDocument.prototype.read;
      IRDocument.prototype.read = function() {
        if (measuring) {
          work.modelReads++;
          captureWindows++;
          queueMicrotask(() => { captureWindows--; });
          if (view()) canonicalSources.add(view().state.doc);
        }
        const update = readDocument.call(this);
        if (update) {
          rawSources.add(update.state.rawSource);
          for (const source of [update.state.rawSource, update.state.source?.filtered, update.state.source?.normalized]) {
            if (source) modelSources.add(source);
          }
        }
        return update;
      };
      window.liveInputWork = {
        start() { work = emptyWork(); stringifications = []; measuring = true; },
        snapshot() { return { ...work, trustedInputs: [...work.trustedInputs],
          rawReads: stringifications.filter(source => rawSources.has(source)).length,
          modelSourceReads: stringifications.filter(source => modelSources.has(source)).length,
          canonicalReads: stringifications.filter(source => canonicalSources.has(source)).length }; },
        stop() { measuring = false; return this.snapshot(); },
      };
      window.recordLiveInput = inputType => { if (measuring) work.trustedInputs.push(inputType); };
      window.observeLiveInput = (receive, capture, userEvent) => {
        if (!measuring) return receive(capture, userEvent);
        const before = view().state.doc;
        canonicalSources.add(before);
        if (capture.source) canonicalSources.add(capture.source.document);
        const observed = new Proxy(capture, { get(target, property, receiver) {
          if (property === 'markdown') work.markdownReads++;
          return Reflect.get(target, property, receiver);
        } });
        try { return receive(observed, userEvent); }
        finally {
          work.transactions++;
          const after = view().state.doc;
          canonicalSources.add(after);
          if (after !== before) work.changedTransactions++;
        }
      };
      window.liveSourceMemo = {
        retain() {
          held = window.liveSourceMemoAdapter.captureInput();
          if (held.sourceVersion && !versions.has(held.sourceVersion)) versions.set(held.sourceVersion, versions.size + 1);
          return { markdown: held.markdown, version: versions.get(held.sourceVersion) ?? 0 };
        },
        deliver() {
          const editor = view();
          const document = editor.state.doc;
          const stringify = Text.prototype.toString;
          const dispatch = editor.dispatch;
          let canonicalReads = 0, dispatches = 0;
          Text.prototype.toString = function() { if (this === document) canonicalReads++; return stringify.call(this); };
          editor.dispatch = function(...specs) { dispatches++; return dispatch.apply(this, specs); };
          try {
            window.liveSourceMemoReceive(held, 'input');
            return { canonicalReads, dispatches, documentChanged: editor.state.doc !== document };
          } finally { Text.prototype.toString = stringify; editor.dispatch = dispatch; }
        },
        setMarkdown(markdown) { window.liveSourceMemoAdapter.setMarkdown(markdown); },
        replaceCanonical(markdown) {
          const editor = view();
          editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: markdown },
            annotations: Transaction.addToHistory.of(false) });
        },
        filterNextDisplay() {
          let armed = true;
          view().dispatch({ effects: StateEffect.appendConfig.of(EditorState.transactionFilter.of(transaction => {
            if (!armed || transaction.docChanged) return transaction;
            armed = false;
            return [transaction, { changes: { from: 0, insert: 'FILTER' }, sequential: true }];
          })) });
        },
        filterNextInput() {
          let armed = true;
          view().dispatch({ effects: StateEffect.appendConfig.of(EditorState.transactionFilter.of(transaction => {
            if (!armed || !transaction.docChanged) return transaction;
            armed = false;
            return [transaction, { changes: { from: 0, insert: 'FILTER' }, sequential: true }];
          })) });
        },
        document() { return view().state.doc.toString(); },
        snapshot() {
          const snapshot = view().state.field(liveSnapshot);
          const actual = window.liveSourceMemoAdapter.capture();
          return { html: snapshot?.html, selection: snapshot?.selection, expectedSelection: held.selection,
            actualHTML: actual.html, actualSelection: actual.selection };
        },
      };`,
    },
    bundle: true, format: 'esm', write: false,
    plugins: [{ name: 'observe-live-source', setup(builder) {
      builder.onLoad({ filter: /[/\\]vditor-editor\.ts$/ }, async args => ({
        contents: (await readFile(args.path, 'utf8')).replace('export async function mountVditorEditor(', 'async function mountVditorEditorActual(') + `
          export async function mountVditorEditor(host, options) {
            const receive = options.onTransaction;
            options.onTransaction = (capture, userEvent) => window.observeLiveInput(receive, capture, userEvent);
            window.liveSourceMemoReceive = options.onTransaction;
            const editor = await mountVditorEditorActual(host, options);
            window.liveSourceMemoAdapter = editor;
            editor.element.addEventListener('input', event => {
              if (event.isTrusted) window.recordLiveInput(event.inputType);
            }, true);
            return editor;
          }`,
        loader: 'ts', resolveDir: resolve('src'),
      }));
    } }],
  }).then(result => result.outputFiles[0].text);
  const contents = await sourceMemoModule;
  await page.route('**/chunks/editor-*.js', route => route.fulfill({ contentType: 'text/javascript', body: contents }));
}

const test = base.extend<{ applicationUrl: string }>({
  applicationUrl: async ({}, use) => {
    const temporaryRoot = resolve(process.env.CORAL_TEST_TMP ?? '../tmp');
    mkdirSync(temporaryRoot, { recursive: true });
    const directory = mkdtempSync(join(temporaryRoot, 'coral-live-editor-'));
    const config = join(directory, 'config.yaml');
    writeFileSync(config, JSON.stringify({ data_dir: directory }));
    const child = spawn(resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral'), ['--config', config, '--listen', '127.0.0.1:0'], {
      env: { ...process.env, CORAL_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    let output = '';
    try {
      const url = await new Promise<string>((resolve, reject) => {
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
      const assets = join(directory, 'obsdian/default/assets');
      mkdirSync(assets, { recursive: true });
      writeFileSync(join(assets, 'pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S8AAAAASUVORK5CYII=', 'base64'));
      await use(url);
    } finally {
      child.kill();
      await exited;
      rmSync(directory, { recursive: true, force: true });
    }
  },
});

async function openEditor(page: Page, applicationUrl: string, source: string) {
  const response = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title: 'Live editor note', content: source }, headers: { Accept: 'application/json' },
  });
  expect(response.ok()).toBeTruthy();
  const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
  const original = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
  return { uri, original };
}

async function saveAndRead(page: Page, applicationUrl: string, uri: string) {
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  return (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
}

const liveEditor = (page: Page) => page.locator('#live-markdown-editor [contenteditable="true"]');
const tailLine = (page: Page) => page.locator('#live-markdown-editor [contenteditable="true"] p:visible, .cm-content:visible .cm-line').filter({ hasText: 'Tail marker' });

for (const count of [8, 64]) {
  test(`generated plain input keeps ${count} unchanged headings outside recapture`, async ({ page, applicationUrl }) => {
    const labels = ['Repeated', '重复标题', 'Emoji 😀'];
    const paragraphs = Array.from({ length: count }, (_, index) => `Paragraph ${index} 中文😀`);
    const markdown = paragraphs.map((paragraph, index) => `${'#'.repeat(index % 6 + 1)} ${labels[index % labels.length]}\n\n${paragraph}`).join('\n\n');
    const { uri, original } = await openEditor(page, applicationUrl, markdown);
    const editor = liveEditor(page);
    await expect(editor).toBeVisible();
    const ids = await editor.locator('h1,h2,h3,h4,h5,h6').evaluateAll(headings => headings.map(heading => heading.id));
    expect(ids).toHaveLength(count);
    expect(new Set(ids).size).toBe(count);
    expect(ids.map(id => id.slice(id.lastIndexOf('_') + 1))).toEqual(paragraphs.map((_paragraph, index) => String(index * 2)));
    for (const index of [0, Math.floor(count / 2), count - 1]) {
      const paragraph = editor.locator('p').filter({ hasText: new RegExp(`^Paragraph ${index} 中文😀$`) });
      await paragraph.evaluate(element => {
        const root = element.closest<HTMLElement>('[contenteditable="true"]')!;
        const range = document.createRange();
        range.selectNodeContents(element);
        range.collapse(false);
        root.focus();
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
      await page.keyboard.press('x');
      await expect.poll(() => editorContent(page)).toBe(original.replace(paragraphs[index], paragraphs[index] + 'x'));
      await page.keyboard.press('Backspace');
      await expect.poll(() => editorContent(page)).toBe(original);
      const probe = await editor.evaluateHandle(root => {
        const headings = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'), node => ({ node, id: node.id }));
        const mutations: string[] = [];
        const record = (records: MutationRecord[]) => {
          for (const entry of records) {
            if (entry.target instanceof HTMLHeadingElement && entry.target.parentNode === root) mutations.push(entry.target.id);
          }
        };
        const observer = new MutationObserver(record);
        observer.observe(root, { attributes: true, attributeFilter: ['id'], subtree: true });
        const clone = Node.prototype.cloneNode;
        let clones = 0;
        Node.prototype.cloneNode = function(deep?: boolean) {
          if (this instanceof HTMLHeadingElement && this.parentNode === root) clones++;
          return clone.call(this, deep);
        };
        return {
          snapshot() {
            record(observer.takeRecords());
            return { mutations: [...mutations], clones, retained: headings.every(value => value.node.parentNode === root && value.node.id === value.id) };
          },
          stop() { observer.disconnect(); Node.prototype.cloneNode = clone; },
        };
      });
      try {
        for (const key of ['x', 'Backspace']) {
          await page.keyboard.press(key);
          const expected = key === 'x' ? original.replace(paragraphs[index], paragraphs[index] + 'x') : original;
          await expect.poll(() => editorContent(page)).toBe(expected);
          const current = editor.locator('p').filter({ hasText: new RegExp(`^Paragraph ${index} 中文😀${key === 'x' ? 'x' : ''}$`) });
          await expect(current).toHaveCount(1);
          expect(await current.evaluate(element => {
            const selection = getSelection()!;
            const range = document.createRange();
            range.selectNodeContents(element);
            range.setEnd(selection.focusNode!, selection.focusOffset);
            return { collapsed: selection.isCollapsed, offset: range.toString().length,
              focused: document.activeElement === element.closest('[contenteditable="true"]') };
          })).toEqual({ collapsed: true, offset: paragraphs[index].length + (key === 'x' ? 1 : 0), focused: true });
        }
        expect(await probe.evaluate(value => value.snapshot())).toEqual({ mutations: [], clones: 0, retained: true });
      } finally {
        await probe.evaluate(value => value.stop());
        await probe.dispose();
      }
    }
    expect(await editor.locator('h1,h2,h3,h4,h5,h6').evaluateAll(headings => headings.map(heading => heading.id))).toEqual(ids);
    await editor.press('ControlOrMeta+End');
    await page.keyboard.press('x');
    const edited = original.replace(paragraphs[count - 1], paragraphs[count - 1] + 'x');
    await expect.poll(() => editorContent(page)).toBe(edited);
    const undo = page.getByRole('button', { name: '撤销', exact: true });
    let undone = 0;
    while (undone < 8 && await editorContent(page) !== original) { await undo.click(); undone++; }
    await expect.poll(() => editorContent(page)).toBe(original);
    expect(undone).toBeGreaterThan(0);
    const redo = page.getByRole('button', { name: '重做', exact: true });
    for (let step = 0; step < undone; step++) await redo.click();
    await expect.poll(() => editorContent(page)).toBe(edited);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(edited);
  });
}

for (const modifier of ['Control', 'Meta'] as const) for (const digit of ['7', '8', '9']) {
  test(`delivered ${modifier}+Alt+${digit} keeps Coral IR editing and source round trips`, async ({ page, applicationUrl }) => {
    const tail = 'Tail marker 中文😀';
    const { uri, original } = await openEditor(page, applicationUrl, '---\nfixture: shortcut\n---\nOpening paragraph\n\n' + tail);
    const ir = page.locator('#live-markdown-editor .vditor-ir [contenteditable="true"]');
    await expect(ir).toBeVisible();
    const shortcut = await ir.evaluate((root, { tail, modifier, digit }) => {
      const paragraph = Array.from(root.querySelectorAll('p')).find(node => node.textContent === tail)!;
      const text = paragraph.firstChild!;
      (root as HTMLElement).focus();
      getSelection()!.setBaseAndExtent(text, tail.length, text, tail.length);
      const caret = () => {
        const selection = getSelection()!;
        if (!paragraph.contains(selection.anchorNode) || !paragraph.contains(selection.focusNode)) return undefined;
        const anchor = document.createRange(); anchor.selectNodeContents(paragraph); anchor.setEnd(selection.anchorNode!, selection.anchorOffset);
        const focus = document.createRange(); focus.selectNodeContents(paragraph); focus.setEnd(selection.focusNode!, selection.focusOffset);
        return { anchor: anchor.toString().length, focus: focus.toString().length,
          collapsed: selection.isCollapsed, focused: document.activeElement === root };
      };
      const before = caret();
      let delivered: { code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean } | undefined;
      root.addEventListener('keydown', event => {
        const key = event as KeyboardEvent;
        delivered = { code: key.code, ctrlKey: key.ctrlKey, metaKey: key.metaKey, altKey: key.altKey };
      }, { capture: true, once: true });
      root.dispatchEvent(new KeyboardEvent('keydown', { key: digit, code: 'Digit' + digit, bubbles: true, cancelable: true,
        ctrlKey: modifier === 'Control', metaKey: modifier === 'Meta', altKey: true }));
      return { before, after: caret(), delivered };
    }, { tail, modifier, digit });
    expect(shortcut.delivered).toEqual({ code: 'Digit' + digit, ctrlKey: modifier === 'Control', metaKey: modifier === 'Meta', altKey: true });
    await expect(ir).toBeVisible();
    expect(shortcut.before).toEqual({ anchor: tail.length, focus: tail.length, collapsed: true, focused: true });
    expect(shortcut.after).toEqual(shortcut.before);
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
    await expect.poll(() => editorContent(page)).toBe(original);
    const inserted = ` ${modifier}-${digit}`;
    await page.keyboard.insertText(inserted);
    const edited = original.replace(tail, tail + inserted);
    await expect.poll(() => editorContent(page)).toBe(edited);
    await expect(ir.locator('p').filter({ hasText: tail })).toHaveText(tail + inserted);
    await page.locator('button[data-mode="write"]').click();
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'write');
    await expect.poll(() => editorContent(page)).toBe(edited);
    const source = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
    await source.press('ControlOrMeta+End');
    await page.keyboard.insertText(' SOURCE');
    const sourceEdited = edited.replace(tail + inserted, tail + inserted + ' SOURCE');
    await expect.poll(() => editorContent(page)).toBe(sourceEdited);
    await page.locator('button[data-mode="live"]').click();
    await expect(ir).toBeVisible();
    await expect(ir.locator('p').filter({ hasText: tail })).toHaveText(tail + inserted + ' SOURCE');
    await ir.press('ControlOrMeta+End');
    await page.keyboard.insertText(' LIVE');
    const final = sourceEdited.replace(tail + inserted + ' SOURCE', tail + inserted + ' SOURCE LIVE');
    await expect.poll(() => editorContent(page)).toBe(final);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(final);
  });
}

for (const kind of ['reference', 'footnote'] as const) for (const position of ['before', 'after'] as const) {
  test(`plain paragraph input preserves ${kind} definitions ${position} the paragraph`, async ({ page, applicationUrl }) => {
    const definition = kind === 'reference' ? '[coral]: https://example.org/page "Keep title"' : '[^coral]: Keep footnote 中文😀.';
    const use = kind === 'reference' ? 'Keep [reference][coral]. ' : 'Keep footnote[^coral]. ';
    const tail = 'Tail marker 中文😀';
    const blocks = ['Keep this trailing space. ', use, ...(position === 'before' ? [definition, tail] : [tail, definition])];
    const { uri, original } = await openEditor(page, applicationUrl, blocks.join('\n\n'));
    const editor = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
    const retained = await editor.evaluateHandle(root => {
      const definitions = Array.from(root.querySelectorAll('[data-type="link-ref-defs-block"],[data-type="footnotes-block"]'), node => ({
        node, index: Array.from(root.children).indexOf(node), html: node.outerHTML,
      }));
      const events: { type: string; trusted: boolean }[] = [];
      for (const type of ['beforeinput', 'input']) root.addEventListener(type, event => events.push({ type, trusted: event.isTrusted }));
      return { definitions, events };
    });
    expect(await retained.evaluate(value => value.definitions.length)).toBeGreaterThan(0);
    await tailLine(page).evaluate((paragraph, tail) => {
      const root = paragraph.closest<HTMLElement>('[contenteditable="true"]')!;
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (walker.currentNode.textContent !== tail) continue;
        root.focus();
        getSelection()!.setBaseAndExtent(walker.currentNode, tail.length, walker.currentNode, tail.length);
        return;
      }
      throw new Error('Tail text not found');
    }, tail);
    for (const key of ['x', 'Backspace']) {
      await page.keyboard.press(key);
      await expect(tailLine(page)).toHaveText(tail + (key === 'x' ? 'x' : ''));
      expect.soft(await editor.evaluate((root, retained) => retained.definitions.every(value =>
        root.children[value.index] === value.node && value.node.outerHTML === value.html), retained)).toBeTruthy();
      expect(await tailLine(page).evaluate(paragraph => {
        const selection = getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        range.setEnd(selection.anchorNode!, selection.anchorOffset);
        return { collapsed: selection.isCollapsed, offset: range.toString().length,
          focused: document.activeElement === paragraph.closest('[contenteditable="true"]') };
      })).toEqual({ collapsed: true, offset: tail.length + (key === 'x' ? 1 : 0), focused: true });
    }
    await expect.poll(() => editorContent(page)).toBe(original);
    expect(await retained.evaluate(value => value.events.length >= 4 && value.events.every(event => event.trusted))).toBeTruthy();
    await page.keyboard.press('x');
    await expect(tailLine(page)).toHaveText(tail + 'x');
    await expect.poll(() => editorContent(page)).not.toBe(original);
    const edited = await editorContent(page);
    const undo = page.getByRole('button', { name: '撤销', exact: true });
    const redo = page.getByRole('button', { name: '重做', exact: true });
    let undone = 0;
    while (undone < 8 && await editorContent(page) !== original) {
      await undo.click();
      undone++;
    }
    expect(undone).toBeGreaterThan(0);
    await expect.poll(() => editorContent(page)).toBe(original);
    await expect(tailLine(page)).toHaveText(tail);
    for (let step = 0; step < undone; step++) await redo.click();
    await expect.poll(() => editorContent(page)).toBe(edited);
    await expect(tailLine(page)).toHaveText(tail + 'x');
    await editor.press('End');
    await page.keyboard.press('Backspace');
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.locator('button[data-mode="write"]').click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.locator('button[data-mode="live"]').click();
    await expect.poll(() => editorContent(page)).toBe(original);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(original);
    const download = await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }));
    expect(await download.body()).toEqual(Buffer.from(original, 'utf8'));
    await retained.dispose();
  });
}

test('generated source-equal captures commit changed display and selection and skip repeated empty updates', async ({ page, applicationUrl }) => {
  await probeSourceMemo(page);
  const { uri, original } = await openEditor(page, applicationUrl, 'Alpha\n\nTail marker 中文😀');
  const editor = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
  await expect(editor).toBeVisible();
  const trace = await page.evaluate(original => {
    const probe = window.liveSourceMemo;
    probe.setMarkdown(original);
    const first = probe.retain();
    const cold = probe.deliver();
    const root = document.querySelector('#live-markdown-editor .vditor-ir [contenteditable="true"]')!;
    const paragraph = root.lastElementChild!;
    const text = paragraph.firstChild!;
    const rows = [];
    for (let seed = 1; seed <= 24; seed++) {
      paragraph.classList.toggle('vditor-ir__node--expand', seed % 2 === 0);
      const from = seed % (text.textContent!.length + 1);
      const to = (seed * 7) % (text.textContent!.length + 1);
      getSelection()!.setBaseAndExtent(text, from, text, to);
      const captured = probe.retain();
      const work = probe.deliver();
      const snapshot = probe.snapshot();
      const recaptured = probe.retain();
      const recapturedWork = probe.deliver();
      const repeated = probe.deliver();
      rows.push({ captured, work, repeated, recaptured, recapturedWork,
        selection: snapshot.selection, expectedSelection: snapshot.expectedSelection,
        expanded: snapshot.html.includes('vditor-ir__node--expand') });
    }
    return { first, cold, rows, source: probe.document() };
  }, original);
  expect(trace.first).toMatchObject({ markdown: original });
  expect(trace.first.version).toBeGreaterThan(0);
  expect(trace.cold).toEqual({ canonicalReads: 0, dispatches: 1, documentChanged: false });
  for (const [index, row] of trace.rows.entries()) {
    expect(row.captured).toEqual(trace.first);
    expect(row.work).toEqual({ canonicalReads: 0, dispatches: 1, documentChanged: false });
    expect(row.repeated).toEqual({ canonicalReads: 0, dispatches: 0, documentChanged: false });
    expect(row.recaptured).toEqual(trace.first);
    expect(row.recapturedWork).toEqual({ canonicalReads: 0, dispatches: 0, documentChanged: false });
    expect(row.selection).toEqual(row.expectedSelection);
    expect(row.expanded).toBe((index + 1) % 2 === 0);
  }
  expect(trace.source).toBe(original);
  await editor.press('ControlOrMeta+End');
  const beforeEdit = await page.evaluate(() => {
    window.liveSourceMemo.retain();
    window.liveSourceMemo.deliver();
    return window.liveSourceMemo.snapshot();
  });
  await page.keyboard.insertText(' EDIT');
  await expect.poll(() => editorContent(page)).toBe(original + ' EDIT');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original);
  const restored = await page.evaluate(() => window.liveSourceMemo.snapshot());
  expect(restored.html).toBe(beforeEdit.html);
  expect(restored.selection).toEqual(beforeEdit.selection);
  expect(restored.actualHTML).toBe(beforeEdit.html);
  expect(restored.actualSelection).toEqual(beforeEdit.selection);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original + ' EDIT');
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(original + ' EDIT');
});

test('canonical replacement and a transaction filter invalidate source equality witnesses', async ({ page, applicationUrl }) => {
  await probeSourceMemo(page);
  const { original } = await openEditor(page, applicationUrl, 'Alpha\n\nTail marker 中文😀');
  await expect(page.getByRole('textbox', { name: 'Markdown 正文', exact: true })).toBeVisible();
  const trace = await page.evaluate(original => {
    const probe = window.liveSourceMemo;
    probe.setMarkdown(original);
    probe.retain();
    const seed = probe.deliver();
    probe.replaceCanonical('Replacement source');
    const changedDocument = probe.deliver();
    const restored = probe.document();
    probe.setMarkdown(original);
    probe.retain();
    probe.filterNextDisplay();
    const filtered = probe.deliver();
    const filterSource = probe.document();
    const afterFilter = probe.deliver();
    return { seed, changedDocument, restored, filtered, filterSource, afterFilter, final: probe.document() };
  }, original);
  expect(trace.seed).toEqual({ canonicalReads: 0, dispatches: 1, documentChanged: false });
  expect(trace.changedDocument).toMatchObject({ canonicalReads: 0, dispatches: 1, documentChanged: true });
  expect(trace.restored).toBe(original);
  expect(trace.filtered).toMatchObject({ dispatches: 1, documentChanged: true });
  expect(trace.filterSource).toBe('FILTER' + original);
  expect(trace.afterFilter).toMatchObject({ canonicalReads: 0, dispatches: 1, documentChanged: true });
  expect(trace.final).toBe(original);
});

test('CRLF and CR captures do not rewrite normalized canonical source', async ({ page, applicationUrl }) => {
  await probeSourceMemo(page);
  await openEditor(page, applicationUrl, 'Initial note');
  await expect(page.getByRole('textbox', { name: 'Markdown 正文', exact: true })).toBeVisible();
  const traces = await page.evaluate(() => {
    const probe = window.liveSourceMemo;
    return ['A\r\n\r\nB\r\n', 'A\r\rB\r', '\uFEFF---\r\nkind: memo\r\n---\r\n\r\nA\r\n'].map(markdown => {
      probe.replaceCanonical(markdown);
      probe.setMarkdown(markdown);
      const captured = probe.retain();
      const rows = Array.from({ length: 3 }, () => probe.deliver());
      return { markdown, captured, rows, canonical: probe.document() };
    });
  });
  for (const [index, trace] of traces.entries()) {
    expect(trace.captured.markdown).toBe(trace.markdown);
    expect(trace.captured.version).toBeGreaterThan(0);
    for (const row of trace.rows) expect(row).toEqual({ canonicalReads: 0, dispatches: 1, documentChanged: false });
    expect(trace.canonical).toBe(['A\n\nB\n', 'A\n\nB\n', '\uFEFF---\nkind: memo\n---\n\nA\n'][index]);
  }
});

for (const sample of [
  { name: '1600 marked blocks', content: Array.from({ length: 1600 }, (_, index) => `Marked ${index} **bold** and *emphasis* 中文😀`).join('\n\n')
    + '\n\nTail marker 中文😀' },
  { name: 'a paragraph between plain tables', content: '| A | B |\n| - | - |\n| C | D |\n\nTail marker 中文😀\n\n| E | F |\n| - | - |\n| G | H |' },
]) {
  test(`changed input in ${sample.name} keeps canonical transactions without full source strings`, async ({ page, applicationUrl }) => {
    await probeSourceMemo(page);
    const { uri, original } = await openEditor(page, applicationUrl, sample.content);
    const editor = liveEditor(page);
    const target = 'Tail marker 中文😀';
    const paragraph = editor.locator('p').filter({ hasText: target });
    await expect(paragraph).toHaveCount(1);
    await paragraph.evaluate(element => {
      const root = element.closest<HTMLElement>('[contenteditable="true"]')!;
      const range = document.createRange();
      range.selectNodeContents(element); range.collapse(false);
      root.focus();
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
    });
    let updated = original;
    for (const action of [
      { key: 'x', suffix: 'x', inputType: 'insertText' },
      { key: 'y', suffix: 'xy', inputType: 'insertText' },
      { key: 'Backspace', suffix: 'x', inputType: 'deleteContentBackward' },
    ]) {
      await page.evaluate(() => window.liveInputWork.start());
      await page.keyboard.press(action.key);
      await expect.poll(() => page.evaluate(() => window.liveInputWork.snapshot().changedTransactions)).toBeGreaterThan(0);
      const work = await page.evaluate(() => window.liveInputWork.stop());
      expect(work).toMatchObject({ rawReads: 0, modelSourceReads: 0, canonicalReads: 0, markdownReads: 0,
        changedTransactions: 1 });
      expect(work.modelReads).toBeGreaterThan(0);
      expect(work.transactions).toBeGreaterThan(0);
      expect(work.trustedInputs).toContain(action.inputType);
      updated = original.replace(target, target + action.suffix).replace('\n\n| E | F |', '\n\n\n| E | F |');
      await expect.poll(() => editorContent(page)).toBe(updated);
      await expect(paragraph).toHaveText(target + action.suffix);
      expect(await paragraph.evaluate(element => {
        const selection = getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(element); range.setEnd(selection.focusNode!, selection.focusOffset);
        return { offset: range.toString().length, collapsed: selection.isCollapsed,
          focused: document.activeElement === element.closest('[contenteditable="true"]') };
      })).toEqual({ offset: target.length + action.suffix.length, collapsed: true, focused: true });
    }
    let undone = 0;
    while (undone < 8 && await editorContent(page) !== original) {
      await page.getByRole('button', { name: '撤销', exact: true }).click(); undone++;
    }
    expect(undone).toBeGreaterThan(0);
    await expect.poll(() => editorContent(page)).toBe(original);
    for (let index = 0; index < undone; index++) await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.locator('button[data-mode="write"]').click();
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'write');
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.locator('button[data-mode="live"]').click();
    await expect(paragraph).toHaveText(target + 'x');
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
    await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
    await expect.poll(() => editorContent(page)).toBe(updated);
    await expect(paragraph).toHaveText(target + 'x');
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    const download = await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }));
    expect(download.ok()).toBeTruthy();
    expect(await download.body()).toEqual(Buffer.from(updated, 'utf8'));
  });
}

test('changed source captures keep their original patch base after replacement and filtered input', async ({ page, applicationUrl }) => {
  await probeSourceMemo(page);
  const { original } = await openEditor(page, applicationUrl, 'Repeat\n\nRepeat\n\nTail marker 中文😀');
  const trace = await page.evaluate(original => {
    const probe = window.liveSourceMemo;
    const append = (value: string) => {
      const root = document.querySelector('#live-markdown-editor .vditor-ir [contenteditable="true"]')!;
      root.lastElementChild!.append(document.createTextNode(value));
    };
    probe.setMarkdown(original); probe.retain(); probe.deliver();
    append(' STALE');
    const stale = probe.retain();
    const replacement = 'R'.repeat(original.length);
    probe.replaceCanonical(replacement);
    const replaced = probe.document();
    probe.deliver();
    const restored = probe.document();
    probe.setMarkdown(original); probe.retain(); probe.deliver();
    append(' FILTERED');
    const changed = probe.retain();
    probe.filterNextInput();
    probe.deliver();
    const filtered = probe.document();
    probe.deliver();
    return { stale, replacement, replaced, restored, changed, filtered, final: probe.document() };
  }, original);
  expect(trace.stale.markdown).toBe(original + ' STALE');
  expect(trace.replaced).toBe(trace.replacement);
  expect(trace.restored).toBe(original + ' STALE');
  expect(trace.changed.markdown).toBe(original + ' FILTERED');
  expect(trace.filtered).toBe('FILTER' + original + ' FILTERED');
  expect(trace.final).toBe(original + ' FILTERED');
});

for (const boundary of ['mode', 'save'] as const) {
  test(`live DOM changes without input flush at the ${boundary} boundary with shared history`, async ({ page, applicationUrl }) => {
    const { uri, original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\nTail marker 中文😀');
    const updated = original.replace('Tail marker 中文😀', 'Tail changed 中文😀');
    await liveEditor(page).locator('p').filter({ hasText: 'Tail marker 中文😀' }).evaluate(element => { element.textContent = 'Tail changed 中文😀'; });
    await expect.poll(() => editorContent(page)).toBe(original);
    if (boundary === 'mode') await page.locator('button[data-mode="write"]').click();
    else expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.locator('button[data-mode="live"]').click();
    await expect(liveEditor(page).locator('p').filter({ hasText: 'Tail changed 中文😀' })).toHaveText('Tail changed 中文😀');
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
  });
}

test('a delayed live callback cannot replace newer source edits after a mode switch', async ({ page, applicationUrl }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const { uri, original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\nTail marker 中文😀');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText(' LIVE');
  const live = original + ' LIVE';
  await expect.poll(() => editorContent(page)).toBe(live);
  await page.locator('button[data-mode="write"]').click();
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText(' SOURCE');
  const updated = live + ' SOURCE';
  await expect.poll(() => editorContent(page)).toBe(updated);
  await page.clock.runFor(1000);
  await expect.poll(() => editorContent(page)).toBe(updated);
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(live);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(live);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(updated);
  await page.locator('button[data-mode="live"]').click();
  await expect(liveEditor(page).locator('p').filter({ hasText: 'Tail marker 中文😀' })).toHaveText('Tail marker 中文😀 LIVE SOURCE');
});

test('a synthetic hidden visibility boundary immediately flushes live DOM changes into source and a recovery draft', async ({ page, applicationUrl }) => {
  const { uri, original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\nTail marker 中文😀');
  const updated = original.replace('Tail marker 中文😀', 'Tail changed 中文😀');
  await liveEditor(page).locator('p').filter({ hasText: 'Tail marker 中文😀' }).evaluate(element => { element.textContent = 'Tail changed 中文😀'; });
  await expect.poll(() => editorContent(page)).toBe(original);
  const captured = await page.evaluate(resource => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      return {
        content: new FormData(document.querySelector('.writing-surface')!.closest('form')!).get('content') as string,
        drafts: Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))
          .map(key => JSON.parse(localStorage.getItem(key)!) as { resource: string; state: string; content: string })
          .filter(record => record.resource === resource && record.state === 'active').map(record => record.content),
      };
    } finally { Reflect.deleteProperty(document, 'hidden'); }
  }, uri);
  expect(captured.content).toBe(updated);
  expect(captured.drafts).toContain(updated);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original);
  await expect(liveEditor(page).locator('p').filter({ hasText: 'Tail marker 中文😀' })).toHaveText('Tail marker 中文😀');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(updated);
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
});

test('beforeunload flushes live DOM changes before later listeners and reload recovers their exact draft', async ({ page, applicationUrl }) => {
  const { uri, original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\nTail marker 中文😀');
  const updated = original.replace('Tail marker 中文😀', 'Tail changed 中文😀');
  await page.getByRole('textbox', { name: 'Markdown 正文' }).click();
  await liveEditor(page).locator('p').filter({ hasText: 'Tail marker 中文😀' }).evaluate(element => { element.textContent = 'Tail changed 中文😀'; });
  await expect.poll(() => editorContent(page)).toBe(original);
  await page.evaluate(() => window.addEventListener('beforeunload', () => {
    sessionStorage.setItem('coral:test-beforeunload-source', new FormData(document.querySelector('.writing-surface')!.closest('form')!).get('content') as string);
  }));
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
  expect(await page.evaluate(() => sessionStorage.getItem('coral:test-beforeunload-source'))).toBe(updated);
  await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
  await expect.poll(() => editorContent(page)).toBe(updated);
  await expect(liveEditor(page).locator('p').filter({ hasText: 'Tail changed 中文😀' })).toHaveText('Tail changed 中文😀');
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
});

function normalizeEditedMarkdown(markdown: string) {
  return markdown.split('\n').map(line => {
    if (!line.trimStart().startsWith('|')) return line;
    if (/^[| :\t-]+$/.test(line)) return line.replace(/-+/g, '-').replace(/[ \t]/g, '');
    return line.replace(/[ \t]*(?<!\\)\|[ \t]*/g, '|');
  }).join('\n').replace(/(?<!\n)\n{3}(?=\|)/g, '\n\n')
    .replace(/^( *)([-+*]|\d+[.)]) \[([ xX])\][ \t]+/gm, (_line, indent: string, marker: string, checked: string) => indent + marker + ' [' + checked.toLowerCase() + '] ');
}

async function expectEditedMarkdown(page: Page, expected: string) {
  await expect.poll(async () => normalizeEditedMarkdown(await editorContent(page))).toBe(normalizeEditedMarkdown(expected));
  return editorContent(page);
}

async function selectRichText(block: Locator, text: string) {
  await block.evaluate((element, text) => {
    element.closest<HTMLElement>('[contenteditable="true"]')!.focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let content = '';
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) { nodes.push(node); content += node.data; }
    const start = content.indexOf(text);
    if (start < 0) throw new Error('Editable text was not found: ' + text);
    const range = document.createRange();
    let offset = 0;
    let started = false;
    for (const current of nodes) {
      if (!started && start >= offset && start < offset + current.length) {
        range.setStart(current, start - offset);
        started = true;
      }
      if (started && start + text.length <= offset + current.length) {
        range.setEnd(current, start + text.length - offset);
        break;
      }
      offset += current.length;
    }
    const selection = getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
  }, text);
}

const inlineSource = '# Live heading\n\n**Bold 中文🙂** and *emphasis* with [link](https://example.com).\n\n- First item\n- Second item\n\n- [ ] Pending task\n- [x] Finished task\n\n> Quoted text\n\nEnd marker';

for (const sample of [
  { kind: 'plain', block: 'Plain prose 中文😀 without inline markup. '.repeat(4) },
  { kind: 'marks', block: 'A **formatted** paragraph with *emphasis*, ~~strike~~ and [a link](https://example.org). 中文😀' },
  { kind: 'tables', block: '| Name | Value |\n| --- | --- |\n| 中文 | cell |' },
]) {
  test(`long ${sample.kind} notes keep Backspace, history, drafts and saved bytes`, async ({ page, applicationUrl }) => {
    const source = Array.from({ length: 1600 }, (_, index) => '## Section ' + index + '\n\n' + sample.block).join('\n\n')
      + '\n\nTail marker 中文😀';
    const { uri, original } = await openEditor(page, applicationUrl, source);
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    expect(original.endsWith('Tail marker 中文😀')).toBeTruthy();
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
    await expect.poll(() => editorContent(page)).toBe(original);
    await editor.press('ControlOrMeta+End');
    await expect(tailLine(page)).toHaveText('Tail marker 中文😀');
    await editor.press('Backspace');
    const expected = sample.kind === 'plain' ? original.slice(0, -2).replace(/(?<![ \t]) $/gm, '') : original.slice(0, -2);
    await expect.poll(async () => normalizeEditedMarkdown(await editorContent(page))).toBe(normalizeEditedMarkdown(expected));
    const updated = await editorContent(page);
    await expect(tailLine(page)).toHaveText('Tail marker 中文');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(updated);
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
    await page.locator('button[data-mode="write"]').click();
    await editor.press('ControlOrMeta+End');
    await expect(tailLine(page)).toHaveText('Tail marker 中文');
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.locator('button[data-mode="live"]').click();
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
    await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
    await expect.poll(() => editorContent(page)).toBe(updated);
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
    await editor.press('ControlOrMeta+End');
    await expect(tailLine(page)).toHaveText('Tail marker 中文');
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    const download = await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }));
    expect(download.ok()).toBeTruthy();
    expect(await download.body()).toEqual(Buffer.from(updated, 'utf8'));
  });
}

for (const sample of [
  { command: 'bold', source: '__Bold 中文😀 with *emphasis*__', text: 'Bold 中文😀 with *emphasis*' },
  { command: 'italic', source: '_Italic 中文😀_', text: 'Italic 中文😀' },
  { command: 'link', source: '[**Label 中文😀**](https://example.org/page "Keep this title")', text: '**Label 中文😀**' },
]) {
  test(`existing ${sample.command} markers can be removed with history, drafts and saved bytes`, async ({ page, applicationUrl }) => {
    const { uri, original } = await openEditor(page, applicationUrl, 'Keep this paragraph unchanged.\n\n' + sample.source);
    await page.locator('button[data-mode="write"]').click();
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    await editor.press('ControlOrMeta+End');
    await editor.press('Home');
    await editor.press('Shift+End');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(sample.source);
    const command = page.locator(`[data-editor-command="${sample.command}"]`);
    await expect(command).toHaveAttribute('aria-pressed', 'true');
    await command.click();
    const updated = original.slice(0, -sample.source.length) + sample.text;
    await expect.poll(() => editorContent(page)).toBe(updated);
    await command.click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await command.click();
    await expect.poll(() => editorContent(page)).toBe(updated);
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
    await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
    await expect.poll(() => editorContent(page)).toBe(updated);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    const bytes = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).body();
    expect(bytes.equals(Buffer.from(updated, 'utf8'))).toBeTruthy();
  });
}

for (const width of [1280, 390]) {
  test(`document properties stay compact and can be edited without changing the body at ${width}px`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const { uri, original } = await openEditor(page, applicationUrl, '---\ncustom: keep\n---\n\n# 正文标题\n\n正文 中文🙂');
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    const properties = page.getByRole('button', { name: '编辑文档属性', exact: true });
    await expect(properties).toBeVisible();
    await expect(editor).not.toContainText('custom: keep');
    await expect.poll(() => editorContent(page)).toBe(original);
    await selectRichText(liveEditor(page).locator('h1'), '正文标题');
    await page.keyboard.insertText('正文开头正文标题');
    const typed = original.replace('正文标题', '正文开头正文标题');
    await expect.poll(() => editorContent(page)).toBe(typed);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await properties.click();
    const custom = page.locator('.cm-line').filter({ hasText: 'custom: keep' });
    await expect(custom).toBeVisible();
    await custom.click();
    await editor.press('Home');
    await editor.press('Shift+End');
    await page.keyboard.insertText('custom: changed');
    const updated = await expectEditedMarkdown(page, original.replace('custom: keep', 'custom: changed'));
    await editor.press('ControlOrMeta+End');
    await expect(editor).toContainText('custom: changed');
    await page.locator('button[data-mode="live"]').click();
    await expect(properties).toBeVisible();
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    await page.screenshot({ path: testInfo.outputPath(`live-properties-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
}

test('live writing continues lists and quotes through the real keyboard', async ({ page, applicationUrl }) => {
  for (const sample of [
    { source: '- First item', next: '- ' },
    { source: '1. First item', next: '2. ' },
    { source: '- [x] First task', next: '- [ ] ' },
    { source: '> First quote', next: '>\n> ' },
  ]) {
    const { uri, original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\n' + sample.source);
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    await editor.press('ControlOrMeta+End');
    await editor.press('Enter');
    await page.keyboard.insertText('下一项 中文🙂');
    const updated = await expectEditedMarkdown(page, original + '\n' + sample.next + '下一项 中文🙂');
    if (sample.source.startsWith('>')) await expect(liveEditor(page).locator('blockquote p')).toHaveCount(2);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
  }
});

test('a partial-line code command renders the complete line and keeps undo and saved Markdown', async ({ page, applicationUrl }) => {
  const { uri, original } = await openEditor(page, applicationUrl, 'Before paragraph\n\nAlpha selected omega\n\nAfter paragraph');
  await page.locator('button[data-mode="write"]').click();
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  await page.locator('.cm-line').filter({ hasText: 'Alpha selected omega' }).click();
  await editor.press('Home');
  for (let index = 0; index < 6; index++) await editor.press('ArrowRight');
  for (let index = 0; index < 8; index++) await editor.press('Shift+ArrowRight');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('selected');
  const command = page.getByRole('button', { name: '代码块', exact: true });
  const updated = original.replace('Alpha selected omega', '```\nAlpha selected omega\n```');
  await command.click();
  await expect.poll(() => editorContent(page)).toBe(updated);
  await command.click();
  await expect.poll(() => editorContent(page)).toBe(original);
  await command.click();
  await expect.poll(() => editorContent(page)).toBe(updated);
  await page.locator('button[data-mode="live"]').click();
  await editor.press('ControlOrMeta+End');
  await expect(liveEditor(page).locator('[data-type="code-block"] pre code').first()).toHaveText('Alpha selected omega\n');
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(updated);
});

test('a longer code fence can be removed after moving the cursor', async ({ page, applicationUrl }) => {
  const body = 'first\n```\nsecond';
  const { uri, original } = await openEditor(page, applicationUrl, body);
  await page.getByRole('button', { name: '源码', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  await page.locator('.cm-line').filter({ hasText: /^first$/ }).click();
  await editor.press('Home');
  await page.keyboard.down('Shift');
  await editor.press('ArrowDown');
  await editor.press('ArrowDown');
  await editor.press('End');
  await page.keyboard.up('Shift');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(body);
  const command = page.getByRole('button', { name: '代码块', exact: true });
  const updated = original.replace(body, '````\n' + body + '\n````');
  await command.click();
  await expect.poll(() => editorContent(page)).toBe(updated);
  await page.locator('.cm-line').filter({ hasText: /^first$/ }).click();
  await command.click();
  await expect.poll(() => editorContent(page)).toBe(original);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(updated);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original);
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(original);
});

const richTableCells = [
  { kind: 'Wiki', source: '[[Target]]', updated: '[[Target]] 中文🙂' },
  { kind: 'image', source: '![Original image](assets/pixel.png)', updated: '![Updated image](assets/pixel.png)' },
  { kind: 'math', source: '$x^2$', updated: '$x^3$' },
  {
    kind: 'CJK emphasis',
    source: '这里是**“重点”**内容。 **参考答案：**不能。 这里是*“重点”*内容。',
    updated: '这里是**“要点”**内容。 **参考答案：**不能。 这里是*“重点”*内容。',
  },
] as const;

for (const sample of richTableCells) {
  test(`rich table ${sample.kind} keeps rendered content and saves exact source edits`, async ({ page, applicationUrl }) => {
    if (sample.kind === 'Wiki') {
      const target = await page.request.post(applicationUrl + '/new', {
        form: { vault: 'default', title: 'Target', content: 'Wiki target body' }, headers: { Accept: 'application/json' },
      });
      expect(target.ok()).toBeTruthy();
    }
    const line = '| Rich | ' + sample.source + ' |';
    const { uri, original } = await openEditor(page, applicationUrl, 'Before table\n\n| Name | Value |\n| --- | --- |\n' + line + '\n\nAfter table');
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    const table = liveEditor(page).locator('table');
    const expectRichTable = async (updated: boolean) => {
      await expect(table).toBeVisible();
      await expect(table.locator('tbody td')).toHaveCount(2);
      if (sample.kind === 'Wiki') {
        await expect(table.getByRole('link', { name: 'Target', exact: true })).toHaveAttribute('href', /^\/document\?uri=/);
      } else if (sample.kind === 'image') {
        await expect(table.locator('img')).toHaveAttribute('alt', updated ? 'Updated image' : 'Original image');
        await expect.poll(() => table.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      } else if (sample.kind === 'math') {
        await expect(table.locator('[data-tex]')).toHaveAttribute('data-tex', updated ? 'x^3' : 'x^2');
        await expect(table.locator('.katex')).toHaveCount(1);
      } else {
        await expect(table.locator('strong')).toHaveText([updated ? '“要点”' : '“重点”', '参考答案：']);
        await expect(table.locator('em')).toHaveText('“重点”');
      }
    };
    await expectRichTable(false);
    await table.locator('tbody tr td').last().click();
    await expect(table).toBeVisible();
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.locator('button[data-mode="write"]').click();
    await page.locator('.cm-line').filter({ hasText: line }).click();
    await editor.press('Home');
    await editor.press('Shift+End');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(line);
    await page.keyboard.insertText(line.replace(sample.source, sample.updated));
    const updated = original.replace(sample.source, sample.updated);
    await expect.poll(() => editorContent(page)).toBe(updated);
    await page.locator('button[data-mode="live"]').click();
    await editor.press('ControlOrMeta+End');
    await expectRichTable(true);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
  });
}

for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark'] as const) {
  test(`live writing keeps formatting, task edits and Markdown at ${width}px in ${colorScheme}`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const { uri, original } = await openEditor(page, applicationUrl, inlineSource);
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
    await expect(page.locator('#preview')).toBeHidden();
    await expect(page.locator('.cm-gutters')).toBeHidden();
    await expect(liveEditor(page).locator('h1')).toContainText('Live heading');
    await expect(liveEditor(page).locator('strong')).toHaveText('Bold 中文🙂');
    await expect(liveEditor(page).locator('em')).toHaveText('emphasis');
    await expect(liveEditor(page).locator('.vditor-ir__link')).toHaveText('link');
    await expect(liveEditor(page).locator('li').filter({ hasText: 'First item' })).toHaveCount(1);
    await expect(liveEditor(page).locator('li').filter({ hasText: 'Second item' })).toHaveCount(1);
    await expect(liveEditor(page).locator('input[type="checkbox"]')).toHaveCount(2);
    await expect(liveEditor(page).locator('input[type="checkbox"]').nth(0)).not.toBeChecked();
    await expect(liveEditor(page).locator('input[type="checkbox"]').nth(1)).toBeChecked();
    await expect.poll(() => editorContent(page)).toBe(original);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(original);
    await page.screenshot({ path: testInfo.outputPath(`live-inline-${width}-${colorScheme}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await liveEditor(page).locator('input[type="checkbox"]').nth(0).check();
    const checked = await expectEditedMarkdown(page, original.replace('- [ ] Pending task', '- [x] Pending task'));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(checked);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await liveEditor(page).locator('strong').click();
    await expect(editor).toContainText('**Bold 中文🙂**');
    await editor.press('ControlOrMeta+End');
    await expect(liveEditor(page).locator('strong')).toHaveText('Bold 中文🙂');
    await page.locator('button[data-mode="write"]').click();
    await expect(editor).toContainText('**Bold 中文🙂**');
    await expect(page.locator('.cm-gutters')).toBeVisible();
    await page.locator('button[data-mode="split"]').click();
    await expect(page.locator('#preview strong')).toHaveText('Bold 中文🙂');
    await expect(editor).toBeVisible();
    await page.locator('button[data-mode="preview"]').click();
    await expect(editor).toBeHidden();
    await expect(page.locator('#preview')).toBeVisible();
    await page.locator('button[data-mode="live"]').click();
    await expect(editor).toBeVisible();
    await expect(page.locator('#preview')).toBeHidden();
    await expect.poll(() => editorContent(page)).toBe(original);
    expect(errors).toEqual([]);
  });
}

const editableBlocks = [
  { kind: 'code', source: '```javascript\nconst value = 1;\n```', line: 'const value = 1;', updated: 'const value = 2;', rendered: 'const value = 2;' },
  { kind: 'math', source: '$$\nx + 1\n$$', line: 'x + 1', updated: 'x + 2', rendered: 'x+2' },
  { kind: 'image', source: '![Original image](assets/pixel.png)', line: '![Original image](assets/pixel.png)', updated: '![Updated image](assets/pixel.png)', rendered: 'Updated image' },
  { kind: 'mermaid', source: '```mermaid\nflowchart LR\nA[Original] --> B[End]\n```', line: 'A[Original] --> B[End]', updated: 'A[Updated] --> B[End]', rendered: 'Updated' },
  { kind: 'html', source: '```html\n<button onclick="this.textContent=\'Clicked\'">Original button</button>\n```', line: '<button onclick="this.textContent=\'Clicked\'">Original button</button>', updated: '<button onclick="this.textContent=\'Clicked\'">Updated button</button>', rendered: 'Updated button' },
] as const;

for (const sample of editableBlocks) {
  test(`live ${sample.kind} renders, opens its Markdown and saves keyboard edits`, async ({ page, applicationUrl }) => {
    const { uri, original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\n' + sample.source + '\n\nEnd marker');
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    const block = sample.kind === 'image' ? liveEditor(page).locator('[data-type="img"]')
      : sample.kind === 'math' ? liveEditor(page).locator('code[data-type="math-block"]').locator('..').locator('..')
        : liveEditor(page).locator('[data-type="code-block"]').first();
    await expect(block).toBeVisible();
    if (sample.kind === 'image') {
      await expect(block.locator('img')).toHaveAttribute('alt', 'Original image');
      await expect.poll(() => block.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    if (sample.kind === 'math') await expect(block.locator('.katex')).toHaveCount(1);
    if (sample.kind === 'mermaid') await expect(block.locator('.mermaid-diagram')).toHaveAttribute('data-mermaid-state', 'rendered');
    if (sample.kind === 'html') {
      await expect(block.locator('.html-diagram')).toHaveAttribute('data-html-state', 'rendered');
      await block.frameLocator('iframe').getByRole('button', { name: 'Original button', exact: true }).click();
      await expect(block.frameLocator('iframe').getByRole('button', { name: 'Clicked', exact: true })).toBeVisible();
      await expect.poll(() => editorContent(page)).toBe(original);
      await expect(block.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
      await expect(page.locator('#preview iframe')).toHaveCount(0);
      await page.locator('button[data-mode="preview"]').click();
      await expect(page.locator('#preview iframe')).toHaveCount(1);
      await expect(block).toBeHidden();
      await page.locator('button[data-mode="live"]').click();
      await expect(page.locator('#preview iframe')).toHaveCount(0);
      await expect(block.locator('iframe')).toHaveCount(1);
    }
    if (sample.kind === 'image') await block.locator('img').click();
    else await block.locator(':scope > .vditor-ir__preview').click();
    const source = sample.kind === 'image' ? block : sample.kind === 'math'
      ? block.locator('code[data-type="math-block"]') : block.locator(':scope > pre code').first();
    await selectRichText(source, sample.line);
    await page.keyboard.insertText(sample.updated);
    const updated = await expectEditedMarkdown(page, original.replace(sample.line, sample.updated));
    await editor.press('ControlOrMeta+End');
    await expect(block).toBeVisible();
    if (sample.kind === 'image') await expect(block.locator('img')).toHaveAttribute('alt', sample.rendered);
    else if (sample.kind === 'mermaid') await expect(block.frameLocator('iframe').locator('svg')).toContainText(sample.rendered);
    else if (sample.kind === 'html') await expect(block.frameLocator('iframe').getByRole('button', { name: sample.rendered, exact: true })).toBeVisible();
    else if (sample.kind === 'math') await expect(block.locator('math')).toContainText(sample.rendered);
    else await expect(block.locator(':scope > pre code').first()).toContainText(sample.rendered);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
  });
}

for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark'] as const) {
  test(`table cells stay rendered during keyboard editing at ${width}px in ${colorScheme}`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    const { uri, original } = await openEditor(page, applicationUrl, 'Before table\n\n| Name | Value |\n| --- | --- |\n| First | Cell value |\n\nAfter table');
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    const rows = liveEditor(page).locator('table tr');
    const cells = liveEditor(page).locator('th, td');
    await expect(rows).toHaveCount(2);
    await expect(cells).toHaveCount(4);
    await cells.filter({ hasText: 'Cell value' }).click();
    await editor.press('Home');
    await editor.press('Shift+End');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('Cell value');
    await page.keyboard.insertText('Updated cell');
    const updated = await expectEditedMarkdown(page, original.replace('Cell value', 'Updated cell'));
    await expect(rows).toHaveCount(2);
    await expect(cells.filter({ hasText: 'Updated cell' })).toBeVisible();
    await expect(liveEditor(page).locator('table')).toBeVisible();
    await editor.press('Shift+Tab');
    await editor.press('Home');
    await editor.press('Shift+End');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('First');
    await editor.press('Tab');
    await editor.press('Home');
    await editor.press('Shift+End');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('Updated cell');
    await page.screenshot({ path: testInfo.outputPath(`live-table-${width}-${colorScheme}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await editor.press('ControlOrMeta+End');
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(updated);
  });
}

test('wide tables scroll inside the editor and retain wrapped cell editing on a narrow screen', async ({ page, applicationUrl }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const { uri, original } = await openEditor(page, applicationUrl, '| First column | Second column | Third column | Fourth column |\n| --- | --- | --- | --- |\n| A long paragraph with **bold words** and more text to wrap | 中文内容和更多文字 | Third value | Last value |');
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  const cells = liveEditor(page).locator('th, td');
  await expect(cells).toHaveCount(8);
  expect(await liveEditor(page).locator('table').evaluate(element => element.scrollWidth > element.clientWidth)).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  const last = cells.filter({ hasText: 'Last value' });
  await last.click();
  await selectRichText(last, 'Last value');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('Last value');
  await page.keyboard.insertText('最后一格🙂');
  const updated = await expectEditedMarkdown(page, original.replace('Last value', '最后一格🙂'));
  await expect(cells).toHaveCount(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('live-table-narrow-scroll.png') });
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
});

test('table input keeps its layout while an older preview is delayed', async ({ page, applicationUrl }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => fetch(input, input === '/api/preview' ? { ...init, signal: undefined } : init);
  });
  let release!: () => void;
  let observed!: () => void;
  let finished!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const received = new Promise<void>(resolve => { observed = resolve; });
  const done = new Promise<void>(resolve => { finished = resolve; });
  let held = false;
  await page.route('**/api/preview', async route => {
    if (held) return route.continue();
    held = true;
    const response = await route.fetch();
    observed();
    await gate;
    try { await route.fulfill({ response }); }
    finally { finished(); }
  });
  try {
    const { uri, original } = await openEditor(page, applicationUrl, '| Name | Value |\n| --- | --- |\n| [[Delayed target]] | Before response |');
    await received;
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    await expect(liveEditor(page).locator('table tr')).toHaveCount(2);
    await liveEditor(page).locator('th, td').filter({ hasText: 'Before response' }).click();
    await editor.press('Home');
    await editor.press('Shift+End');
    await page.keyboard.insertText('Current 中文🙂');
    const updated = await expectEditedMarkdown(page, original.replace('Before response', 'Current 中文🙂'));
    await expect(liveEditor(page).locator('table tr')).toHaveCount(2);
    release();
    await done;
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(liveEditor(page).locator('th, td').filter({ hasText: 'Current 中文🙂' })).toBeVisible();
    await expect.poll(() => editorContent(page)).toBe(updated);
    expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
  } finally { release(); }
});

test('empty table cells accept input and Tab adds a row with undo and draft recovery', async ({ page, applicationUrl }) => {
  const { uri, original } = await openEditor(page, applicationUrl, '| Name | Value |\n| --- | --- |\n| 中文🙂 ||');
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  await liveEditor(page).locator('tbody td').last().click();
  await page.keyboard.insertText('新值');
  const typed = await expectEditedMarkdown(page, original.replace('| 中文🙂 ||', '| 中文🙂 |新值|'));
  await expect(liveEditor(page).locator('table tr')).toHaveCount(2);
  await editor.press('Tab');
  const added = await expectEditedMarkdown(page, original.replace('| 中文🙂 ||', '| 中文🙂 |新值|\n|  |  |'));
  await expect(liveEditor(page).locator('table tr')).toHaveCount(3);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(typed);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(added);
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
  await expect.poll(() => editorContent(page)).toBe(added);
  await expect(liveEditor(page).locator('table tr')).toHaveCount(3);
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(added);
});

test('CJK punctuation emphasis and emoji keep the rendered source and table cell offsets', async ({ page, applicationUrl }) => {
  const prose = '**参考答案：**不能。这里是**“重点”**内容。';
  const { uri, original } = await openEditor(page, applicationUrl, '# 中文🙂标题\n\n' + prose + '\n\n| 名称 | 值 |\n| --- | --- |\n| 中文🙂 | 单元格内容 |\n\n结尾');
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  const paragraph = liveEditor(page).locator('p').filter({ hasText: '参考答案' });
  await expect(liveEditor(page).locator('h1')).toContainText('中文🙂标题');
  await expect(paragraph.locator('strong')).toHaveText(['参考答案：', '“重点”']);
  await paragraph.locator('strong').first().click();
  await expect(paragraph).toBeVisible();
  await expect.poll(() => editorContent(page)).toBe(original);
  await selectRichText(paragraph, '不能');
  await page.keyboard.insertText('可以');
  await expectEditedMarkdown(page, original.replace('不能', '可以'));
  await expect(paragraph).toContainText('可以');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(original);
  await editor.press('ControlOrMeta+End');
  await expect(paragraph.locator('strong')).toHaveText(['参考答案：', '“重点”']);
  const cell = liveEditor(page).locator('th, td').filter({ hasText: '单元格内容' });
  await cell.click();
  await editor.press('Home');
  await editor.press('Shift+End');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('单元格内容');
  await page.keyboard.insertText('新的中文🙂内容');
  const updated = await expectEditedMarkdown(page, original.replace('单元格内容', '新的中文🙂内容'));
  await editor.press('ControlOrMeta+End');
  await expect(liveEditor(page).locator('th, td').filter({ hasText: '新的中文🙂内容' })).toBeVisible();
  expect(await saveAndRead(page, applicationUrl, uri)).toBe(updated);
});

const generatedTableAtoms = [
  { kind: 'empty', source: '', text: '' },
  { kind: 'spaces', source: 'alpha beta', text: 'alpha beta' },
  { kind: 'Chinese', source: '中文内容', text: '中文内容' },
  { kind: 'emoji', source: '👩‍💻🙂', text: '👩‍💻🙂' },
  { kind: 'combining', source: 'e\u0301', text: 'e\u0301' },
  { kind: 'inline companion', source: 'Plain companion', text: 'Plain companion' },
] as const;

for (const columns of [2, 3]) for (const [seed, atom] of generatedTableAtoms.entries()) {
  test(`generated Vditor table with ${columns} columns and ${atom.kind} keeps cell edits, history and stored text`, async ({ page, applicationUrl }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const index = (columns - 2) * generatedTableAtoms.length + seed;
    const targetColumn = seed % columns;
    const secondColumn = (targetColumn + 1) % columns;
    const headers = Array.from({ length: columns }, (_, column) => 'Head ' + column);
    const rows = [
      Array.from({ length: columns }, (_, column) => ({ source: `Keep ${index}-${column}`, text: `Keep ${index}-${column}` })),
      Array.from({ length: columns }, (_, column) => ({ source: `Anchor ${index}-${column} 中文🙂e\u0301`, text: `Anchor ${index}-${column} 中文🙂e\u0301` })),
    ];
    rows[0][targetColumn] = atom;
    rows[0][secondColumn] = { source: '**Bold 中文🙂** and `code`', text: 'Bold 中文🙂 and code' };
    const padding = ['', ' ', '\t'][seed % 3];
    const sourceTable = [headers, headers.map(() => '---'), ...rows.map(row => row.map(cell => cell.source))]
      .map((row, rowIndex) => {
        const spacing = rowIndex === 1 ? ' ' : padding;
        return '|' + row.map(cell => spacing + cell + spacing).join('|') + '|';
      }).join('\n');
    const tableSource = (values: string[][]) => [headers, headers.map(() => '-'), ...values]
      .map(row => '|' + row.join('|') + '|').join('\n');
    const source = `---\nfixture: "generated table ${index}"\n---\nBefore table ${index} e\u0301\n\n`
      + sourceTable + `\n\nAfter table ${index} 中文🙂`;
    const { uri, original } = await openEditor(page, applicationUrl, source);
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    const table = liveEditor(page).locator('table');
    const bodyRows = table.locator('tbody tr');
    const expectCells = async (values: string[][]) => {
      await expect(table).toBeVisible();
      await expect(table.locator('tr')).toHaveCount(values.length + 1);
      await expect.poll(() => table.locator('th, td').evaluateAll(cells => cells.map(cell => {
        const clone = cell.cloneNode(true) as Element;
        clone.querySelectorAll('.vditor-ir__marker').forEach(marker => marker.remove());
        const text = clone.textContent;
        return text === ' ' ? '' : text;
      }))).toEqual([...headers, ...values.flat()]);
      await expect(table.locator('strong')).toHaveText('Bold 中文🙂');
      await expect(table.locator('code')).toHaveText('code');
    };
    const selectCell = async (row: number, column: number, text: string) => {
      await bodyRows.nth(row).locator('td').nth(column).click();
      await editor.press('Home');
      if (text) await editor.press('Shift+End');
      expect(await page.evaluate(() => {
        const selection = getSelection()!;
        const node = selection.focusNode;
        const element = node instanceof Element ? node : node?.parentElement;
        const cell = element?.closest<HTMLTableCellElement>('td,th');
        return { text: selection.toString(), collapsed: selection.isCollapsed, row: (cell?.parentElement as HTMLTableRowElement)?.rowIndex, column: cell?.cellIndex };
      })).toEqual({ text, collapsed: text.length === 0, row: row + 1, column });
    };
    const initialText = rows.map(row => row.map(cell => cell.text));
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-mode', 'live');
    await expect.poll(() => editorContent(page)).toBe(original);
    expect(original).toContain(sourceTable);
    await expectCells(initialText);
    await selectCell(0, targetColumn, atom.text);
    await expect.poll(() => editorContent(page)).toBe(original);
    const replacement = `替换${index}😀`;
    await page.keyboard.insertText(replacement);
    const firstRows = rows.map(row => row.map(cell => cell.source));
    firstRows[0][targetColumn] = replacement;
    const first = await expectEditedMarkdown(page, original.replace(sourceTable, tableSource(firstRows)));
    const firstText = initialText.map(row => [...row]);
    firstText[0][targetColumn] = replacement;
    await expectCells(firstText);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(original);
    await expectCells(initialText);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(first);
    await expectCells(firstText);
    await selectCell(1, secondColumn, initialText[1][secondColumn]);
    await expect.poll(() => editorContent(page)).toBe(first);
    const secondReplacement = `Second ${index} 中文`;
    await page.keyboard.insertText(secondReplacement);
    const secondRows = firstRows.map(row => [...row]);
    secondRows[1][secondColumn] = secondReplacement;
    const second = await expectEditedMarkdown(page, original.replace(sourceTable, tableSource(secondRows)));
    const secondText = firstText.map(row => [...row]);
    secondText[1][secondColumn] = secondReplacement;
    await expectCells(secondText);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(first);
    await expectCells(firstText);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(second);
    await expectCells(secondText);
    if (index % 4 === 0) {
      await selectCell(1, columns - 1, secondText[1][columns - 1]);
      await editor.press('Tab');
      const emptyRow = headers.map(() => '');
      const added = await expectEditedMarkdown(page, original.replace(sourceTable, tableSource([...secondRows, emptyRow])));
      await expectCells([...secondText, emptyRow]);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(second);
      await expectCells(secondText);
      await page.getByRole('button', { name: '重做', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(added);
      await expectCells([...secondText, emptyRow]);
      await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
      page.once('dialog', dialog => dialog.accept());
      await page.reload();
      await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
      await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
      await expect.poll(() => editorContent(page)).toBe(added);
      await expectCells([...secondText, emptyRow]);
      expect(await saveAndRead(page, applicationUrl, uri)).toBe(added);
      const download = await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }));
      expect(await download.body()).toEqual(Buffer.from(added, 'utf8'));
      await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
      await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
      await expect.poll(() => editorContent(page)).toBe(added);
      await expectCells([...secondText, emptyRow]);
    }
    expect(errors).toEqual([]);
  });
}

test('an older preview cannot replace the current rendered block', async ({ page, applicationUrl }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => fetch(input, input === '/api/preview' ? { ...init, signal: undefined } : init);
  });
  for (const title of ['Initial target', 'Old result', 'Current result']) {
    const response = await page.request.post(applicationUrl + '/new', {
      form: { vault: 'default', title, content: 'Preview target' }, headers: { Accept: 'application/json' },
    });
    expect(response.ok()).toBeTruthy();
  }
  await openEditor(page, applicationUrl, 'Opening paragraph\n\n[[Initial target]]\n\nEnd marker');
  const preview = liveEditor(page).locator('[data-coral-wiki] > .vditor-ir__preview');
  await expect(preview.getByRole('link', { name: 'Initial target', exact: true })).toBeVisible();
  let releaseOld!: () => void;
  let observedOld!: () => void;
  let oldFinished!: () => void;
  const oldObserved = new Promise<void>(resolve => { observedOld = resolve; });
  const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
  const oldDone = new Promise<void>(resolve => { oldFinished = resolve; });
  await page.route('**/api/preview', async route => {
    if (route.request().postDataJSON().markdown !== '[[Old result]]') return route.continue();
    const response = await route.fetch();
    observedOld();
    await oldGate;
    try { await route.fulfill({ response }); }
    finally { oldFinished(); }
  });
  try {
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    await page.locator('button[data-mode="write"]').click();
    await editor.fill('Opening paragraph\n\n[[Old result]]\n\nEnd marker');
    await page.locator('button[data-mode="live"]').click();
    await oldObserved;
    await page.locator('button[data-mode="write"]').click();
    const current = 'Opening paragraph\n\n[[Current result]]\n\nEnd marker';
    await editor.fill(current);
    await page.locator('button[data-mode="live"]').click();
    await expect(preview.getByRole('link', { name: 'Current result', exact: true })).toBeVisible();
    releaseOld();
    await oldDone;
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(preview.getByRole('link', { name: 'Current result', exact: true })).toBeVisible();
    await expect(preview).not.toContainText('Old result');
    await expect.poll(() => editorContent(page)).toBe(current);
  } finally { releaseOld(); }
});

test('synthetic composition keeps an unrelated rendered block and its text stable', async ({ page, applicationUrl }) => {
  const { original } = await openEditor(page, applicationUrl, 'Opening paragraph\n\n```text\nStable cell\n```\n\nEnd marker');
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  const block = liveEditor(page).locator('[data-type="code-block"]');
  await expect(block).toBeVisible();
  const node = await block.elementHandle();
  await editor.press('ControlOrMeta+End');
  await editor.dispatchEvent('compositionstart', { data: '' });
  await page.keyboard.insertText('中文输入');
  await expect.poll(() => editorContent(page)).toBe(original);
  await expect(block).toHaveCount(1);
  expect(await node!.evaluate(element => element.isConnected)).toBeTruthy();
  await editor.dispatchEvent('compositionend', { data: '中文输入' });
  await expect(block).toContainText('Stable cell');
  await expect.poll(() => editorContent(page)).toBe(original + '中文输入');
});

async function openDelayedEditor(page: Page, applicationUrl: string, title: string, content: string) {
  const response = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title, content }, headers: { Accept: 'application/json' },
  });
  expect(response.ok()).toBeTruthy();
  const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
  const original = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
  let release!: () => void;
  let observed!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { observed = resolve; });
  await page.route('**/chunks/editor-*.js', async route => {
    observed();
    await gate;
    await route.continue();
  });
  try {
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }), { waitUntil: 'domcontentloaded' });
    await requested;
    await expect(page.locator('textarea#editor')).toBeVisible();
    await expect(page.locator('.cm-content')).toHaveCount(0);
    return { uri, original, release };
  } catch (error) { release(); throw error; }
}

for (let seed = 0; seed < 8; seed++) {
  const mode = ['end cursor', 'middle cursor', 'forward selection', 'backward selection'][seed % 4];
  test(`editor handoff keeps early keyboard input and ${mode} for generated seed ${seed}`, async ({ page, applicationUrl }) => {
    const atoms = ['中文😀', 'e\u0301 👩‍💻'];
    const delayed = await openDelayedEditor(page, applicationUrl, 'Handoff ' + seed,
      '# Handoff\n\n' + atoms[Math.floor(seed / 4)] + '\n\nTail marker');
    try {
      const fallback = page.locator('textarea#editor');
      await fallback.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type('EARLY');
      const early = delayed.original + 'EARLY';
      let from = early.length, to = early.length;
      if (seed % 4 !== 0) {
        const left = seed % 4 === 1 ? 8 : seed % 4 === 2 ? 11 : 5;
        for (let index = 0; index < left; index++) await page.keyboard.press('ArrowLeft');
        from = to = early.length - left;
      }
      if (seed % 4 === 2 || seed % 4 === 3) {
        const key = seed % 4 === 2 ? 'Shift+ArrowRight' : 'Shift+ArrowLeft';
        for (let index = 0; index < 6; index++) await page.keyboard.press(key);
        from = early.length - 11;
        to = early.length - 5;
      }
      await expect(fallback).toHaveValue(early);
      expect(await fallback.evaluate(element => ({ from: element.selectionStart, to: element.selectionEnd,
        direction: element.selectionDirection }))).toEqual({ from, to, direction: seed % 4 === 3 ? 'backward' : 'forward' });
      delayed.release();
      const editor = page.locator('.cm-content');
      await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
      await expect(editor).toBeFocused();
      await expect.poll(() => editorContent(page)).toBe(early);
      if (seed % 4 === 2 || seed % 4 === 3) {
        expect(await page.evaluate(() => getSelection()?.toString())).toBe('marker');
        await page.keyboard.press('Shift+ArrowRight');
        if (seed % 4 === 2) to++;
        else from++;
        expect(await page.evaluate(() => getSelection()?.toString())).toBe(seed % 4 === 2 ? 'markerE' : 'arker');
      }
      await page.keyboard.type('LATE');
      const continued = early.slice(0, from) + 'LATE' + early.slice(to);
      await expect.poll(() => editorContent(page)).toBe(continued);
      expect(await saveAndRead(page, applicationUrl, delayed.uri)).toBe(continued);
      await editor.press('ControlOrMeta+z');
      await expect.poll(() => editorContent(page)).toBe(early);
      await page.getByRole('button', { name: '重做', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(continued);
    } finally { delayed.release(); await page.unrouteAll({ behavior: 'wait' }); }
  });
}

test('editor handoff keeps focus on the control selected after early input', async ({ page, applicationUrl }) => {
  const delayed = await openDelayedEditor(page, applicationUrl, 'Handoff focus', '# Handoff\n\nTail marker');
  try {
    await page.locator('textarea#editor').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('EARLY');
    await page.keyboard.press('Shift+Tab');
    const save = page.getByRole('button', { name: '保存', exact: true });
    await expect(save).toBeFocused();
    delayed.release();
    await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
    await expect(save).toBeFocused();
    await expect.poll(() => editorContent(page)).toBe(delayed.original + 'EARLY');
    expect(await saveAndRead(page, applicationUrl, delayed.uri)).toBe(delayed.original + 'EARLY');
  } finally { delayed.release(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('editor handoff keeps an unchanged zero cursor after focus leaves the fallback', async ({ page, applicationUrl }) => {
  const delayed = await openDelayedEditor(page, applicationUrl, 'Handoff zero cursor', '---\ncustom: keep\n---\n\n# Handoff\n\nTail marker');
  try {
    const fallback = page.locator('textarea#editor');
    await fallback.click();
    await page.keyboard.press('ControlOrMeta+Home');
    expect(await fallback.evaluate(element => ({ from: element.selectionStart, to: element.selectionEnd }))).toEqual({ from: 0, to: 0 });
    await expect(fallback).toHaveValue(delayed.original);
    await page.keyboard.press('Shift+Tab');
    const save = page.getByRole('button', { name: '保存', exact: true });
    await expect(save).toBeFocused();
    delayed.release();
    await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
    await expect(save).toBeFocused();
    const editor = page.locator('.cm-content');
    await editor.focus();
    await page.keyboard.type('ZERO');
    await expect.poll(() => editorContent(page)).toBe('ZERO' + delayed.original);
    await editor.press('ControlOrMeta+z');
    await expect.poll(() => editorContent(page)).toBe(delayed.original);
    await editor.press('ControlOrMeta+End');
    await page.keyboard.type('LATE');
    const continued = delayed.original + 'LATE';
    await expect.poll(() => editorContent(page)).toBe(continued);
    expect(await saveAndRead(page, applicationUrl, delayed.uri)).toBe(continued);
  } finally { delayed.release(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('editor handoff keeps early input ahead of an available recovery draft', async ({ page, applicationUrl }) => {
  const delayed = await openDelayedEditor(page, applicationUrl, 'Handoff recovery', '# Handoff\n\nTail marker');
  try {
    const document = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: delayed.uri }))).json();
    await page.evaluate(({ uri, version }) => localStorage.setItem('coral:draft:' + uri, JSON.stringify({
      content: 'Earlier recovery candidate', title: '', directory: '', version, updated: Date.now(),
    })), { uri: delayed.uri, version: document.version });
    await page.locator('textarea#editor').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('EARLY');
    delayed.release();
    await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
    await expect(page.locator('.cm-content')).toBeFocused();
    await expect(page.locator('.draft-notice')).toContainText('有未恢复的本地草稿');
    await expect.poll(() => editorContent(page)).toBe(delayed.original + 'EARLY');
    await page.keyboard.type('LATE');
    await expect.poll(() => editorContent(page)).toBe(delayed.original + 'EARLYLATE');
    expect(await saveAndRead(page, applicationUrl, delayed.uri)).toBe(delayed.original + 'EARLYLATE');
  } finally { delayed.release(); await page.unrouteAll({ behavior: 'wait' }); }
});

for (const endsBeforeLoad of [false, true]) {
  test(`editor handoff respects synthetic composition ending ${endsBeforeLoad ? 'before' : 'after'} module load`, async ({ page, applicationUrl }) => {
    const delayed = await openDelayedEditor(page, applicationUrl, 'Handoff synthetic composition', '# Handoff\n\nTail marker');
    try {
      const fallback = page.locator('textarea#editor');
      await fallback.click();
      await page.keyboard.press('ControlOrMeta+End');
      await fallback.dispatchEvent('compositionstart', { data: '' });
      await page.keyboard.type('EARLY');
      if (endsBeforeLoad) await fallback.dispatchEvent('compositionend', { data: 'EARLY' });
      const loaded = page.waitForResponse(response => /\/chunks\/editor-[^/]+\.js$/.test(response.url()));
      delayed.release();
      const response = await loaded;
      await page.evaluate(url => import(url).then(() => undefined), response.url());
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      let early = delayed.original + 'EARLY';
      if (!endsBeforeLoad) {
        await expect(fallback).toBeVisible();
        await expect(fallback).toBeFocused();
        await expect(page.locator('.cm-content')).toHaveCount(0);
        await page.keyboard.type('MORE');
        early += 'MORE';
        await expect(fallback).toHaveValue(early);
        await fallback.dispatchEvent('compositionend', { data: 'EARLYMORE' });
      }
      await expect(page.locator('button[data-mode="live"]')).toBeEnabled();
      await expect(page.locator('.cm-content')).toBeFocused();
      await expect.poll(() => editorContent(page)).toBe(early);
      await page.keyboard.type('LATE');
      await expect.poll(() => editorContent(page)).toBe(early + 'LATE');
      expect(await saveAndRead(page, applicationUrl, delayed.uri)).toBe(early + 'LATE');
    } finally { delayed.release(); await page.unrouteAll({ behavior: 'wait' }); }
  });
}
