import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { buildVditor } from '../scripts/build-vditor.mjs';
import type { mapSourceSelection } from '../src/editor-source-selection.js';

type Fixture = {
  id: string;
  body: string;
  anchor: number;
  head: number;
  expected: string;
  exact?: boolean;
};

declare global {
  interface Window {
    sourceSelectionReady: Promise<void>;
    mapFixtureSourceSelection: (body: string, selection: Parameters<typeof mapSourceSelection>[2], imported?: Parameters<typeof mapSourceSelection>[3]) => ReturnType<typeof mapSourceSelection>;
    sourceSelectionImports: string[];
    sourceSelectionEngine: {
      getValue(): string;
      vditor: { ir: { element: HTMLElement }; lute: Parameters<typeof mapSourceSelection>[0] };
    };
  }
}

const fixtures: Fixture[] = [
  { id: 'plain', body: 'Before Alpha beta after.\n', anchor: 7, head: 17, expected: 'Alpha beta' },
  { id: 'cjk-emoji', body: 'Before 中文😀 é 👩‍💻 after.\n', anchor: 7, head: 20, expected: '中文😀 é 👩‍💻' },
  { id: 'emphasis', body: 'Before **Alpha beta** and *tail*.\n', anchor: 9, head: 19, expected: 'Alpha beta' },
  { id: 'link-url', body: '[Label](https://example.com)\n', anchor: 8, head: 27, expected: 'https://example.com' },
  { id: 'link-title', body: '[Label](./target.md "Alpha beta")\n', anchor: 21, head: 31, expected: 'Alpha beta' },
  { id: 'code-info', body: '```rust title="Alpha beta"\nlet value = 1;\n```\n', anchor: 15, head: 25, expected: 'Alpha beta' },
  { id: 'code-language', body: '```rust\nAlpha beta\n```\n', anchor: 3, head: 7, expected: 'rust' },
  { id: 'code-body', body: '```rust\nAlpha beta\nlet value = "<&>";\n```\n', anchor: 8, head: 18, expected: 'Alpha beta' },
  { id: 'wiki', body: '[[Note#Heading|Alpha beta]] and ![[assets/image.png|80]].\n', anchor: 15, head: 25, expected: 'Alpha beta' },
  { id: 'math', body: 'Inline $Alpha beta + x_1$.\n', anchor: 8, head: 18, expected: 'Alpha beta' },
  { id: 'reference', body: '[Alpha beta][key]\n\n[key]: ./target.md "Reference title"\n', anchor: 1, head: 11, expected: 'Alpha beta' },
  { id: 'table', body: '| A | B |\n| :--- | ---: |\n| Alpha beta | **Bold** |\n', anchor: 28, head: 38, expected: 'Alpha beta' },
  { id: 'html', body: '<span title="Alpha beta">Alpha &amp; Beta</span>\n', anchor: 13, head: 23, expected: 'Alpha beta' },
  { id: 'crlf', body: '# Heading\r\n\r\nBefore Alpha beta.\r\n', anchor: 20, head: 30, expected: 'Alpha beta' },
  { id: 'literal-caret', body: 'Literal ‸ before Alpha beta.\n', anchor: 8, head: 9, expected: '‸' },
  { id: 'literal-caret-and-pua', body: 'Literal ‸ and  before Alpha beta.\n', anchor: 8, head: 9, expected: '‸' },
  { id: 'syntax-emphasis', body: 'Before **Alpha beta**.\n', anchor: 8, head: 8, expected: '', exact: false },
  { id: 'syntax-fence', body: '```rust\nAlpha beta\n```\n', anchor: 1, head: 1, expected: '', exact: false },
  { id: 'syntax-table', body: '| A | B |\n| --- | --- |\n| Alpha beta | Bold |\n', anchor: 1, head: 1, expected: '', exact: false },
  { id: 'fenced-literal-caret', body: '```text\n‸\n```\n', anchor: 8, head: 8, expected: '', exact: false },
];

const scenarios = fixtures.flatMap((fixture, index) => {
  if (fixture.exact === false) return [fixture];
  const backward = { ...fixture, id: fixture.id + '-backward', anchor: fixture.head, head: fixture.anchor };
  if (!['plain', 'cjk-emoji'].includes(fixture.id)) return [index % 2 ? backward : fixture];
  return [fixture, backward, { ...fixture, id: fixture.id + '-collapsed', head: fixture.anchor, expected: '' }];
});

let server: Server;
let origin: string;
let directory: string;

const contentTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

test.beforeAll(async () => {
  const temporaryRoot = resolve(process.env.CORAL_TEST_TMP ?? '../tmp');
  await mkdir(temporaryRoot, { recursive: true });
  directory = await mkdtemp(join(temporaryRoot, 'source-selection-'));
  await buildVditor(directory);
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: 'ts',
      contents: `import { installVditorCompatibility } from './src/vditor-compat.ts';
import { mapSourceSelection } from './src/editor-source-selection.ts';
window.sourceSelectionReady = (async () => {
  const moduleUrl = '/static/vditor/index.js';
  const { default: Vditor } = await import(moduleUrl);
  const host = document.createElement('div'); document.body.append(host);
  const engine = new Vditor(host, { cdn: '/static/vditor', mode: 'ir', value: '', cache: { enable: false },
    toolbar: [], toolbarConfig: { hide: true }, icon: '',
    preview: { hljs: { enable: false }, markdown: { autoSpace: false, fixTermTypo: false }, render: { media: { enable: false } } } });
  await engine.ready;
  installVditorCompatibility(engine.vditor.lute);
  engine.setValue('Engine sentinel.', true);
  window.sourceSelectionEngine = engine;
  window.mapFixtureSourceSelection = (body, selection, imported) => {
    window.sourceSelectionImports = [];
    return mapSourceSelection({
      Md2VditorIRDOM(markdown) { window.sourceSelectionImports.push(markdown); return engine.vditor.lute.Md2VditorIRDOM(markdown); },
      VditorIRDOM2Md(html) { return engine.vditor.lute.VditorIRDOM2Md(html); },
    }, body, selection, imported);
  };
})();`,
    },
    bundle: true, format: 'esm', write: false,
  });
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Source selection</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/static/vditor/index.css"></head><body><script type="module" src="/fixture.js"></script></body></html>';
  server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html); return;
    }
    if (path === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8'); response.end(bundle.outputFiles[0].contents); return;
    }
    const asset = resolve(directory, '.' + path.slice('/static'.length));
    if (!path.startsWith('/static/vditor/') || !asset.startsWith(directory + sep)) {
      response.statusCode = 404; response.end(); return;
    }
    try {
      response.setHeader('Content-Type', contentTypes[extname(path)] ?? 'application/octet-stream');
      response.end(await readFile(asset));
    } catch { response.statusCode = 404; response.end(); }
  });
  await new Promise<void>(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Source selection fixture has no port');
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolveServer, reject) => server.close(error => error ? reject(error) : resolveServer()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('maps source payload and direction without changing the engine and marks syntax relocation', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const fixture of scenarios) {
    expect(fixture.body.slice(Math.min(fixture.anchor, fixture.head), Math.max(fixture.anchor, fixture.head)), fixture.id).toBe(fixture.expected);
  }
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.sourceSelectionEngine));
  await page.evaluate(() => window.sourceSelectionReady);
  const results = await page.evaluate(fixtures => fixtures.map(fixture => {
    const body = fixture.body.replace(/\r\n?/g, '\n');
    const position = (offset: number) => fixture.body.slice(0, offset).replace(/\r\n?/g, '\n').length;
    const engine = window.sourceSelectionEngine;
    const lute = engine.vditor.lute;
    const engineHTML = engine.vditor.ir.element.innerHTML;
    const engineValue = engine.getValue();
    const root = document.createElement('div');
    const importedHTML = lute.Md2VditorIRDOM(body);
    root.innerHTML = importedHTML;
    root.normalize();
    const baseline = lute.VditorIRDOM2Md(root.innerHTML);
    const mapped = window.mapFixtureSourceSelection(body, { anchor: position(fixture.anchor), head: position(fixture.head) });
    const uncachedImports = window.sourceSelectionImports;
    const cached = window.mapFixtureSourceSelection(body, { anchor: position(fixture.anchor), head: position(fixture.head) },
      { markdown: body, html: importedHTML });
    const cachedImports = window.sourceSelectionImports;
    const mismatched = window.mapFixtureSourceSelection(body, { anchor: position(fixture.anchor), head: position(fixture.head) },
      { markdown: body + ' changed', html: '<p>Wrong cached document</p>' });
    const mismatchedImports = window.sourceSelectionImports;
    root.contentEditable = 'true';
    document.body.append(root);
    const atPath = (path: number[]) => path.reduce<Node | undefined>((node, index) => node?.childNodes[index], root);
    const validPoint = (value: { path: number[]; offset: number }) => {
      const node = atPath(value.path);
      if (!node) return false;
      const length = node.nodeType === Node.TEXT_NODE ? node.textContent?.length ?? 0 : node.childNodes.length;
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
      return Number.isInteger(value.offset) && value.offset >= 0 && value.offset <= length && !element?.closest('.vditor-ir__preview');
    };
    const valid = validPoint(mapped.selection.anchor) && validPoint(mapped.selection.focus);
    let selected = '', backward = false;
    const selection = getSelection()!;
    if (valid) {
      for (const point of [mapped.selection.anchor, mapped.selection.focus]) {
        const node = atPath(point.path)!;
        for (let element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement; element && element !== root; element = element.parentElement) {
          if (element.classList.contains('vditor-ir__node')) element.classList.add('vditor-ir__node--expand');
        }
      }
      selection.setBaseAndExtent(atPath(mapped.selection.anchor.path)!, mapped.selection.anchor.offset, atPath(mapped.selection.focus.path)!, mapped.selection.focus.offset);
      const anchor = document.createRange(), focus = document.createRange();
      anchor.setStart(selection.anchorNode!, selection.anchorOffset); anchor.collapse(true);
      focus.setStart(selection.focusNode!, selection.focusOffset); focus.collapse(true);
      selected = selection.toString();
      backward = anchor.compareBoundaryPoints(Range.START_TO_START, focus) > 0;
    }
    const result = { id: fixture.id, valid, exact: mapped.exact, selected, backward, mapped, cached, mismatched,
      uncachedImports, cachedImports, mismatchedImports,
      exportUnchanged: lute.VditorIRDOM2Md(root.innerHTML) === baseline,
      engineUnchanged: engine.getValue() === engineValue && engine.vditor.ir.element.innerHTML === engineHTML };
    selection.removeAllRanges();
    root.remove();
    return result;
  }), scenarios);
  for (const [index, fixture] of scenarios.entries()) {
    const result = results[index];
    expect(result.valid, fixture.id).toBeTruthy();
    expect(result.cached, fixture.id).toEqual(result.mapped);
    expect(result.mismatched, fixture.id).toEqual(result.mapped);
    expect(result.uncachedImports[0], fixture.id).toBe(fixture.body.replace(/\r\n?/g, '\n'));
    expect(result.cachedImports, fixture.id).toEqual(result.uncachedImports.slice(1));
    expect(result.cachedImports.length, fixture.id).toBeGreaterThan(0);
    expect(result.mismatchedImports, fixture.id).toEqual(result.uncachedImports);
    expect(result.exportUnchanged && result.engineUnchanged, fixture.id).toBeTruthy();
    expect(result.exact, fixture.id).toBe(fixture.exact !== false);
    if (fixture.exact !== false) {
      expect(result.selected, fixture.id).toBe(fixture.expected);
      expect(result.backward, fixture.id).toBe(fixture.anchor > fixture.head);
    }
  }
  expect(errors).toEqual([]);
});

test('generated Unicode endpoints preserve payload, reversal and imported-IR equivalence', async ({ page }) => {
  await page.goto(origin);
  await page.evaluate(() => window.sourceSelectionReady);
  const failures = await page.evaluate(() => {
    const failures: string[] = [];
    const engine = window.sourceSelectionEngine;
    const lute = engine.vditor.lute;
    const engineHTML = engine.vditor.ir.element.innerHTML;
    const engineValue = engine.getValue();
    const chunks = ['Latin', '中文', '😀', 'e\u0301', '‸', '\ue000'];
    for (let seed = 0; seed < chunks.length; seed++) {
      const body = 'Before ' + Array.from({ length: 4 }, (_, index) => chunks[(seed + index) % chunks.length]).join(' ') + ' after';
      const root = document.createElement('div');
      const html = lute.Md2VditorIRDOM(body);
      root.innerHTML = html;
      root.normalize();
      document.body.append(root);
      const baselineHTML = root.innerHTML;
      const baselineExport = lute.VditorIRDOM2Md(baselineHTML);
      const atPoint = (point: { path: number[]; offset: number }) => {
        const node = point.path.reduce<Node | undefined>((current, index) => current?.childNodes[index], root);
        const length = node?.nodeType === Node.TEXT_NODE ? node.textContent?.length ?? 0 : node?.childNodes.length ?? -1;
        if (!node || !Number.isInteger(point.offset) || point.offset < 0 || point.offset > length) return;
        if (node.nodeType === Node.TEXT_NODE && point.offset > 0 && point.offset < length) {
          const text = node.textContent!;
          const before = text.charCodeAt(point.offset - 1), after = text.charCodeAt(point.offset);
          if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) return;
        }
        const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
        if (element?.closest('.vditor-ir__preview')) return;
        return node;
      };
      for (let offset = 0; offset <= body.length; offset++) {
        const selection = { anchor: offset, head: body.length - offset };
        const forward = window.mapFixtureSourceSelection(body, selection);
        const backward = window.mapFixtureSourceSelection(body, { anchor: selection.head, head: selection.anchor });
        const cached = window.mapFixtureSourceSelection(body, selection, { markdown: body, html });
        const context = `seed=${seed}, offset=${offset}`;
        if (JSON.stringify(cached) !== JSON.stringify(forward)) failures.push(context + ': imported IR');
        if (backward.exact !== forward.exact || JSON.stringify(backward.selection) !== JSON.stringify({
          anchor: forward.selection.focus, focus: forward.selection.anchor,
        })) failures.push(context + ': reversed endpoints');
        const anchor = atPoint(forward.selection.anchor), focus = atPoint(forward.selection.focus);
        if (!anchor || !focus) { failures.push(context + ': invalid Unicode endpoint'); continue; }
        const splitsEmoji = [selection.anchor, selection.head].some(position => position > 0 && position < body.length
          && body.charCodeAt(position - 1) >= 0xd800 && body.charCodeAt(position - 1) <= 0xdbff
          && body.charCodeAt(position) >= 0xdc00 && body.charCodeAt(position) <= 0xdfff);
        if (forward.exact !== !splitsEmoji) failures.push(context + ': exact boundary');
        if (forward.exact) {
          const range = document.createRange();
          const ordered = selection.anchor <= selection.head;
          range.setStart(ordered ? anchor : focus, ordered ? forward.selection.anchor.offset : forward.selection.focus.offset);
          range.setEnd(ordered ? focus : anchor, ordered ? forward.selection.focus.offset : forward.selection.anchor.offset);
          if (range.toString() !== body.slice(Math.min(selection.anchor, selection.head), Math.max(selection.anchor, selection.head))) {
            failures.push(context + ': selected payload');
          }
        }
        if (root.innerHTML !== baselineHTML || lute.VditorIRDOM2Md(root.innerHTML) !== baselineExport) failures.push(context + ': source mutation');
      }
      root.remove();
    }
    if (engine.vditor.ir.element.innerHTML !== engineHTML || engine.getValue() !== engineValue) failures.push('engine mutation');
    return failures;
  });
  expect(failures).toEqual([]);
});
