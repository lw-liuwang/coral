import { test as base, expect, type Page, type Locator } from '@playwright/test';
import { editorContent } from './editor-content.js';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { reviewedWrite } from './mcp-ci.js';

const test = base.extend<{ applicationDirectory: string; applicationUrl: string }>({
  applicationDirectory: async ({}, use) => {
    const directory = mkdtempSync(join(tmpdir(), 'coral-browser-'));
    try { await use(directory); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  },
  applicationUrl: async ({ applicationDirectory: directory }, use) => {
    const config = join(directory, 'config.yaml');
    writeFileSync(config, JSON.stringify({ data_dir: directory }));
    const child = spawn(resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral'), ['--config', config, '--listen', '127.0.0.1:0'], {
      env: { ...process.env, CORAL_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    const base = await new Promise<string>((resolve, reject) => {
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
    try {
      for (const [title, content] of [['项目设计', '# 数据模型\n\nMarkdown 是知识库的唯一内容真源。\n\n## 查询接口\n\n参见 [[开发记录]]。\n\n```typescript\nconst uri = "coral://vault/project/docs/design.md";\n```'], ['开发记录', '# 迭代记录\n\n完成知识库查询与文件下载。']]) {
        const response = await fetch(base + '/new', { method: 'POST', body: new URLSearchParams({ vault: 'default', title, content }), redirect: 'manual' });
        if (response.status !== 303) throw new Error('Cannot seed Rust test vault: ' + await response.text());
      }
      mkdirSync(join(directory, 'obsdian/default/assets'));
      writeFileSync(join(directory, 'obsdian/default/assets/pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S8AAAAASUVORK5CYII=', 'base64'));
      await use(base);
    } finally { child.kill(); await exited; }
  },
});

function liveEditor(page: Page) {
  return page.locator('#live-markdown-editor .vditor-ir [contenteditable="true"]');
}

async function openInlineEditor(page: Page) {
  const editor = liveEditor(page);
  if (!(await editor.isVisible().catch(() => false))) await page.locator('[data-inline-edit-toggle]').click();
  await expect(editor).toBeVisible({ timeout: 15000 });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'brand with JavaScript' : 'brand without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('brand keeps the book icon, accessible name, and local favicon', async ({ page, applicationUrl }) => {
      const response = await page.request.get(applicationUrl);
      const html = await response.text();
      expect(response.ok()).toBeTruthy();
      expect(html).toContain('aria-label="coral · 全部知识库"');
      expect(html).toContain('data-lucide="library"');
      expect(html).not.toContain('🪸');
      expect(html).toContain('href="/static/coral.svg"');

      await page.goto(applicationUrl);
      const brand = page.getByRole('link', { name: 'coral · 全部知识库', exact: true });
      await expect(brand).toBeVisible();
      await expect(brand).toHaveAttribute('href', '/');
      await expect(brand.locator('img')).toHaveCount(0);
      await expect(brand.locator('[data-lucide="library"]')).toHaveCount(1);
      await brand.focus();
      await expect(brand).toBeFocused();
      await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/static/coral.svg');
    });
  });
}

async function replaceLiveMarkdown(editor: Locator, markdown: string) {
  await expect(editor).toBeVisible();
  await editor.focus();
  await editor.evaluate(element => getSelection()!.collapse(element, 0));
  await editor.press('ControlOrMeta+A');
  await editor.evaluate((element, text) => {
    const selection = getSelection()!;
    if (!element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) throw new Error('The replacement selection is outside the editor.');
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, markdown);
}

async function selectLiveText(editor: Locator, text: string, from = 0, to = text.length) {
  await editor.focus();
  await editor.evaluate((element, { text, from, to }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if ((node as Text).data !== text || node.parentElement?.closest('.vditor-ir__marker,.vditor-ir__preview')) continue;
      getSelection()!.setBaseAndExtent(node, from, node, to);
      return;
    }
    throw new Error('The selected live text was not found: ' + text);
  }, { text, from, to });
}

async function setDocumentProperties(page: Page, properties: string) {
  await page.getByRole('button', { name: '编辑文档属性', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '文档属性', exact: true });
  await dialog.getByRole('textbox', { name: '文档属性', exact: true }).fill(properties);
  await dialog.getByRole('button', { name: '应用', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function openActions(page: Page, label: string) {
  const summary = page.getByLabel(label, { exact: true });
  if (await summary.locator('..').getAttribute('open') === null) await summary.click();
}

async function answerConfirmation(page: Page, options: { accept?: boolean; action?: string; message?: string } = {}) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  if (options.message) await expect(dialog).toContainText(options.message);
  await dialog.getByRole('button', { name: options.accept === false ? '取消' : options.action ?? '移入回收站', exact: true }).click();
}

for (let seed = 0; seed < 6; seed++) {
  test(`generated rapid live input keeps grouped history, selection and branches for seed ${seed}`, async ({ page, applicationUrl }, testInfo) => {
    const atoms = ['a', '中', '🙂'];
    const kept = atoms[seed % atoms.length], removed = atoms[(seed + 1) % atoms.length];
    const ending = atoms[(seed + 2) % atoms.length];
    const tail = `Tail ${seed} 中文🙂`;
    const source = (seed % 2 ? '# Heading\n\nA **bold** and `code` paragraph.\n\n' : 'Opening paragraph.\n\n') + tail;
    const trace: unknown[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    const created = await page.request.post(applicationUrl + '/new', {
      form: { vault: 'default', title: `Rapid history ${seed}`, content: source }, headers: { Accept: 'application/json' },
    });
    expect(created.ok()).toBeTruthy();
    const uri = new URL((await created.json()).url, applicationUrl).searchParams.get('uri')!;
    const download = () => page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }));
    const original = await (await download()).text();
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
    await expect(liveEditor(page)).toBeVisible();
    const editor = liveEditor(page);
    await expect(editor).toBeVisible();
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    await editor.press('ControlOrMeta+End');
    const read = () => page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('#live-markdown-editor .vditor-ir [contenteditable="true"]')!;
      const paragraph = root.lastElementChild!;
      const selection = getSelection()!;
      const offset = (node: Node | null, position: number) => {
        if (!node || !paragraph.contains(node)) return null;
        const range = document.createRange();
        range.selectNodeContents(paragraph); range.setEnd(node, position);
        return range.toString().length;
      };
      return { canonical: new FormData(document.querySelector('.writing-surface')!.closest('form')!).get('content') as string,
        text: paragraph.textContent, focused: document.activeElement === root, collapsed: selection.isCollapsed,
        anchor: offset(selection.anchorNode, selection.anchorOffset), focus: offset(selection.focusNode, selection.focusOffset) };
    });
    const check = async (label: string, suffix: string) => {
      const actual = await read();
      trace.push({ label, suffix, actual });
      expect(actual, `${label}, seed ${seed}`).toEqual({ canonical: original + suffix, text: tail + suffix,
        focused: true, collapsed: true, anchor: tail.length + suffix.length, focus: tail.length + suffix.length });
    };
    try {
      await check('initial', '');
      await page.keyboard.insertText(kept); await check('kept', kept);
      await page.keyboard.insertText(removed); await check('removed', kept + removed);
      await page.keyboard.press('Backspace'); await check('delete', kept);
      await page.keyboard.insertText(ending); await check('burst', kept + ending);
      await page.keyboard.press('ControlOrMeta+z'); await check('undo burst', '');
      await page.keyboard.press('ControlOrMeta+Shift+z'); await check('redo burst', kept + ending);
      await page.keyboard.press('ControlOrMeta+z'); await check('undo before branch', '');
      const branch = ending + 'B';
      await page.keyboard.insertText(branch); await check('branch', branch);
      await page.keyboard.press('ControlOrMeta+Shift+z'); await check('cleared redo', branch);
      await page.keyboard.press('ControlOrMeta+z'); await check('undo branch', '');
      await page.keyboard.press('ControlOrMeta+Shift+z'); await check('redo branch', branch);
      await page.keyboard.press('x'); await check('inverse insertion', branch + 'x');
      await page.keyboard.press('Backspace'); await check('inverse deletion', branch);
      await page.keyboard.press('ControlOrMeta+z'); await check('undo inverse pair', branch);
      await page.keyboard.press('ControlOrMeta+Shift+z'); await check('redo inverse pair', branch);
      await page.clock.runFor(1000);
      await check('delayed callbacks', branch);
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator('#save-status')).toHaveText('已保存');
      expect(await (await download()).text()).toBe(original + branch);
      expect(errors).toEqual([]);
    } catch (error) {
      await testInfo.attach('rapid-live-history-state', { contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ seed, kept, removed, ending, trace, current: await read(), errors }, null, 2)) });
      throw error;
    }
  });
}

test('generated drawer traces preserve independent state, accessibility, and reload preferences', async ({ page, applicationUrl }) => {
  const names = ['folders', 'notes', 'chapters'] as const;
  const expected = { folders: true, notes: true, chapters: true };
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/项目设计.md' }));
  for (let seed = 1; seed <= 8; seed++) {
    await expect(page.locator('.drawer-controls')).toBeVisible();
    let state = seed;
    const before = { ...expected };
    const actions = Array.from({ length: 48 }, () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const name = names[state % names.length];
      expected[name] = !expected[name];
      return name;
    });
    const failures = await page.evaluate(({ names, actions, before, seed }) => {
      const model = { ...before };
      const failures: string[] = [];
      for (const [step, name] of actions.entries()) {
        document.querySelector<HTMLButtonElement>(`[data-drawer-toggle="${name}"]`)!.click();
        model[name] = !model[name];
        for (const panel of names) {
          const button = document.querySelector<HTMLButtonElement>(`[data-drawer-toggle="${panel}"]`)!;
          const drawer = document.querySelector<HTMLElement>(`[data-drawer="${panel}"]`)!;
          const open = model[panel];
          if (button.getAttribute('aria-expanded') !== String(open) || drawer.inert !== !open
            || document.documentElement.getAttribute(`data-${panel}-drawer`) !== (open ? 'open' : 'closed')
            || localStorage.getItem('coral:drawer:v2:' + panel) !== (open ? 'open' : 'closed')) {
            failures.push(`seed=${seed} step=${step} panel=${panel} expected=${open}`);
          }
        }
      }
      return failures;
    }, { names, actions, before, seed });
    expect(failures).toEqual([]);
    await page.reload();
    await expect(page.locator('.drawer-controls')).toBeVisible();
    for (const name of names) {
      await expect(page.locator(`[data-drawer-toggle="${name}"]`)).toHaveAttribute('aria-expanded', String(expected[name]));
    }
  }
});

test('generated confirmation traces require fresh approval and preserve cancelled native forms', async ({ page, applicationUrl }) => {
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文档操作：开发记录');
  const failures = await page.evaluate(async () => {
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="删除文档：开发记录"]')!;
    const form = trigger.form!;
    let approved = 0;
    document.addEventListener('submit', event => {
      if (event.target === form && !event.defaultPrevented) { approved++; event.preventDefault(); }
    });
    const failures: string[] = [];
    for (let seed = 1; seed <= 8; seed++) {
      let state = seed;
      const next = () => state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      for (let step = 0; step < 12; step++) {
        const countBefore = approved;
        form.requestSubmit(trigger);
        const dialog = document.querySelector<HTMLDialogElement>('.confirmation-dialog')!;
        for (let repeat = next() % 4; repeat > 0; repeat--) form.requestSubmit(trigger);
        if (!dialog.open || approved !== countBefore || form.querySelector('[name="confirmed"]')) failures.push(`seed=${seed} step=${step} leaked approval`);
        const buttons = dialog.querySelectorAll<HTMLButtonElement>('button');
        const action = next() % 4;
        if (action === 0) { buttons[1].click(); buttons[1].click(); }
        else if (action === 1) buttons[0].click();
        else if (action === 2) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
        else window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        await Promise.resolve();
        await Promise.resolve();
        if (dialog.open || approved !== countBefore + Number(action === 0) || form.querySelector('[name="confirmed"]') || form.hasAttribute('aria-busy')) failures.push(`seed=${seed} step=${step} stale confirmation state`);
      }
    }
    return failures;
  });
  expect(failures).toEqual([]);
  await expect(page.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
});

test('document stays readable until the edit icon is selected and revalidates the cached browser entry', async ({ page, applicationUrl }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url()));
  const uri = 'coral://vault/default/项目设计.md';
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  await expect(page.locator('[data-inline-edit-trigger]')).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  expect(requests.some(url => /\/editor-[^/]+\.js/.test(url))).toBeFalsy();
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await expect(page.locator('.file-list').getByRole('link', { name: '项目设计', exact: true })).toBeVisible();
  const client = await page.evaluate(() => performance.getEntriesByType('resource')
    .find(entry => entry.name.endsWith('/static/client.js'))?.toJSON());
  expect(client.transferSize).toBeLessThan(1024);
  await page.locator('.file-list').getByRole('link', { name: '项目设计', exact: true }).click();
  await page.locator('[data-inline-edit-trigger] > p').first().click();
  await expect(page.locator('[data-inline-edit-form]')).toBeHidden();
  await page.locator('[data-inline-edit-toggle]').click();
  await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true', { timeout: 15000 });
  await expect(liveEditor(page)).toBeVisible();
  await expect(page.locator('[data-inline-edit-toggle]')).toBeHidden();
  await expect(page.getByRole('link', { name: '返回阅读', exact: true })).toBeVisible();
  expect(requests.some(url => /\/editor-[^/]+\.js/.test(url))).toBeTruthy();
});

test('reading mode keeps the document surface inert', async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/项目设计.md';
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  await page.locator('[data-inline-edit-trigger] > p').first().click();
  await expect(page.locator('[data-inline-edit-form]')).toBeHidden();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: applicationUrl });
  const copy = page.locator('article .code-block-tools button[data-copy]').first();
  const source = await copy.getAttribute('data-copy');
  await copy.focus();
  await page.keyboard.press('Enter');
  await expect(copy).toContainText('已复制');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await expect(page.locator('[data-inline-edit-form]')).toBeHidden();
});

for (const width of [1280, 390]) test(`inline writing keeps the workspace usable without chapter navigation at ${width}px`, async ({ page, applicationUrl }) => {
  await page.setViewportSize({ width, height: 900 });
  const uri = 'coral://vault/default/项目设计.md';
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  await expect(page.locator('[data-drawer="chapters"]')).toBeVisible();
  await openInlineEditor(page);
  await expect(page.locator('[data-drawer="chapters"]')).toBeHidden();
  await expect(page.locator('[data-drawer-toggle="chapters"]')).toBeHidden();
  const workspace = page.locator('.workspace');
  const bounds = (await workspace.boundingBox())!;
  expect(bounds.x + bounds.width).toBeCloseTo(width, 0);
  expect(bounds.width).toBeGreaterThan(width / 2);
  const header = (await page.locator('.topbar').boundingBox())!;
  expect(header.height).toBeLessThan(450);
  await setDocumentProperties(page, '');
  await page.getByRole('button', { name: '专注模式', exact: true }).click();
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('.reading-notes')).toBeHidden();
  await expect(page.locator('.drawer-controls')).toBeHidden();
  const focused = (await workspace.boundingBox())!;
  expect(focused.x).toBe(0);
  expect(focused.width).toBeCloseTo(width, 0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.locator('.reading-notes')).toBeVisible();
  await expect(page.locator('[data-drawer="chapters"]')).toBeHidden();
  expect((await workspace.boundingBox())!.width).toBeCloseTo(bounds.width, 0);
});

test('inline writing suspends reading update notices through save', async ({ page, applicationUrl }) => {
  const created = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title: 'Inline save version', content: '# Inline save version\n\nOriginal.' },
    headers: { Accept: 'application/json' },
  });
  expect(created.ok()).toBeTruthy();
  const uri = (await created.json()).uri as string;
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  await openInlineEditor(page);
  const editor = liveEditor(page);
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText(' Updated.');
  const response = page.waitForResponse(response => response.url().endsWith('/edit') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const saved = await response;
  expect(saved.ok()).toBeTruthy();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  let checks = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/document/version') checks++; });
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  expect(checks).toBe(0);
  await expect(page.locator('[data-reading-update]')).toBeHidden();
});

test('formula batches keep navigation responsive, restore reading position and finish before printing', async ({ page, applicationUrl, applicationDirectory }) => {
  test.setTimeout(60000);
  const body = Array.from({ length: 100 }, (_, n) => `## Section ${n}\n\n  Inline $x_i+y_i$ and a formula.\n\n$$\n\\frac{e^{x_i}}{\\sum_j e^{x_j}}\n$$\n\n${'Paragraph content. '.repeat(30)}\n\n`).join('');
  writeFileSync(join(applicationDirectory, 'obsdian/default/formulas.md'), '---\ntitle: Formulas\n---\n# Formulas\n\n' + body);
  const target = applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/formulas.md' });
  await page.goto(target);
  await expect(page.locator('[data-math-rendered]')).toHaveCount(200);
  await page.locator('#section-60').scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollBy(0, 80));
  await page.waitForTimeout(100);
  await expect.poll(() => page.evaluate(uri => JSON.parse(localStorage.getItem('coral:reading-position:' + uri) ?? 'null')?.heading, 'coral://vault/default/formulas.md')).toBeTruthy();
  const positionHeading = await page.evaluate(uri => JSON.parse(localStorage.getItem('coral:reading-position:' + uri) ?? 'null')?.heading as string, 'coral://vault/default/formulas.md');
  const position = await page.locator('#' + positionHeading).evaluate(el => el.getBoundingClientRect().top);
  await openInlineEditor(page);
  await expect(liveEditor(page)).toBeVisible({ timeout: 15000 });
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await expect(page.locator('[data-math-rendered]')).toHaveCount(200);
  await expect(page.locator('article[data-inline-edit-trigger]')).toBeVisible();
  await expect.poll(async () => Math.abs(await page.locator('#' + positionHeading).evaluate(el => el.getBoundingClientRect().top) - position)).toBeLessThan(10);
  await page.reload();
  await expect(page.locator('[data-math-rendered] .katex').first()).toBeAttached();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('[data-math-rendered]')).toHaveCount(200);
  await openInlineEditor(page);
  await expect(liveEditor(page)).toBeVisible({ timeout: 15000 });
  const editor = liveEditor(page);
  const replacement = '# Replacement\n\n$z^2$';
  await editor.focus();
  await editor.press('ControlOrMeta+A');
  await page.keyboard.insertText(replacement);
  await expect.poll(() => editorContent(page)).toBe('---\ntitle: Formulas\n---\n' + replacement + '\n');
  await expect(liveEditor(page).locator('[data-math-rendered]')).toHaveCount(1);
  await expect(liveEditor(page)).not.toContainText('Section 60');
  expect(await liveEditor(page).locator('[data-tex]').getAttribute('data-tex')).toBe('z^2');
});

interface DelayedMathInput { name: string; event: string; key?: string; press?: string }
interface DelayedMathTrace {
  inputs: Array<{ type: string; key: string | null; trusted: boolean; completed: number }>;
  ready: Array<{ root: string; inputs: number }>;
}

const delayedMathInputs: DelayedMathInput[] = [
  { name: 'wheel', event: 'wheel' },
  { name: 'touch', event: 'touchstart' },
  { name: 'pointer', event: 'pointerdown' },
  ...['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].map(key => ({ name: key, event: 'keydown', key, press: key })),
  { name: 'Space', event: 'keydown', key: ' ', press: 'Space' },
];
const delayedMathCases: Array<{ name: string; phase: 'before' | 'after' | 'other-root'; input?: DelayedMathInput }> = [
  { name: 'no input', phase: 'before' },
  { name: 'ordinary key', phase: 'before', input: { name: 'letter', event: 'keydown', key: 'a', press: 'a' } },
  ...delayedMathInputs.flatMap(input => (['before', 'after'] as const).map(phase => ({ name: input.name + ' ' + phase, phase, input }))),
  { name: 'unrelated math root', phase: 'other-root' },
];

async function delayedMathCheckpoint(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return page.evaluate(() => ({
    y: scrollY,
    savedTop: document.querySelector('#saved-chapter')!.getBoundingClientRect().top,
    formulaHeight: document.querySelector<HTMLElement>('[data-tex]')!.getBoundingClientRect().height,
    uri: document.querySelector<HTMLElement>('article')!.dataset.readingDocument,
    timeOrigin: performance.timeOrigin,
    trace: structuredClone((window as unknown as { delayedMathTrace: DelayedMathTrace }).delayedMathTrace),
  }));
}

async function enterDelayedMathInput(page: Page, input: DelayedMathInput) {
  const point = await page.evaluate(() => {
    const article = document.querySelector('article')!;
    const bounds = article.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = document.querySelector('.topbar')!.getBoundingClientRect().bottom + 160;
    return { x, y, inArticle: article.contains(document.elementFromPoint(x, y)) };
  });
  expect(point.inArticle).toBe(true);
  if (input.name === 'wheel') {
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 480);
  } else if (input.name === 'touch') await page.touchscreen.tap(point.x, point.y);
  else if (input.name === 'pointer') await page.mouse.click(point.x, point.y);
  else await page.keyboard.press(input.press!);
  let previous = Number.NaN, stable = 0;
  await expect.poll(async () => {
    const current = await page.evaluate(() => scrollY);
    stable = current === previous ? stable + 1 : 0;
    previous = current;
    return stable;
  }).toBeGreaterThanOrEqual(2);
  const checkpoint = await delayedMathCheckpoint(page);
  expect(checkpoint.trace.inputs.some(event => event.type === input.event && event.key === (input.key ?? null) && event.trusted)).toBe(true);
  return checkpoint;
}

test.describe('generated delayed math reading ownership', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true, reducedMotion: 'reduce' });
  for (const sample of delayedMathCases) test(sample.name, async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
    const paragraphs = Array.from({ length: 36 }, (_, index) => `Paragraph ${index}. ${'Keep this reading location and its text. '.repeat(8)}`).join('\n\n');
    const source = '---\ntitle: Delayed math reading\n---\n# Delayed math reading\n\n' + paragraphs
      + '\n\n## Saved chapter\n\n' + paragraphs + '\n\n## Later chapter\n\n' + paragraphs
      + '\n\n$$\n\\frac{1}{1+x^2}\n$$\n\n' + paragraphs;
    const path = join(applicationDirectory, 'obsdian/default/delayed-math.md');
    writeFileSync(path, source);
    const uri = 'coral://vault/default/delayed-math.md';
    await page.addInitScript(uri => {
      localStorage.setItem('coral:reading-position:' + uri, JSON.stringify({ heading: 'saved-chapter', offset: -96, y: 0 }));
      const trace: DelayedMathTrace = { inputs: [], ready: [] };
      (window as unknown as { delayedMathTrace: DelayedMathTrace }).delayedMathTrace = trace;
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.addEventListener(type, event => {
        trace.inputs.push({ type, key: event instanceof KeyboardEvent ? event.key : null, trusted: event.isTrusted,
          completed: trace.ready.filter(entry => entry.root === 'document').length });
      }, { capture: true, passive: true });
      document.addEventListener('coral:math-ready', event => {
        const root = (event as CustomEvent<{ root: ParentNode }>).detail.root;
        trace.ready.push({ root: root === document ? 'document' : 'other', inputs: trace.inputs.length });
      });
    }, uri);
    let release!: () => void, requested!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const katexRequested = new Promise<void>(resolve => { requested = resolve; });
    await page.route('**/static/chunks/katex-*.js', async route => { requested(); await pending; await route.continue(); });
    const errors: string[] = [];
    const record: Record<string, unknown> = { sample };
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }), { waitUntil: 'domcontentloaded' });
      await katexRequested;
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(() => page.locator('#saved-chapter').evaluate(element => Math.abs(element.getBoundingClientRect().top - 96))).toBeLessThan(1);
      await expect(page.locator('[data-math-rendered]')).toHaveCount(0);
      await page.evaluate(() => {
        document.documentElement.style.overflowAnchor = 'none';
        const formula = document.querySelector<HTMLElement>('[data-tex]')!;
        formula.style.height = '96px'; formula.style.overflow = 'hidden'; formula.style.display = 'block'; formula.style.boxSizing = 'border-box';
      });
      const initial = await delayedMathCheckpoint(page);
      record.initial = initial;
      expect(initial.trace.ready).toEqual([]);
      expect(initial.trace.inputs).toEqual([]);
      expect(initial.formulaHeight).toBe(96);
      expect(initial.y).toBeGreaterThan(500);
      let navigations = 0;
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
      await page.evaluate(() => {
        const preceding = document.querySelector<HTMLElement>('#saved-chapter')!.previousElementSibling as HTMLElement;
        if (getComputedStyle(preceding).paddingBottom !== '0px') throw new Error('The reading fixture requires zero initial paragraph padding');
        preceding.style.paddingBottom = '320px';
      });
      const shifted = await delayedMathCheckpoint(page);
      record.shifted = shifted;
      expect(shifted.y).toBe(initial.y);
      expect(Math.abs(shifted.savedTop - 416)).toBeLessThan(1);
      let beforeCompletion = shifted;
      if (sample.phase === 'before' && sample.input) {
        beforeCompletion = await enterDelayedMathInput(page, sample.input);
        expect(beforeCompletion.trace.inputs.every(event => event.completed === 0)).toBe(true);
      } else if (sample.phase === 'other-root') {
        await page.evaluate(() => {
          const preview = document.createElement('section'); preview.id = 'delayed-math-other'; preview.hidden = true; document.body.append(preview);
          document.dispatchEvent(new CustomEvent('coral:math-ready', { detail: { root: preview } }));
        });
        beforeCompletion = await delayedMathCheckpoint(page);
        record.otherRoot = beforeCompletion;
        expect(beforeCompletion.trace.ready).toEqual([{ root: 'other', inputs: 0 }]);
        expect(beforeCompletion.y, 'Unrelated math completion must not move the document viewport').toBe(shifted.y);
      }
      record.beforeCompletion = beforeCompletion;
      expect(beforeCompletion.trace.ready.some(event => event.root === 'document')).toBe(false);
      release();
      await expect(page.locator('[data-math-rendered]')).toHaveCount(1);
      await page.waitForFunction(() => (window as unknown as { delayedMathTrace: DelayedMathTrace }).delayedMathTrace.ready.some(event => event.root === 'document'));
      const completed = await delayedMathCheckpoint(page);
      record.completed = completed;
      expect(completed.formulaHeight).toBe(96);
      expect(completed.trace.ready.filter(event => event.root === 'document')).toEqual([{ root: 'document', inputs: beforeCompletion.trace.inputs.length }]);
      if (sample.phase === 'before' && sample.input && sample.input.name !== 'letter') {
        expect(completed.y, 'Late document math completion must keep the viewport owned by earlier input').toBe(beforeCompletion.y);
      } else expect(Math.abs(completed.savedTop - 96), 'Document math completion must restore the saved heading without earlier navigation input').toBeLessThan(1);
      if (sample.phase === 'after' && sample.input) {
        const afterInput = await enterDelayedMathInput(page, sample.input);
        record.afterInput = afterInput;
        expect(afterInput.trace.inputs.every(event => event.completed === 1)).toBe(true);
      }
      const final = await delayedMathCheckpoint(page);
      record.final = final;
      expect(final.uri).toBe(uri);
      expect(final.timeOrigin).toBe(initial.timeOrigin);
      expect(navigations).toBe(0);
      expect(errors).toEqual([]);
      expect(readFileSync(path, 'utf8')).toBe(source);
    } finally {
      release();
      await testInfo.attach('delayed-math-checkpoints', { body: JSON.stringify({ ...record, errors }, null, 2), contentType: 'application/json' });
    }
  });
});

test('early input stays editable after its script is ready', async ({ page, applicationUrl }) => {
  const listing = await (await page.request.get(applicationUrl + '/api/documents?vault=default')).json();
  const document = listing.documents.find((item: { title: string }) => item.title === '项目设计');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/static/client.js', async route => { await pending; await route.continue(); });
  try {
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: document.uri }), { waitUntil: 'commit' });
    await expect(page.getByRole('button', { name: '加粗', exact: true })).toBeDisabled();
    await page.getByRole('textbox', { name: 'Markdown 正文', exact: true }).fill('Typed before the editor loaded.');
    release();
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
    await expect(liveEditor(page)).toBeVisible();
    await expect(liveEditor(page)).toHaveText('Typed before the editor loaded.');
    expect(await editorContent(page)).toBe('Typed before the editor loaded.');
    await expect(page.getByRole('button', { name: '加粗', exact: true })).toBeEnabled();
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    await expect(page.locator('button[data-mode]')).toHaveCount(0);
  } finally { release(); }
});

async function expectSimpleWorkspace(page: Page, scopedSearch = false) {
  const sidebar = page.getByRole('complementary', { name: '知识库导航' });
  const search = page.getByRole('search');
  await expect(sidebar).toHaveCount(1);
  await expect(search).toHaveCount(1);
  await expect(sidebar.getByRole('search')).toHaveCount(1);
  await expect(search.getByRole('searchbox', { name: '搜索知识库' })).toBeVisible();
  await expect(search.getByRole('button', { name: '搜索', exact: true })).toBeVisible();
  await expect(search.locator('input[name="vault"]')).toHaveCount(0);
  await expect(search.getByRole('combobox', { name: '搜索范围' })).toHaveCount(scopedSearch ? 1 : 0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('workspace navigation switches Vaults and uses one global search form', async ({ page, applicationUrl }, testInfo) => {
  const created = await page.request.post(applicationUrl + '/vaults/new', { form: { name: 'research' }, maxRedirects: 0 });
  expect(created.status()).toBe(303);
  for (const [vault, title] of [['default', '默认库记录'], ['research', '研究记录']]) {
    await page.request.post(applicationUrl + '/new', { form: { vault, title, content: '跨知识库检索样例' } });
  }
  await page.goto(applicationUrl + '/?vault=default');
  await expectSimpleWorkspace(page);
  const sidebar = page.getByRole('complementary', { name: '知识库导航' });
  await openActions(page, '切换知识库');
  const selected = sidebar.getByRole('link', { name: '打开知识库：default', exact: true });
  await expect(selected).toHaveAttribute('aria-current', 'true');
  const sidebarBox = (await sidebar.boundingBox())!;
  const contentBox = (await page.locator('.file-list').boundingBox())!;
  expect(contentBox.x).toBeGreaterThan(sidebarBox.x + sidebarBox.width);
  expect(contentBox.y).toBeLessThan(130);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('workspace-directory.png'), fullPage: true });
  await sidebar.getByRole('link', { name: '打开知识库：research', exact: true }).click();
  await expect(page.getByRole('link', { name: '研究记录', exact: true })).toBeVisible();
  await openActions(page, '切换知识库');
  await expect(sidebar.getByRole('link', { name: '打开知识库：research', exact: true })).toHaveAttribute('aria-current', 'true');
  await page.getByRole('searchbox', { name: '搜索知识库' }).fill('跨知识库检索样例');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expectSimpleWorkspace(page, true);
  await expect(page.getByRole('combobox', { name: '搜索范围' })).toHaveValue('');
  await expect(page.locator('.result-item')).toHaveCount(2);
  await page.getByRole('combobox', { name: '搜索范围' }).selectOption('research');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.result-item')).toHaveCount(1);
  await page.locator('.result-item').getByRole('link', { name: '研究记录', exact: true }).click();
  await expectSimpleWorkspace(page);
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: '回收站', exact: true })).toHaveAttribute('href', '/trash?vault=research');
  await page.screenshot({ path: testInfo.outputPath('workspace-document.png'), fullPage: true });
});

test('find notes across Vaults, distinguish duplicate titles and open their directory', async ({ page, applicationUrl, applicationDirectory }) => {
  const root = join(applicationDirectory, 'obsdian/default');
  for (const folder of ['课程/基础', '课程/进阶']) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, '10.md'), '---\ntitle: 注意力机制\n---\n# 注意力机制\n\n目录定位样例');
  }
  await page.request.post(applicationUrl + '/vaults/new', { form: { name: 'research' } });
  await page.request.post(applicationUrl + '/new', { form: { vault: 'research', title: '注意力机制', content: '目录定位样例' } });
  await page.goto(applicationUrl);
  await expectSimpleWorkspace(page);
  await page.getByRole('searchbox', { name: '搜索知识库' }).fill('目录定位样例');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.result-item')).toHaveCount(3);
  await expectSimpleWorkspace(page, true);
  await expect(page.getByRole('combobox', { name: '搜索范围' })).toHaveValue('');
  const advanced = page.locator('.result-item').filter({ hasText: '课程/进阶/10.md' });
  await expect(advanced.locator('.result-location')).toHaveText('default / 课程/进阶/10.md');
  await page.getByRole('combobox', { name: '搜索范围' }).selectOption('research');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.result-item')).toHaveCount(1);
  await expect(page.locator('.result-location')).toContainText('research /');
  await page.getByRole('combobox', { name: '搜索范围' }).selectOption('');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await advanced.locator('.result-location').click();
  expect(new URL(page.url()).searchParams.get('directory')).toBe('课程/进阶');
  await expect(page.locator('.file-list li:target .page-link')).toHaveText('注意力机制');
  await page.goto(applicationUrl + '/search');
  await expect(page.getByText('没有找到匹配的内容。', { exact: true })).toHaveCount(0);
});

test('navigate a dense directory and return from editing without losing the current note', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const folder = '学习资料/长课程';
  const root = join(applicationDirectory, 'obsdian/default', folder);
  mkdirSync(join(root, '空文件夹'), { recursive: true });
  writeFileSync(join(root, 'index.md'), '---\ntitle: 课程目录\n---\n# 课程目录\n\n开始阅读。');
  for (let i = 1; i <= 36; i++) {
    const title = i === 31 || i === 32 ? '重复标题' : `第 ${i} 节 · 长标题中的目录导航与笔记定位`;
    writeFileSync(join(root, `${i}.md`), `---\ntitle: ${title}\n---\n# ${title}\n\n课程内容。\n\n## 机制\n\n${'解释原理与示例。\n\n'.repeat(8)}`);
  }
  const uri = `coral://vault/default/${folder.split('/').map(encodeURIComponent).join('/')}/35.md`;
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  await expectSimpleWorkspace(page);
  const nav = page.getByRole('navigation', { name: '文末阅读导航', exact: true });
  await expect(nav.locator('[rel="prev"] .reading-title')).toHaveText('第 34 节 · 长标题中的目录导航与笔记定位');
  await expect(nav.locator('[rel="next"] .reading-title')).toHaveText('第 36 节 · 长标题中的目录导航与笔记定位');
  await nav.locator('[rel="prev"]').click();
  await expect(page.locator('.page-head h1')).toHaveText('第 34 节 · 长标题中的目录导航与笔记定位');
  await nav.locator('[rel="next"]').click();
  await expect(page.locator('.page-head h1')).toHaveText('第 35 节 · 长标题中的目录导航与笔记定位');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('dense-directory-reading.png') });
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await expect(page.locator('.file-list li:target .page-link')).toHaveText('第 35 节 · 长标题中的目录导航与笔记定位');
  for (const filename of ['31.md', '32.md']) {
    const row = page.locator(`.file-list li[data-document-uri$="/${filename}"]`);
    await expect(row.getByRole('link', { name: '重复标题', exact: true })).toBeVisible();
    await expect(row).toContainText(filename);
  }
  await page.locator('.file-list li[data-document-uri$="/10.md"] .page-link').click();
  await expect(page.locator('.page-head h1')).toHaveText('第 10 节 · 长标题中的目录导航与笔记定位');
  await openInlineEditor(page);
  await expectSimpleWorkspace(page);
  await expect(page.getByRole('navigation', { name: '目录树', exact: true }).locator('[aria-current="page"]')).toHaveAttribute('href', /directory=/);
  await replaceLiveMarkdown(liveEditor(page), '# 更新后的正文\n\n已修改并保存。');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await expect(page.locator('article')).toContainText('已修改并保存。');
  const tree = page.getByRole('navigation', { name: '目录树', exact: true });
  await tree.getByRole('link', { name: '打开文件夹：学习资料/长课程/空文件夹', exact: true }).click();
  await expect(page.getByText('此目录暂无文档。', { exact: true })).toBeVisible();
  await tree.getByRole('link', { name: '打开文件夹：学习资料/长课程', exact: true }).click();
  await expect(page.locator('.file-list li .page-link').first()).toHaveText('课程目录');
  await expect(tree.getByRole('link', { name: /^打开笔记/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('dense-directory-list.png') });
});

test('workspace separates folder navigation, article outline and reading at desktop widths', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const folder = '推理系统/注意力机制';
  const root = join(applicationDirectory, 'obsdian/default');
  for (const directory of [folder, '推理系统/模型执行', '推理系统/并行计算']) mkdirSync(join(root, directory), { recursive: true });
  const titles = ['从一次请求看推理链路', 'Prefill 和 Decode', '注意力计算中的数据流', '为什么要缓存 K 和 V', '连续批处理如何工作', '分页管理 KV Cache', 'KV Cache 的容量与带宽', '一次 Decode 的访存过程', '多请求如何共享显存', '量化缓存的收益与代价', '前缀缓存的复用边界', '如何定位性能瓶颈'];
  const body = '# KV Cache 的容量与带宽\n\n一次解码只生成一个新 token，却要读取前面所有 token 的 K 和 V。上下文越长，需要读回的数据越多。\n\n## 先看一次 Decode\n\n模型为新 token 计算 Query，再把它与已有的 Key 做注意力计算。Value 按注意力权重汇总，结果继续进入下一层。缓存省去了旧 token 的重复计算，也带来了持续的内存读取。\n\n## 两个不同的限制\n\n| 限制 | 影响 |\n| --- | --- |\n| 容量 | 同时能容纳多少请求和上下文 |\n| 带宽 | 每一步解码要花多久读回缓存 |\n\n扩大批次能摊薄权重读取成本，同时也会增加缓存占用。因此，评估吞吐量时需要同时观察请求长度、批次大小和实际带宽。';
  titles.forEach((title, index) => writeFileSync(join(root, folder, `${index + 1}.md`), `---\ntitle: ${title}\n---\n${index === 6 ? body : `# ${title}\n\n${['从具体请求出发，追踪计算和数据流。', '理解机制，再比较适用条件。', '把计算、存储和调度放在一起看。'][index % 3]}`}`));
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/' + folder.split('/').map(encodeURIComponent).join('/') + '/7.md' }));
  for (const width of [1280, 1600]) {
    await page.setViewportSize({ width, height: 960 });
    const tree = page.getByRole('navigation', { name: '目录树', exact: true });
    await expect(tree.locator('[aria-current="page"]')).toContainText('注意力机制');
    await expectSimpleWorkspace(page);
    await expect(page.locator('article')).toContainText('两个不同的限制');
    const sidebar = (await page.getByRole('complementary', { name: '知识库导航' }).boundingBox())!;
    const notes = (await page.getByRole('complementary', { name: '笔记导航' }).boundingBox())!;
    const article = (await page.locator('article').boundingBox())!;
    const outline = (await page.getByRole('complementary', { name: '文章导航' }).boundingBox())!;
    expect(notes.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
    expect(outline.x).toBeGreaterThanOrEqual(notes.x + notes.width);
    expect(article.x).toBeGreaterThan(outline.x + outline.width);
    expect(article.width).toBeGreaterThan(680);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath(`workspace-reading-${width}.png`) });
  }
});

test('article outline stays beside reading, supports keyboard jumps and tracks the current chapter', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const root = join(applicationDirectory, 'obsdian/default');
  mkdirSync(join(root, '学习笔记'));
  const sections = Array.from({ length: 32 }, (_, i) => `## 第 ${i + 1} 章\n\n${'章节正文用于验证目录跳转与阅读位置。\n\n'.repeat(5)}${i === 0 ? '### 子章节 **重点**\n\n层级结构应当清晰。\n\n' : ''}`).join('');
  writeFileSync(join(root, '学习笔记/outline.md'), '# 侧边目录示例\n\n开头介绍。\n\n' + sections + '\n## 重复标题\n\n重复一。\n\n## 重复标题\n\n重复二。\n\n```md\n## 代码不应进入目录\n```');
  const url = applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/' + encodeURIComponent('学习笔记') + '/outline.md', return_to: '/search?q=目录&cursor=20' });
  await page.goto(url);
  const toc = page.getByRole('navigation', { name: '文章目录', exact: true });
  const navigation = page.getByRole('complementary', { name: '知识库导航' });
  const outline = page.getByRole('complementary', { name: '文章导航' });
  await expect(outline).toHaveCount(1);
  await expect(outline.getByRole('navigation', { name: '文章目录', exact: true })).toHaveCount(1);
  await expect(navigation.getByRole('navigation', { name: '文章目录', exact: true })).toHaveCount(0);
  await expect(outline.getByRole('navigation', { name: '目录树', exact: true })).toHaveCount(0);
  await expect(toc.getByRole('link')).toHaveCount(35);
  await expect(toc.getByRole('link', { name: '子章节 重点', exact: true })).toBeVisible();
  await expect(toc).not.toContainText('代码不应进入目录');
  for (const width of [1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expectSimpleWorkspace(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    const sidebar = (await navigation.boundingBox())!;
    const article = (await page.locator('article').boundingBox())!;
    const outlineBox = (await outline.boundingBox())!;
    expect(outlineBox.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
    expect(article.x).toBeGreaterThan(outlineBox.x + outlineBox.width);
    expect(article.width).toBeGreaterThan(500);
    await expect(page.getByRole('link', { name: '打开文件夹：学习笔记', exact: true })).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('article-outline-layout.png') });
  const outlineTop = (await outline.boundingBox())!.y;
  const chapter = toc.getByRole('link', { name: '第 20 章', exact: true });
  await chapter.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).hash).toBe('#' + encodeURIComponent('第-20-章'));
  await expect(chapter).toHaveAttribute('aria-current', 'location');
  const target = page.locator('article h2').filter({ hasText: /^第 20 章$/ });
  expect(await target.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThan(80);
  expect(await target.evaluate(element => element.getBoundingClientRect().top)).toBeLessThan(180);
  expect(new URL(page.url()).searchParams.get('return_to')).toBe('/search?q=目录&cursor=20');
  await page.locator('article h2').filter({ hasText: /^第 27 章$/ }).evaluate(element => element.scrollIntoView());
  const later = toc.getByRole('link', { name: '第 27 章', exact: true });
  await expect(later).toHaveAttribute('aria-current', 'location');
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(1000);
  expect((await outline.boundingBox())!.y).toBeCloseTo(outlineTop, 0);
  await expect(outline).toBeInViewport();
  const navBox = (await toc.boundingBox())!, linkBox = (await later.boundingBox())!;
  expect(linkBox.y).toBeGreaterThanOrEqual(navBox.y);
  expect(linkBox.y + linkBox.height).toBeLessThanOrEqual(navBox.y + navBox.height + 1);
  await page.screenshot({ path: testInfo.outputPath('article-outline-reading.png') });
  await page.setViewportSize({ width: 1280, height: 300 });
  await expect(later).toHaveAttribute('aria-current', 'location');
  await expect.poll(() => later.evaluate(link => {
    const viewport = link.closest('.article-toc-scroll')!.getBoundingClientRect();
    const bounds = link.getBoundingClientRect();
    return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom + 1;
  })).toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 900 });
  const duplicates = toc.getByRole('link', { name: '重复标题', exact: true });
  expect(await duplicates.nth(0).getAttribute('href')).not.toBe(await duplicates.nth(1).getAttribute('href'));
  await duplicates.nth(1).click();
  await expect(duplicates.nth(1)).toHaveAttribute('aria-current', 'location');
  await page.goBack();
  await expect(chapter).toHaveAttribute('aria-current', 'location');
  const toggle = page.getByRole('button', { name: '收起章节', exact: true });
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toc).toBeHidden();
  await expect(page.getByRole('button', { name: '展开章节', exact: true })).toBeFocused();
  await expect(page.getByRole('navigation', { name: '目录树', exact: true })).toBeVisible();
});

test('note sidebar shows ordered siblings, selects the bilingual note and scrolls independently', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const folder = '课程 空格';
  const root = join(applicationDirectory, 'obsdian/default', folder);
  mkdirSync(join(root, '子目录'), { recursive: true });
  const chapterBody = '# Note\n\n## First\n\n' + 'A paragraph for reading.\n\n'.repeat(30) + '## Second\n\n' + 'More content.\n\n'.repeat(30);
  writeFileSync(join(root, 'index.md'), '---\ntitle: 从这里开始\n---\n' + chapterBody);
  for (let i = 1; i <= 90; i++) {
    writeFileSync(join(root, `${i}.md`), `---\ntitle: ${i === 74 || i === 75 ? '重复标题' : `第 ${i} 篇笔记`}\n---\n${chapterBody}`);
  }
  const group = '00000000-0000-4000-8000-000000000075';
  writeFileSync(join(root, '75.md'), `---\ntitle: 重复标题\ncoral_note_id: ${group}\ncoral_language: zh\ncoral_primary: true\n---\n${chapterBody}`);
  writeFileSync(join(root, '75.en.md'), `---\ntitle: English note\ncoral_note_id: ${group}\ncoral_language: en\ncoral_primary: false\n---\n${chapterBody}`);
  writeFileSync(join(root, '子目录/child.md'), '---\ntitle: 不应混入的子目录笔记\n---\nChild');
  const target = applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/' + encodeURIComponent(folder) + '/75.md', return_to: '/search?q=Note&vault=default&cursor=20' });
  await page.goto(target);
  const notes = page.getByRole('navigation', { name: '当前文件夹笔记', exact: true });
  await expect(notes.getByRole('link')).toHaveCount(91);
  expect((await notes.locator('a > span').allTextContents()).slice(0, 12)).toEqual(['从这里开始', ...Array.from({ length: 11 }, (_, i) => `第 ${i + 1} 篇笔记`)]);
  await expect(notes).not.toContainText('不应混入的子目录笔记');
  await expect(notes).not.toContainText('English note');
  const current = notes.locator('[aria-current="page"]');
  await expect(current).toHaveAttribute('title', '75.md');
  await expect(notes.getByRole('link', { name: '打开笔记：重复标题（74.md）', exact: true })).toHaveText('重复标题74.md');
  await expect(notes.getByRole('link', { name: '打开笔记：重复标题（75.md）', exact: true })).toHaveText('重复标题75.md');
  const container = (await notes.boundingBox())!, selected = (await current.boundingBox())!;
  expect(selected.y).toBeGreaterThanOrEqual(container.y);
  expect(selected.y + selected.height).toBeLessThanOrEqual(container.y + container.height + 1);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.screenshot({ path: testInfo.outputPath('folder-notes-chapters.png') });
  const oldScroll = await notes.evaluate(element => element.scrollTop);
  const box = (await notes.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => notes.evaluate(element => element.scrollTop)).toBeGreaterThan(oldScroll);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.getByRole('link', { name: '切换到英文', exact: true }).click();
  await expect(current).toHaveAttribute('title', '75.md');
  const next = notes.getByRole('link', { name: '打开笔记：第 76 篇笔记', exact: true });
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(current).toHaveAttribute('title', '76.md');
  const returnTo = new URL(new URL(page.url()).searchParams.get('return_to')!, applicationUrl);
  expect(Object.fromEntries(returnTo.searchParams)).toEqual({ q: 'Note', vault: 'default', cursor: '20' });
  await page.getByRole('link', { name: '返回搜索', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('cursor')).toBe('20');
  await page.goto(target);
  writeFileSync(join(root, '76.md'), '---\ntitle: Updated note\n---\nUpdated');
  await page.reload();
  await expect(notes.getByRole('link', { name: '打开笔记：Updated note', exact: true })).toBeAttached();
  await expect(notes.getByRole('link', { name: '打开笔记：第 76 篇笔记', exact: true })).toHaveCount(0);
});

test('three direct sidebar buttons restore the three columns and toggle each with one click', async ({ page, applicationUrl }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.addInitScript(() => {
    for (const name of ['folders', 'notes', 'chapters']) localStorage.setItem('coral:drawer:' + name, 'closed');
  });
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/项目设计.md' }));
  const controls = page.getByRole('group', { name: '侧栏', exact: true });
  await expect(controls.getByRole('button')).toHaveText(['目录', '笔记', '章节']);
  await expect(controls.getByRole('checkbox')).toHaveCount(0);
  await expect(controls.locator('details')).toHaveCount(0);
  const originalWidth = (await page.locator('article').boundingBox())!.width;
  await page.screenshot({ path: testInfo.outputPath('three-columns.png') });
  const panels = [
    ['目录', '#folder-drawer', '目录树'], ['笔记', '#note-drawer', '当前文件夹笔记'], ['章节', '#chapter-drawer', '文章目录'],
  ];
  for (let i = 0; i < panels.length; i++) {
    const [name, panel, content] = panels[i];
    const toggle = controls.getByRole('button', { name: '收起' + name, exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('navigation', { name: content, exact: true })).toBeVisible();
    await toggle.click();
    const reopen = controls.getByRole('button', { name: '展开' + name, exact: true });
    await expect(reopen).toBeFocused();
    await expect(reopen).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('navigation', { name: content, exact: true })).toBeHidden();
    await expect(page.locator(panel)).toHaveAttribute('inert', '');
    await expect.poll(async () => (await page.locator(panel).boundingBox())!.width).toBe(0);
    for (const [, , other] of panels.slice(i + 1)) {
      await expect(page.getByRole('navigation', { name: other, exact: true })).toBeVisible();
    }
  }
  expect((await page.locator('article').boundingBox())!.width).toBeGreaterThan(originalWidth + 300);
  await page.screenshot({ path: testInfo.outputPath('collapsed-columns.png') });
  await controls.getByRole('button', { name: '展开笔记', exact: true }).press('Space');
  await expect(page.getByRole('navigation', { name: '当前文件夹笔记', exact: true })).toBeVisible();
  await expect(controls.getByRole('button', { name: '收起笔记', exact: true })).toBeFocused();
  await page.reload();
  await expect(controls.getByRole('button', { name: '展开目录', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(controls.getByRole('button', { name: '展开章节', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(controls.getByRole('button', { name: '收起笔记', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await controls.getByRole('button', { name: '展开目录', exact: true }).press('Enter');
  await controls.getByRole('button', { name: '展开章节', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '目录树', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '文章目录', exact: true })).toBeVisible();
  await controls.getByRole('button', { name: '收起目录', exact: true }).click();
  await openInlineEditor(page);
  await expect(controls.getByRole('button')).toHaveCount(2);
  await expect(controls.getByRole('button', { name: '展开目录', exact: true })).toBeVisible();
  await controls.getByRole('button', { name: '展开目录', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '目录树', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await page.getByRole('navigation', { name: '当前文件夹笔记', exact: true }).getByRole('link', { name: '打开笔记：开发记录', exact: true }).click();
  await expect(controls.getByRole('button')).toHaveText(['目录', '笔记', '章节']);
  const folder = (await page.locator('.sidebar').boundingBox())!;
  const notes = (await page.locator('.reading-notes').boundingBox())!;
  const chapters = (await page.locator('.reading-outline').boundingBox())!;
  const article = (await page.locator('article').boundingBox())!;
  expect(notes.x).toBeGreaterThanOrEqual(folder.x + folder.width);
  expect(chapters.x).toBeGreaterThanOrEqual(notes.x + notes.width);
  expect(article.x).toBeGreaterThan(chapters.x + chapters.width);
  expect(chapters.width).toBeGreaterThan(100);
  await expect(page.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('link')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('three-columns-without-headings.png') });
});

test('direct sidebar buttons work when browser storage is unavailable', async ({ page, applicationUrl }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage disabled'); } }));
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/项目设计.md' }));
  await page.getByRole('button', { name: '收起笔记', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '当前文件夹笔记', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '展开笔记', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '当前文件夹笔记', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '当前文件夹笔记', exact: true }).getByRole('link', { name: '打开笔记：开发记录', exact: true }).click();
  await expect(page.locator('.page-head h1')).toHaveText('开发记录');
});

test('closed reading columns stay hidden before the main script loads in both language directions', async ({ page, applicationUrl }, testInfo) => {
  const source = await createLanguageFixture(page, applicationUrl);
  const response = await page.request.post(applicationUrl + '/languages/new', { form: {
    uri: source.uri, version: source.version, source_language: 'zh', language: 'en',
    title: 'English column fixture', content: '# English column fixture\n\n## Chapter\n\nA stable reading layout.',
  }, headers: { Accept: 'application/json' } });
  expect(response.ok()).toBeTruthy();
  const english = await response.json();
  await page.goto(applicationUrl + source.url);
  await page.evaluate(() => {
    for (const name of ['folders', 'notes', 'chapters']) localStorage.setItem('coral:drawer:v2:' + name, 'closed');
  });
  for (const [language, target] of [['en', english.url], ['zh', source.url]]) {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const handler = async (route: import('@playwright/test').Route) => { await held; await route.continue(); };
    await page.route('**/static/client.js', handler);
    try {
      await page.goto(applicationUrl + target, { waitUntil: 'commit' });
      await expect(page.locator('article')).toHaveAttribute('lang', language);
      await expect(page.locator('.drawer-controls')).toBeHidden();
      for (const panel of ['#folder-drawer', '#note-drawer', '#chapter-drawer']) {
        await expect(page.locator(panel)).toBeHidden();
        expect((await page.locator(panel).boundingBox())!.width).toBe(0);
      }
      await page.screenshot({ path: testInfo.outputPath('columns-before-client-' + language + '.png') });
      release();
      await expect(page.getByRole('button', { name: '展开目录', exact: true })).toHaveAttribute('aria-expanded', 'false');
    } finally {
      release();
      await page.unroute('**/static/client.js', handler);
    }
  }
});

test('article outline links work without JavaScript', async ({ browser, applicationUrl }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(applicationUrl + '/?vault=default');
    await page.getByRole('link', { name: '项目设计', exact: true }).click();
    await expect(page.locator('.drawer-controls')).toBeHidden();
    const toc = page.getByRole('navigation', { name: '文章目录', exact: true });
    await toc.getByRole('link', { name: '查询接口', exact: true }).click();
    expect(new URL(page.url()).hash).toBe('#' + encodeURIComponent('查询接口'));
    await expect(page.getByRole('link', { name: '编辑', exact: true })).toHaveCount(0);
    const notes = page.getByRole('navigation', { name: '当前文件夹笔记', exact: true });
    await notes.getByRole('link', { name: '打开笔记：开发记录', exact: true }).click();
    await expect(page.locator('.page-head h1')).toHaveText('开发记录');
    await expect(notes.locator('[aria-current="page"]')).toContainText('开发记录');
  } finally { await context.close(); }
});

test('document supports direct native writing without JavaScript', async ({ browser, applicationUrl }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
    await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
    await expect(page.getByRole('link', { name: '编辑', exact: true })).toHaveCount(0);
    const editor = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
    await expect(editor).toBeVisible();
    const source = await editor.inputValue();
    await editor.fill(source + '\n\nNative writing remains available.');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('article')).toContainText('Native writing remains available.');
    const saved = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri }))).json();
    expect(saved.content).toContain('Native writing remains available.');
  } finally { await context.close(); }
});

test('outline jumps keep headings below a wrapped page header', async ({ page, applicationUrl, applicationDirectory }) => {
  const root = join(applicationDirectory, 'obsdian/default');
  writeFileSync(join(root, 'wrapped-title.md'), '---\ntitle: 深入理解分布式训练中的设备内存通信路径与缓存一致性机制以及性能瓶颈\n---\n# 长标题\n\n## 第一节\n\n' + '第一节正文。\n\n'.repeat(60) + '## 第二节\n\n' + '第二节正文。\n\n'.repeat(60));
  const url = applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/wrapped-title.md' });
  for (const width of [1024, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(url);
    await page.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('link', { name: '第二节', exact: true }).click();
    const heading = (await page.locator('article h2').nth(1).boundingBox())!, header = (await page.locator('.topbar').boundingBox())!;
    expect(heading.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(heading.y).toBeLessThan(header.y + header.height + 35);
    await page.reload();
    await expect.poll(async () => (await page.locator('article h2').nth(1).boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height);
  }
});

const headingResizeTitles = [
  { name: 'short control', title: 'Reading', requiresResize: false },
  { name: 'long ASCII title', title: 'Reading the current chapter after the page header grows and shrinks while the same document stays open and its navigation links remain available', requiresResize: true },
] as const;
const headingResizeRows = [
  { level: 2, marker: '##', targets: [{ text: 'Current section', id: 'current-section' }, { text: 'Next section', id: 'next-section' }] },
  { level: 3, marker: '###', targets: [{ text: '当前章节', id: '当前章节' }, { text: '下一个章节', id: '下一个章节' }] },
] as const;
const headingResizeSchedules = [[1280, 1024, 1280], [1024, 1280, 1024]] as const;
const headingResizeParagraphs = (marker: string, count: number) => Array.from({ length: count }, (_, index) => `${marker} ${index + 1}. This fixed paragraph keeps the selected heading away from either end of the document.`).join('\n\n');

for (const [titleIndex, title] of headingResizeTitles.entries()) {
  for (const [scheduleIndex, widths] of headingResizeSchedules.entries()) {
    for (const row of headingResizeRows) {
      test(`generated heading jumps preserve the target after header resize for ${title.name}, H${row.level}, and ${widths.join(' to ')}`, async ({ page, applicationUrl, applicationDirectory }) => {
        const filename = `heading-resize-${titleIndex}-${scheduleIndex}-${row.level}.md`;
        const sourcePath = join(applicationDirectory, 'obsdian/default', filename);
        const uri = 'coral://vault/default/' + filename;
        const source = Buffer.from([
          `---\ntitle: ${title.title}\n---`,
          headingResizeParagraphs('Before marker', 24),
          `${row.marker} ${row.targets[0].text}`,
          headingResizeParagraphs('Between marker', 36),
          `${row.marker} ${row.targets[1].text}`,
          headingResizeParagraphs('After marker', 36),
        ].join('\n\n') + '\n');
        writeFileSync(sourcePath, source);
        await page.setViewportSize({ width: widths[0], height: 900 });
        await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
        const article = page.locator('article[data-reading-document]');
        await expect(article).toBeVisible();
        await expect(page.locator('.page-head h1')).toHaveText(title.title);
        const originalArticle = await article.elementHandle();
        const originalBody = await article.innerHTML();
        const originalTimeOrigin = await page.evaluate(() => performance.timeOrigin);
        const documentUrl = page.url().split('#')[0];
        const header = page.locator('.topbar');
        const heights: number[] = [];
        for (const [phase, width] of widths.entries()) {
          if (phase) await page.setViewportSize({ width, height: 900 });
          await expect.poll(() => header.evaluate(async element => {
            await document.fonts.ready;
            const heights = [element.getBoundingClientRect().height];
            for (let frame = 0; frame < 3; frame++) {
              await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
              heights.push(element.getBoundingClientRect().height);
            }
            return Math.max(...heights) - Math.min(...heights);
          }), { message: `The real header must settle at ${width}px before the anchor jump` }).toBeLessThan(0.1);
          const target = row.targets[phase % 2 === 0 ? 1 : 0];
          const heading = article.getByRole('heading', { name: target.text, exact: true, level: row.level });
          await expect(heading).toHaveAttribute('id', target.id);
          await page.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('link', { name: target.text, exact: true }).click();
          await expect.poll(() => new URL(page.url()).hash).toBe('#' + encodeURIComponent(target.id));
          await expect.poll(() => heading.evaluate(element => {
            const heading = element.getBoundingClientRect();
            const header = document.querySelector('.topbar')!.getBoundingClientRect();
            return heading.top >= header.bottom && heading.top < header.bottom + 35
              && heading.width > 0 && heading.height > 0 && heading.top >= 0 && heading.bottom <= innerHeight;
          }), { message: `The selected heading must stay visible below the real header at ${width}px` }).toBe(true);
          heights.push((await header.boundingBox())!.height);
          expect(await page.evaluate(() => scrollY)).toBeLessThan(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight - 1));
          await expect(article).toHaveAttribute('data-reading-document', uri);
          expect(await article.innerHTML()).toBe(originalBody);
          expect(await originalArticle!.evaluate(element => element.isConnected && element === document.querySelector('article[data-reading-document]'))).toBe(true);
          expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalTimeOrigin);
          expect(page.url().split('#')[0]).toBe(documentUrl);
          expect(readFileSync(sourcePath)).toEqual(source);
        }
        if (title.requiresResize) {
          expect(Math.max(...heights) - Math.min(...heights), 'The long ASCII title must cause a real header resize').toBeGreaterThan(0.5);
        }
      });
    }
  }
}

test('secondary actions stay discoverable and menus support keyboard dismissal', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/?vault=default');
  const first = page.getByLabel('文档操作：开发记录', { exact: true });
  const second = page.getByLabel('文档操作：项目设计', { exact: true });
  const rename = page.getByRole('link', { name: '重命名文档：开发记录', exact: true });
  await expect(first).toBeVisible();
  await expect(rename).toBeHidden();
  await expect(page.getByLabel('Markdown 文档')).toBeHidden();
  await expect(page.locator('[data-document-uri] .file-entry > .muted')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('clean-directory.png'), fullPage: true });
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(rename).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '复制文档 URI：开发记录', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(rename).toBeHidden();
  await expect(first).toBeFocused();
  await first.click();
  await second.focus();
  await page.keyboard.press('Enter');
  await expect(rename).toBeHidden();
  await expect(page.locator('.tools-menu[open]')).toHaveCount(1);
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.locator('.tools-menu[open]')).toHaveCount(0);
  await page.getByRole('link', { name: '项目设计', exact: true }).click();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '移动', exact: true })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('clean-document.png'), fullPage: true });
});

test('native action and import menus work without JavaScript', async ({ browser, applicationUrl }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(applicationUrl + '/?vault=default');
    await openActions(page, '文档操作：项目设计');
    await page.getByRole('link', { name: '重命名文档：项目设计', exact: true }).click();
    await page.getByRole('textbox', { name: '文件名称（含扩展名）', exact: true }).fill('renamed.md');
    await page.getByRole('button', { name: '保存名称', exact: true }).click();
    await expect(page.locator('.file-entry').filter({ has: page.getByRole('link', { name: '项目设计', exact: true }) })).toContainText('renamed.md');
    await openActions(page, '导入文档');
    await page.getByLabel('Markdown 文档').setInputFiles({ name: 'native.md', mimeType: 'text/markdown', buffer: Buffer.from('# Native import') });
    await page.getByRole('button', { name: '上传 Markdown', exact: true }).click();
    await expect(page.getByRole('link', { name: 'native', exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: '搜索知识库' }).fill('Native import');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await expect(page.locator('.result-item')).toHaveCount(1);
  } finally { await context.close(); }
});

test('generated directory actions remain usable after the client module fails to load', async ({ page, applicationUrl }) => {
  const documents: { title: string; uri: string }[] = [];
  for (const title of ['Client fallback', '模块失败 中文😀', '</noscript> &lt; &#34; "quoted" \'single\'']) {
    const response = await page.request.post(applicationUrl + '/new', {
      form: { vault: 'default', title, content: '# Retained body\n' },
      headers: { Accept: 'application/json' },
    });
    expect(response.ok()).toBeTruthy();
    documents.push({ title, uri: (await response.json()).uri });
  }
  let failedClients = 0;
  await page.route('**/static/client.js', async route => {
    failedClients++;
    await route.fulfill({ status: 503, contentType: 'text/javascript', body: '' });
  });
  await page.goto(applicationUrl + '/?vault=default');
  for (const document of documents) {
    await openActions(page, `文档操作：${document.title}`);
    const rename = page.getByRole('link', { name: `重命名文档：${document.title}`, exact: true });
    const move = page.getByRole('link', { name: `移动文档：${document.title}`, exact: true });
    const remove = page.getByRole('button', { name: `删除文档：${document.title}`, exact: true });
    for (const action of [rename, move, remove]) await expect(action).toBeVisible();
    for (const [action, pathname] of [[rename, '/rename'], [move, '/move']] as const) {
      const url = new URL((await action.getAttribute('href'))!, applicationUrl);
      expect(url.pathname).toBe(pathname);
      expect(url.searchParams.get('uri')).toBe(document.uri);
    }
    const before = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri: document.uri }))).body();
    await remove.click();
    await expect(page.getByRole('heading', { name: '移入回收站', exact: true })).toBeVisible();
    await page.getByRole('link', { name: '取消', exact: true }).click();
    const after = await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri: document.uri }));
    expect(after.ok()).toBeTruthy();
    expect(await after.body()).toEqual(before);
  }
  expect(failedClients).toBeGreaterThan(0);
});

test('destructive native forms require confirmation and retain recovery without JavaScript', async ({ browser, page, applicationUrl }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const native = await context.newPage();
    await native.goto(applicationUrl + '/?vault=default');
    await openActions(native, '文档操作：项目设计');
    await native.getByRole('button', { name: '删除文档：项目设计', exact: true }).click();
    await expect(native.getByRole('heading', { name: '移入回收站', exact: true })).toBeVisible();
    await native.getByRole('link', { name: '取消', exact: true }).click();
    await expect(native.getByRole('link', { name: '项目设计', exact: true })).toBeVisible();
    await openActions(native, '文档操作：项目设计');
    await native.getByRole('button', { name: '删除文档：项目设计', exact: true }).click();
    await native.getByRole('button', { name: '移入回收站', exact: true }).click();
    await expect(native.getByRole('status')).toContainText('已移入回收站');
    await expect(native.getByRole('button', { name: '恢复', exact: true })).toBeVisible();
    await native.getByRole('link', { name: '回收站', exact: true }).click();
    await openActions(native, '回收内容操作：项目设计.md');
    await native.getByRole('button', { name: '彻底删除：项目设计.md', exact: true }).click();
    await expect(native.getByRole('heading', { name: '彻底删除', exact: true })).toBeVisible();
    await native.getByRole('link', { name: '取消', exact: true }).click();
    await expect(native.getByRole('button', { name: '恢复：项目设计.md', exact: true })).toBeVisible();
    await openActions(native, '回收站操作');
    await native.getByRole('button', { name: '清空回收站', exact: true }).click();
    await expect(native.getByRole('heading', { name: '彻底删除', exact: true })).toBeVisible();
    await native.getByRole('link', { name: '取消', exact: true }).click();
    await native.getByRole('button', { name: '恢复：项目设计.md', exact: true }).click();
    const restored = await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: 'coral://vault/default/项目设计.md' }));
    expect(restored.ok()).toBeTruthy();
  } finally { await context.close(); }
});

test('confirmation dialogs preserve focus and submit one approved action after repeated opens', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文档操作：开发记录');
  const trigger = page.getByRole('button', { name: '删除文档：开发记录', exact: true });
  await trigger.evaluate(button => { button.setAttribute('name', 'confirmation_source'); button.setAttribute('value', 'row_delete'); });
  const submissions: URLSearchParams[] = [];
  await page.route('**/delete', async route => {
    submissions.push(new URLSearchParams(route.request().postData() ?? ''));
    await route.fulfill({ contentType: 'text/html', body: '<!doctype html><h1>Confirmed once</h1>' });
  });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '移入回收站', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('开发记录');
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await trigger.evaluate(button => {
    const submitter = button as HTMLButtonElement;
    submitter.form!.requestSubmit(submitter); submitter.form!.requestSubmit(submitter);
  });
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  expect(submissions).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.locator('input[name="confirmed"]')).toHaveCount(0);
  await trigger.press('Enter');
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(submissions).toHaveLength(0);
  await trigger.click();
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(dialog).toBeHidden();
  await trigger.click();
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))));
  await page.screenshot({ path: testInfo.outputPath('confirmation-dialog.png') });
  const navigated = page.waitForURL('**/delete');
  await dialog.getByRole('button', { name: '移入回收站', exact: true }).evaluate(button => {
    (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click();
  });
  await navigated;
  await expect(page.getByRole('heading', { name: 'Confirmed once', exact: true })).toBeVisible();
  expect(submissions).toHaveLength(1);
  expect(submissions[0].get('confirmed')).toBe('1');
  expect(submissions[0].get('confirmation_source')).toBe('row_delete');
  expect(submissions[0].get('uri')).toContain(encodeURIComponent('开发记录'));
  expect(submissions[0].get('version')).toBeTruthy();
});

test('confirmation falls back to browser confirmation when modal dialogs are unavailable', async ({ page, applicationUrl }) => {
  await page.addInitScript(() => { Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: undefined, configurable: true }); });
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文档操作：开发记录');
  page.once('dialog', async dialog => { expect(dialog.type()).toBe('confirm'); expect(dialog.message()).toContain('开发记录'); await dialog.dismiss(); });
  await page.getByRole('button', { name: '删除文档：开发记录', exact: true }).click();
  await expect(page.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('input[name="confirmed"]')).toHaveCount(0);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '删除文档：开发记录', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已移入回收站');
});

test('confirmation fits a narrow dark layout with reduced motion and native keyboard focus', async ({ page, applicationUrl }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文件夹操作：assets');
  const trigger = page.getByRole('button', { name: '删除文件夹：assets', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '移入回收站', exact: true });
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  const accept = dialog.getByRole('button', { name: '移入回收站', exact: true });
  await expect(dialog).toContainText('附件');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(accept).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(cancel).toBeFocused();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTruthy();
  expect(await dialog.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgb(255, 255, 255)');
  expect(await page.evaluate(() => document.getAnimations().some(animation => animation.playState === 'running' || animation.pending))).toBeFalsy();
  await page.screenshot({ path: testInfo.outputPath('confirmation-dark-mobile-reduced.png') });
  await cancel.click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('stopping an approved native submission allows a later action to ask for confirmation again', async ({ page, applicationUrl }) => {
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文档操作：开发记录');
  let started!: () => void;
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const protocol = await page.context().newCDPSession(page);
  await page.route('**/delete', async route => {
    started(); await held;
    await route.abort().catch(() => {});
  });
  try {
    const trigger = page.getByRole('button', { name: '删除文档：开发记录', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: '移入回收站', exact: true });
    const busy = await dialog.getByRole('button', { name: '移入回收站', exact: true }).evaluate(button => {
      (button as HTMLButtonElement).click();
      return document.querySelector('form[aria-busy]')?.getAttribute('aria-busy');
    });
    expect(busy).toBe('true');
    await requestStarted;
    await protocol.send('Page.stopLoading');
    release();
    await expect(dialog).toBeHidden();
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(trigger).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('form[action="/delete"]').filter({ has: trigger })).not.toHaveAttribute('aria-busy', 'true');
    await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await answerConfirmation(page, { accept: false });
    await expect(trigger).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
  } finally { release(); await protocol.detach().catch(() => {}); }
});

test('mixed Markdown imports show each saved path and rejected-file reason', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '导入文档');
  await page.getByLabel('Markdown 文档').setInputFiles([
    { name: 'imported.md', mimeType: 'text/markdown', buffer: Buffer.from('# Imported content\n\nA valid note.') },
    { name: 'unsupported.txt', mimeType: 'text/plain', buffer: Buffer.from('Not Markdown') },
    { name: 'broken.md', mimeType: 'text/markdown', buffer: Buffer.from([0xff, 0xfe]) },
  ]);
  await page.getByRole('button', { name: '上传 Markdown', exact: true }).click();
  const result = page.getByRole('region', { name: '导入结果', exact: true });
  await expect(result.getByRole('status')).toHaveText('已导入 1 个文档，2 个文件未导入。');
  await result.locator('summary').click();
  await expect(result.getByRole('link', { name: 'imported.md', exact: true })).toBeVisible();
  await expect(result).toContainText('unsupported.txt：仅支持 .md 或 .markdown 文件');
  await expect(result).toContainText('broken.md：文件不是有效的 UTF-8 文本');
  await page.screenshot({ path: testInfo.outputPath('mixed-import-results.png'), fullPage: true });
  await result.getByRole('link', { name: 'imported.md', exact: true }).click();
  await expect(page.locator('article')).toContainText('A valid note.');
});

test('a Chinese knowledge-base name works without choosing a storage identifier', async ({ page, applicationUrl }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(applicationUrl);
  await page.getByRole('link', { name: '创建知识库', exact: true }).click();
  await page.getByRole('textbox', { name: '知识库名称', exact: true }).fill('学习笔记');
  await page.getByRole('textbox', { name: '简介（选填）', exact: true }).fill('随手记录');
  await page.getByRole('button', { name: '创建知识库', exact: true }).click();
  const identifier = new URL(page.url()).searchParams.get('vault');
  expect(identifier).toMatch(/^[a-z][a-z0-9_-]*$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('学习笔记');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('chinese-vault-mobile.png'), fullPage: true });
  await page.getByRole('link', { name: '全部知识库', exact: true }).click();
  await expect(page.getByRole('link', { name: '学习笔记', exact: true })).toBeVisible();
});

test('continuous reading remembers each directory and locates the last document on return', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const root = join(applicationDirectory, 'obsdian/default/课程 #1');
  mkdirSync(join(root, '其他目录'), { recursive: true });
  for (const number of [9, 10, 11, 100]) writeFileSync(join(root, number + '.md'), '---\ntitle: 第 ' + number + ' 篇\n---\n# 第 ' + number + ' 篇\n\n' + '课程正文。\n\n'.repeat(30));
  writeFileSync(join(root, '其他目录/note.md'), '---\ntitle: 其他课程\n---\n# 其他课程');
  const directory = applicationUrl + '/?' + new URLSearchParams({ vault: 'default', directory: '课程 #1' });
  await page.goto(directory);
  await expect(page.getByRole('region', { name: '阅读进度' })).toBeHidden();
  await page.getByRole('link', { name: '第 10 篇', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '文末阅读导航', exact: true });
  await expect(nav).toContainText('第 2 / 4 篇');
  await expect(nav.locator('[rel="prev"] .reading-title')).toHaveText('第 9 篇');
  await expect(nav.locator('[rel="next"] .reading-title')).toHaveText('第 11 篇');
  await page.getByRole('navigation', { name: '文末阅读导航', exact: true }).locator('[rel="next"]').click();
  await expect(page.locator('.page-head h1')).toHaveText('第 11 篇');
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await expect(page).toHaveURL(/#doc-[a-f0-9]+$/);
  const current = page.locator('.file-list .is-last-read');
  await expect(current.locator('.page-link')).toHaveText('第 11 篇');
  await expect(current.locator('.reading-marker')).toBeVisible();
  await expect(current).toBeInViewport();
  const resume = page.getByRole('region', { name: '阅读进度' });
  await expect(resume.locator('[data-resume-title]')).toHaveText('第 11 篇');
  await page.reload();
  await expect(current.locator('.page-link')).toHaveText('第 11 篇');
  await page.screenshot({ path: testInfo.outputPath('directory-reading-progress.png'), fullPage: true });
  await resume.getByRole('link', { name: '下一篇', exact: true }).click();
  await expect(page.locator('.page-head h1')).toHaveText('第 100 篇');
  await expect(nav.locator('[rel="next"]')).toHaveCount(0);
  await expect(nav.locator('[rel="prev"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('continuous-reading.png') });
  await page.goBack();
  await expect(current.locator('.page-link')).toHaveText('第 100 篇');
  await expect(resume.getByRole('link', { name: '下一篇', exact: true })).toBeHidden();
  await page.goto(directory);
  await page.getByRole('link', { name: '其他目录', exact: true }).click();
  await expect(resume).toBeHidden();
  await page.getByRole('link', { name: '其他课程', exact: true }).click();
  await expect(nav).toContainText('第 1 / 1 篇');
  await expect(nav.locator('[rel]')).toHaveCount(0);
  await page.goto(directory);
  await expect(current.locator('.page-link')).toHaveText('第 100 篇');
  rmSync(join(root, '100.md'));
  await page.reload();
  await expect(resume).toBeHidden();
  await expect(current).toHaveCount(0);
});

test('reading navigation works when browser storage is disabled', async ({ page, applicationUrl, applicationDirectory }) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
    Storage.prototype.setItem = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const root = join(applicationDirectory, 'obsdian/default');
  writeFileSync(join(root, '10.md'), '---\ntitle: Storage first\n---\n# Storage first');
  writeFileSync(join(root, '11.md'), '---\ntitle: Storage next\n---\n# Storage next');
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri: 'coral://vault/default/10.md' }));
  await page.getByRole('navigation', { name: '文末阅读导航', exact: true }).locator('[rel="next"]').click();
  await expect(page.locator('.page-head h1')).toHaveText('Storage next');
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await expect(page.locator('.file-list li:target .page-link')).toHaveText('Storage next');
  await expect(page.getByRole('region', { name: '阅读进度' })).toBeHidden();
  expect(errors).toEqual([]);
});

async function expectNoRefreshControls(page: Page) {
  await expect(page.getByRole('link', { name: /刷新/, includeHidden: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /刷新/, includeHidden: true })).toHaveCount(0);
}

async function waitForReadingVersion(page: Page, uri: string): Promise<string> {
  const response = await page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/document/version' && url.searchParams.get('uri') === uri;
  });
  expect(response.ok()).toBe(true);
  expect(response.request().isNavigationRequest()).toBe(false);
  return (await response.json() as { version: string }).version;
}

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`browser reload discovers manual Vault changes at ${viewport.width}px`, async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
    await page.setViewportSize(viewport);
    const created = await page.request.post(applicationUrl + '/vaults/new', { form: { name: 'manual' }, maxRedirects: 0 });
    expect(created.status()).toBe(303);
    await page.goto(applicationUrl);
    await expectNoRefreshControls(page);
    await expect(page.getByRole('link', { name: 'default', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'manual', exact: true })).toBeVisible();

    rmSync(join(applicationDirectory, 'obsdian', 'default'), { recursive: true });
    rmSync(join(applicationDirectory, 'obsdian', 'manual'), { recursive: true });
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('0 个');
    await expect(page.locator('.vault-list li')).toHaveCount(0);
    await expect(page.getByText('暂不可用', { exact: true })).toHaveCount(0);
    await expectNoRefreshControls(page);

    const restored = join(applicationDirectory, 'obsdian', 'restored');
    mkdirSync(restored);
    writeFileSync(join(restored, 'note.md'), '# Restored');
    await page.reload();
    await expect(page.getByRole('link', { name: 'restored', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('1 个');
    await expectNoRefreshControls(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('refreshed-catalog.png'), fullPage: true });
  });
}

test('browser reload refreshes an external note edit while ordinary links keep the cached body after ten seconds', async ({ page, applicationUrl, applicationDirectory }) => {
  const uri = 'coral://vault/default/external-note.md';
  const filename = join(applicationDirectory, 'obsdian/default/external-note.md');
  const prefix = '---\ntitle: External note\n---\n# External note\n\n';
  writeFileSync(filename, prefix + 'Original external body.');
  const initialVersionCheck = waitForReadingVersion(page, uri);
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  const cachedVersion = await initialVersionCheck;
  await expect(page.locator('article')).toContainText('Original external body.');
  await page.getByRole('navigation', { name: '当前位置', exact: true }).getByRole('link', { name: 'default', exact: true }).click();
  await page.reload();
  await expect(page.locator('.file-list').getByRole('link', { name: 'External note', exact: true })).toBeVisible();

  writeFileSync(filename, prefix + 'Changed external body.');
  const idleStarted = performance.now();
  await new Promise(resolve => setTimeout(resolve, 10_100));
  expect(performance.now() - idleStarted).toBeGreaterThanOrEqual(10_000);
  const versionCheck = waitForReadingVersion(page, uri);
  await page.locator('.file-list').getByRole('link', { name: 'External note', exact: true }).click();
  expect(await versionCheck).toBe(cachedVersion);
  await page.getByRole('navigation', { name: '当前位置', exact: true }).getByRole('link', { name: 'default', exact: true }).click();
  await page.locator('.file-list').getByRole('link', { name: 'External note', exact: true }).click();
  await expect(page.locator('article')).toContainText('Original external body.');
  await expect(page.locator('article')).not.toContainText('Changed external body.');
  await expectNoRefreshControls(page);

  await page.reload();
  await expect(page.locator('article')).toContainText('Changed external body.');
  await expect(page.locator('article')).not.toContainText('Original external body.');
  await expectNoRefreshControls(page);
});

test('browser reload discovers external notes and child folders while ordinary links keep the cached directory after ten seconds', async ({ page, applicationUrl, applicationDirectory }) => {
  const uri = 'coral://vault/default/external-tree/anchor.md';
  const root = join(applicationDirectory, 'obsdian/default/external-tree');
  mkdirSync(root);
  writeFileSync(join(root, 'anchor.md'), '---\ntitle: Existing note\n---\n# Existing note\n\nOriginal folder body.');
  const initialVersionCheck = waitForReadingVersion(page, uri);
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  const cachedVersion = await initialVersionCheck;
  await expect(page.locator('article')).toContainText('Original folder body.');
  await page.getByRole('navigation', { name: '当前位置', exact: true }).getByRole('link', { name: 'external-tree', exact: true }).click();
  await page.reload();
  const primedVersionCheck = waitForReadingVersion(page, uri);
  await page.locator('.file-list').getByRole('link', { name: 'Existing note', exact: true }).click();
  expect(await primedVersionCheck).toBe(cachedVersion);

  writeFileSync(join(root, 'new-note.md'), '---\ntitle: External root note\n---\n# External root note\n\nExternal root body.');
  mkdirSync(join(root, 'new-child'));
  writeFileSync(join(root, 'new-child/child.md'), '---\ntitle: External child note\n---\n# External child note\n\nExternal child body.');
  const idleStarted = performance.now();
  await new Promise(resolve => setTimeout(resolve, 10_100));
  expect(performance.now() - idleStarted).toBeGreaterThanOrEqual(10_000);
  await page.getByRole('navigation', { name: '当前位置', exact: true }).getByRole('link', { name: 'external-tree', exact: true }).click();
  const versionCheck = waitForReadingVersion(page, uri);
  await page.locator('.file-list').getByRole('link', { name: 'Existing note', exact: true }).click();
  expect(await versionCheck).toBe(cachedVersion);
  await page.getByRole('navigation', { name: '当前位置', exact: true }).getByRole('link', { name: 'external-tree', exact: true }).click();
  await expect(page.locator('.file-list').getByRole('link', { name: 'Existing note', exact: true })).toBeVisible();
  await expect(page.locator('.file-list').getByRole('link', { name: 'External root note', exact: true })).toHaveCount(0);
  await expect(page.locator('.file-list').getByRole('link', { name: 'new-child', exact: true })).toHaveCount(0);
  await expectNoRefreshControls(page);

  await page.reload();
  await expect(page.locator('.file-list').getByRole('link', { name: 'External root note', exact: true })).toBeVisible();
  await expect(page.locator('.file-list').getByRole('link', { name: 'new-child', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '目录树', exact: true }).getByRole('link', { name: '打开文件夹：external-tree/new-child', exact: true })).toBeVisible();
  await expectNoRefreshControls(page);
  await page.locator('.file-list').getByRole('link', { name: 'new-child', exact: true }).click();
  await page.locator('.file-list').getByRole('link', { name: 'External child note', exact: true }).click();
  await expect(page.locator('article')).toContainText('External child body.');
  await expectNoRefreshControls(page);
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`copy folder URIs, rename entries and navigate full paths at ${viewport.width}px`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: applicationUrl });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.request.post(applicationUrl + '/new', { form: {
      vault: 'default', title: '深层文档', content: '# 深层文档\n\nOriginal content', directory: '团队资料/推理 系统',
    } });
    await page.goto(applicationUrl + '/?vault=default');
    const folderUri = 'coral://vault/default/' + encodeURIComponent('团队资料');
    await openActions(page, '文件夹操作：团队资料');
    const folderCopy = page.getByRole('button', { name: '复制文件夹 URI：团队资料', exact: true });
    await expect(folderCopy).toHaveAttribute('data-copy', folderUri);
    await folderCopy.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(folderUri);
    await page.getByRole('link', { name: '重命名文件夹：团队资料', exact: true }).click();
    const folderName = page.getByRole('textbox', { name: '文件夹名称', exact: true });
    await folderName.fill('assets');
    await page.getByRole('button', { name: '保存名称', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('同名');
    await expect(folderName).toHaveValue('assets');
    await folderName.fill('团队资料-改名');
    await page.getByRole('button', { name: '保存名称', exact: true }).click();
    await page.getByRole('link', { name: '团队资料-改名', exact: true }).click();
    await page.getByRole('link', { name: '推理 系统', exact: true }).click();
    const crumbs = page.getByRole('navigation', { name: '当前位置', exact: true });
    await expect(crumbs).toContainText('团队资料-改名');
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('推理 系统');
    const currentUri = 'coral://vault/default/' + ['团队资料-改名', '推理 系统'].map(encodeURIComponent).join('/');
    await expect(page.locator('.document-uri')).toHaveCount(0);
    await expect(page.locator('.page-head [data-copy]')).toHaveAttribute('data-copy', currentUri);
    await expect(page.locator('.file-list .row-actions .icon-btn')).toHaveCount(0);
    await openActions(page, '文档操作：深层文档');
    const entryActions = page.locator('.file-list .row-actions').first().locator('.menu-content');
    await expect(entryActions.locator('.btn')).toHaveCount(4);
    await expect(entryActions).toContainText('复制链接');
    await expect(entryActions).toContainText('重命名');
    await expect(entryActions).toContainText('删除');
    await page.getByRole('link', { name: '深层文档', exact: true }).click();
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('深层文档.md');
    await expect(crumbs.getByRole('link')).toHaveText(['全部知识库', 'default', '团队资料-改名', '推理 系统']);
    await openInlineEditor(page);
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('深层文档.md');
    await page.getByRole('link', { name: '返回阅读', exact: true }).click();
    await openActions(page, '文档操作');
    await page.getByRole('link', { name: '重命名', exact: true }).click();
    await page.getByRole('textbox', { name: '文件名称（含扩展名）', exact: true }).fill('新文件 #100%.md');
    await page.getByRole('button', { name: '保存名称', exact: true }).click();
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('新文件 #100%.md');
    await expect(page.locator('article')).toContainText('Original content');
    const documentUri = currentUri + '/' + encodeURIComponent('新文件 #100%.md');
    await expect(page.locator('.document-uri')).toHaveCount(0);
    const actions = page.locator('.page-head .btns');
    await openActions(page, '文档操作');
    const documentCopy = actions.getByRole('button', { name: '复制 Coral 链接', exact: true });
    await expect(documentCopy).toHaveAttribute('class', 'btn');
    await expect(actions.getByRole('link', { name: '重命名', exact: true })).toHaveAttribute('class', 'btn');
    await expect(documentCopy).toHaveAttribute('data-copy', documentUri);
    await documentCopy.click();
    await expect(documentCopy.locator('span:not([aria-hidden])')).toHaveText('已复制');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(documentUri);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('full-document-path.png'), fullPage: true });
    await crumbs.getByRole('link', { name: '推理 系统', exact: true }).click();
    await openActions(page, '知识库工具');
    await page.getByRole('link', { name: '重命名当前文件夹', exact: true }).click();
    await page.getByRole('textbox', { name: '文件夹名称', exact: true }).fill('推理 新目录');
    await page.getByRole('button', { name: '保存名称', exact: true }).click();
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('推理 新目录');
    await expect(page.locator('.file-entry')).toContainText('新文件 #100%.md');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('full-folder-path.png'), fullPage: true });
    expect(errors).toEqual([]);
  });
}

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`render Mermaid in documents and live previews at ${viewport.width}px`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    const blockedStyles: string[] = [];
    const blockedRendererStyles: string[] = [];
    const externalRequests: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (!/Content Security Policy|violates.*directive/i.test(message.text())) return;
      blockedStyles.push(message.text());
      if (message.location().url.includes('/static/mermaid')) blockedRendererStyles.push(message.text());
    });
    page.on('request', request => { if (!request.url().startsWith(applicationUrl)) externalRequests.push(request.url()); });
    const source = '```mermaid\nflowchart LR\nA["开始"] --> B["完成"]\n```\n\n```mermaid\nsequenceDiagram\nAlice->>Bob: Hello\nBob-->>Alice: Done\n```\n\n```mermaid\nflowchart TD\nA -->\n```\n\n```javascript\nconsole.log("Still code");\n```';
    const created = await page.request.post(applicationUrl + '/new', { form: { vault: 'default', title: 'Mermaid diagrams', content: source }, headers: { Accept: 'application/json' } });
    expect(created.ok()).toBeTruthy();
    const doc = await created.json();
    await page.goto(applicationUrl + doc.url);
    await expect(page.locator('.mermaid-diagram[data-mermaid-state="rendered"]')).toHaveCount(2);
    const flow = page.locator('.mermaid-diagram').nth(0).frameLocator('iframe').locator('svg');
    await expect(flow).toBeVisible();
    await expect(flow).toContainText('开始');
    await expect(page.locator('.mermaid-diagram').nth(1).frameLocator('iframe').locator('svg')).toContainText('Alice');
    await expect(page.locator('.mermaid-error')).toContainText('Mermaid 图表无法渲染');
    await expect(page.locator('.mermaid-diagram').nth(2).locator('pre')).toContainText('A -->');
    await expect(page.locator('code.language-javascript')).toContainText('Still code');
    expect((await page.locator('.mermaid-frame').first().boundingBox())!.height).toBeGreaterThan(60);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('mermaid-document.png'), fullPage: true });

    await openInlineEditor(page);
    await expect(liveEditor(page).locator('.mermaid-diagram[data-mermaid-state="rendered"]')).toHaveCount(2);
    expect(blockedStyles).toEqual([]);
    const editor = liveEditor(page);
    await replaceLiveMarkdown(editor, '```mermaid\nflowchart TD\nA -->\n```');
    await replaceLiveMarkdown(editor, '```mermaid\nflowchart TD\nA["新的起点"] --> B["最新预览"]\n```');
    await expect(liveEditor(page).locator('.mermaid-diagram')).toHaveCount(1);
    await expect(liveEditor(page).locator('.mermaid-diagram').frameLocator('iframe').locator('svg')).toContainText('最新预览');
    await expect(liveEditor(page).locator('.mermaid-error')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('mermaid-preview.png'), fullPage: true });
    expect(errors).toEqual([]);
    // Chromium text insertion can emit existing CodeMirror style warnings in the parent page.
    expect(blockedRendererStyles).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
}

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`interactive HTML embeds stay isolated in documents and live previews at ${viewport.width}px`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize(viewport);
    const example = readFileSync(join(process.cwd(), 'examples/interactive-html.md'), 'utf8');
    const fullDocument = `<!doctype html><html><head><style>body{background:#f4f7fa}#extra{height:460px}</style></head><body>
      <button id="toggle" onclick="document.querySelector('#extra').hidden = !document.querySelector('#extra').hidden">展开详情</button>
      <div id="extra" hidden>更多内容</div><output id="isolation"></output><output id="network"></output>
      <script>
        try { parent.document.body.dataset.compromised = 'yes'; } catch { document.querySelector('#isolation').textContent = '父页面已隔离'; }
        fetch('/api/preview', {method:'POST'}).catch(() => document.querySelector('#network').textContent = '请求已隔离');
      </script></body></html>`;
    const source = example + '\n\n```html\n' + fullDocument + '\n```\n\n```html source\n<button>仅源码</button>\n```\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n<script>document.body.dataset.compromised="yes"</script>';
    const created = await page.request.post(applicationUrl + '/new', { form: { vault: 'default', title: 'HTML interactive diagrams', content: source }, headers: { Accept: 'application/json' } });
    expect(created.ok()).toBeTruthy();
    const doc = await created.json();
    await page.goto(applicationUrl + doc.url);
    await expect(page.locator('.html-diagram[data-html-state="rendered"]')).toHaveCount(2);
    const diagram = page.locator('.html-diagram').first().frameLocator('iframe');
    await expect(diagram.getByRole('button', { name: /Web/ })).toHaveAttribute('aria-pressed', 'true');
    await diagram.getByRole('button', { name: /MCP/ }).click();
    await expect(diagram.locator('#description')).toContainText('Agent');
    await expect(diagram.getByRole('button', { name: /MCP/ })).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: testInfo.outputPath('interactive-html-document.png'), fullPage: true });

    const second = page.locator('.html-diagram').nth(1);
    const frame = second.frameLocator('iframe');
    await expect(frame.locator('#isolation')).toHaveText('父页面已隔离');
    await expect(frame.locator('#network')).toHaveText('请求已隔离');
    expect(await page.locator('body').getAttribute('data-compromised')).toBeNull();
    const initialHeight = (await second.locator('iframe').boundingBox())!.height;
    const toggleDetails = async () => {
      const button = frame.getByRole('button', { name: '展开详情' });
      if (viewport.width === 390) {
        await button.focus();
        await button.press('Enter');
      } else await button.click();
    };
    await toggleDetails();
    await expect.poll(async () => (await second.locator('iframe').boundingBox())!.height).toBeGreaterThan(initialHeight + 300);
    await toggleDetails();
    await expect.poll(async () => (await second.locator('iframe').boundingBox())!.height).toBe(initialHeight);
    await second.getByText('查看 HTML 源码', { exact: true }).click();
    await expect(second.locator('pre')).toContainText('<!doctype html>');
    await expect(page.locator('pre').filter({ hasText: '<button>仅源码</button>' })).toBeVisible();
    await expect(page.locator('.mermaid-diagram[data-mermaid-state="rendered"]')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

    await openInlineEditor(page);
    await expect(liveEditor(page)).toBeVisible();
    await expect(liveEditor(page).locator('.html-diagram[data-html-state="rendered"]')).toHaveCount(2);
    await liveEditor(page).locator('.html-diagram').first().frameLocator('iframe').getByRole('button', { name: /MCP/ }).click();
    await expect(liveEditor(page).locator('.html-diagram').first().frameLocator('iframe').locator('#description')).toContainText('Agent');
    await replaceLiveMarkdown(liveEditor(page), '```html\n<button onclick="this.textContent=\'更新成功\'">新交互</button>\n```');
    await expect(liveEditor(page).locator('.html-diagram')).toHaveCount(1);
    const updated = liveEditor(page).locator('.html-diagram').frameLocator('iframe');
    await updated.getByRole('button', { name: '新交互' }).click();
    await expect(updated.getByRole('button', { name: '更新成功' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
    await page.getByRole('link', { name: '返回阅读', exact: true }).click();
    await page.reload();
    await page.locator('.html-diagram').frameLocator('iframe').getByRole('button', { name: '新交互' }).click();
    await expect(page.locator('.html-diagram').frameLocator('iframe').getByRole('button', { name: '更新成功' })).toBeVisible();
  });
}

for (const [kind, tail] of [
  ['HTML', '```html\n<button>Original</button>\n```'],
  ['raw HTML', '<div>Raw HTML</div>'],
  ['Mermaid', '```mermaid\nflowchart LR\nA --> B\n```'],
  ['math', '$$\nx_i^2\n$$'],
  ['code', '```typescript\nconst original = 1;\n```'],
  ['table', '| Name | Value |\n| --- | --- |\n| A | B |'],
]) {
  test(`whole-document replacement keeps history and saved content after terminal ${kind}`, async ({ page, applicationUrl }) => {
    const source = '# Selection\n\nOpening 中文🙂.\n\n' + tail;
    const created = await page.request.post(applicationUrl + '/new', {
      form: { vault: 'default', title: `Terminal ${kind}`, content: source }, headers: { Accept: 'application/json' },
    });
    expect(created.ok()).toBeTruthy();
    const doc = await created.json();
    const download = () => page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri: doc.uri }));
    const original = await (await download()).text();
    expect(original.endsWith(source)).toBeTruthy();
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: doc.uri }));
    const editor = liveEditor(page);
    await expect(editor).toBeVisible();
    await page.getByRole('button', { name: '编辑文档属性', exact: true }).click();
    await page.getByRole('dialog', { name: '文档属性', exact: true }).getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('未修改');
    expect(await editorContent(page)).toBe(original);
    await editor.locator(':scope > p').first().click();
    await editor.press('ControlOrMeta+A');
    expect(await editor.evaluate(element => {
      const selection = getSelection()!;
      return !selection.isCollapsed && element.contains(selection.anchorNode) && element.contains(selection.focusNode)
        && selection.toString().includes('Opening 中文🙂.');
    })).toBeTruthy();
    const replacement = '# Replacement\n\nNew body 中文🙂.';
    const expected = original.slice(0, -source.length) + replacement;
    await editor.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, replacement);
    await expect.poll(() => editorContent(page)).toBe(expected);
    await editor.press('ControlOrMeta+z');
    expect(await editorContent(page)).toBe(original);
    await editor.press('ControlOrMeta+z');
    expect(await editorContent(page)).toBe(original);
    await editor.press('ControlOrMeta+Shift+z');
    expect(await editorContent(page)).toBe(expected);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    expect(await (await download()).text()).toBe(expected);
  });
}

test('raw HTML stays inert and saves its exact source after a live text edit', async ({ page, applicationUrl }) => {
  await page.addInitScript(() => Object.assign(window, { coralRawHtmlExecutions: 0 }));
  const source = '<script>window.coralRawHtmlExecutions += 1</script>\n\n<button onclick="window.coralRawHtmlExecutions += 1">Raw button</button>\n\n<svg onload="window.coralRawHtmlExecutions += 1"></svg>\n\n<iframe srcdoc="<script>parent.coralRawHtmlExecutions += 1</script>"></iframe>\n\n<div><img src="/raw-html-probe" onerror="window.coralRawHtmlExecutions += 1"></div>\n\nBefore <img src="/raw-html-inline-probe" onerror="window.coralRawHtmlExecutions += 1"> After\n\nTail marker\n';
  const created = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title: 'Raw HTML source', content: source }, headers: { Accept: 'application/json' },
  });
  expect(created.ok()).toBeTruthy();
  const document = await created.json();
  const documentUrl = applicationUrl + '/api/document?' + new URLSearchParams({ uri: document.uri });
  const original = (await (await page.request.get(documentUrl)).json()).content as string;
  const probes: string[] = [];
  page.on('request', request => { if (/\/raw-html-(?:inline-)?probe$/.test(request.url())) probes.push(request.url()); });
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: document.uri }));
  const editor = liveEditor(page);
  await expect(editor).toBeVisible();
  await expect(editor).toContainText(source.split('\n')[0]);
  await expect(editor).toContainText('<iframe srcdoc=');
  await expect(editor.locator('script,iframe,img,svg,[onclick],[onload],[onerror]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { coralRawHtmlExecutions: number }).coralRawHtmlExecutions)).toBe(0);
  await selectLiveText(editor, 'Tail marker');
  await page.keyboard.insertText('Edited tail');
  const expected = original.replace('Tail marker', 'Edited tail');
  await expect.poll(() => editorContent(page)).toBe(expected);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  expect((await (await page.request.get(documentUrl)).json()).content).toBe(expected);
  await expect(editor.locator('script,iframe,img,svg,[onclick],[onload],[onerror]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { coralRawHtmlExecutions: number }).coralRawHtmlExecutions)).toBe(0);
  expect(probes).toEqual([]);
});

for (const sample of [
  { kind: 'script', html: '<script>window.coralRawPropertyExecutions += 1</script>' },
  { kind: 'event', html: '<div><button onclick="window.coralRawPropertyExecutions += 1">Raw 中文😀é</button></div>' },
  { kind: 'image', html: '<div><img src="/raw-html-property-probe" onerror="window.coralRawPropertyExecutions += 1"></div>' },
  { kind: 'frame', html: '<iframe srcdoc="<script>parent.coralRawPropertyExecutions += 1</script>"></iframe>' },
]) for (const ending of [
  { name: 'LF note', newline: '\n', bom: '' },
  { name: 'BOM CRLF draft', newline: '\r\n', bom: '\uFEFF' },
]) for (const schedule of ['immediate', 'delayed']) {
  test(`generated raw HTML ${sample.kind} keeps filtered previews and exact source with ${ending.name} and ${schedule} responses`, async ({ page, applicationUrl, applicationDirectory }) => {
    await page.addInitScript(() => Object.assign(window, { coralRawPropertyExecutions: 0 }));
    const tail = 'Tail marker 中文😀';
    const replacement = 'Edited tail 中文🙂';
    const source = sample.html + '\n\n' + tail + '\n';
    const created = await page.request.post(applicationUrl + '/new', {
      form: { vault: 'default', title: 'Raw HTML property', content: source }, headers: { Accept: 'application/json' },
    });
    expect(created.ok()).toBeTruthy();
    const document = await created.json();
    const downloadUrl = applicationUrl + '/download?' + new URLSearchParams({ uri: document.uri });
    const canonical = await (await page.request.get(downloadUrl)).text();
    expect(canonical.endsWith(source)).toBe(true);
    const prefix = canonical.slice(0, -source.length);
    const original = ending.bom + canonical.replace(/\n/g, ending.newline);
    const metadata = await (await page.request.get(applicationUrl + '/api/document?'
      + new URLSearchParams({ uri: document.uri }))).json();
    expect(metadata.path).toBeTruthy();
    const filename = join(applicationDirectory, 'obsdian/default', metadata.path);
    const probes: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/raw-html-property-probe') probes.push(request.url()); });
    if (ending.bom) {
      await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: document.uri }));
      await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
      await selectLiveText(liveEditor(page), tail);
      await page.keyboard.insertText(tail + ' prepared');
      await waitForDraft(page, document.uri, canonical.replace(tail, tail + ' prepared'));
      await page.addInitScript(({ uri, content }) => {
        for (const key of Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))) {
          const record = JSON.parse(localStorage.getItem(key)!);
          if (record.resource === uri && record.state === 'active') localStorage.setItem(key, JSON.stringify({ ...record, content }));
        }
      }, { uri: document.uri, content: original });
    }
    const previews: string[] = [];
    let release!: () => void;
    let delivered = 0;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/preview', async route => {
      const request = route.request().postDataJSON() as { markdown: string };
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      previews.push(request.markdown);
      if (schedule === 'delayed') await held;
      await route.fulfill({ response });
      delivered++;
    });
    try {
      if (ending.bom) {
        page.once('dialog', dialog => dialog.accept());
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
        await waitForDraft(page, document.uri, original);
      } else await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: document.uri }), { waitUntil: 'domcontentloaded' });
      const editor = liveEditor(page);
      const preview = editor.locator('[data-type="html-block"] > .vditor-ir__preview');
      await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
      await expect(preview).toHaveCount(1);
      await expect.poll(() => previews.length).toBeGreaterThan(0);
      expect(previews[0].replace(/\r\n/g, '\n').trimEnd()).toBe(sample.html);
      const expectInert = async () => {
        await expect(editor.locator('script,iframe,img,svg,object,embed')).toHaveCount(0);
        expect(await editor.evaluate(root => Array.from(root.querySelectorAll('*'))
          .flatMap(element => Array.from(element.attributes).filter(attribute => /^on/i.test(attribute.name))
            .map(attribute => attribute.name)))).toEqual([]);
        expect(await page.evaluate(() => (window as unknown as { coralRawPropertyExecutions: number }).coralRawPropertyExecutions)).toBe(0);
        expect(probes).toEqual([]);
      };
      if (schedule === 'immediate') await expect(preview).toHaveText(sample.html);
      else {
        expect(delivered).toBe(0);
        await expect(preview).toBeEmpty();
      }
      await expect.poll(() => editorContent(page)).toBe(original);
      const originalStatus = ending.bom ? '草稿已存于本机' : '未修改';
      await expect(page.locator('#save-status')).toHaveText(originalStatus);
      await expectInert();
      await selectLiveText(editor, tail);
      await page.keyboard.insertText(replacement);
      const expected = original.replace(tail, replacement);
      await expect.poll(() => editorContent(page)).toBe(expected);
      await waitForDraft(page, document.uri, expected);
      expect(readFileSync(filename)).toEqual(Buffer.from(canonical, 'utf8'));
      release();
      await expect.poll(() => delivered).toBeGreaterThan(0);
      await expect(preview).toHaveText(sample.html);
      await expectInert();
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(original);
      await expect(page.locator('#save-status')).toHaveText(originalStatus);
      await page.getByRole('button', { name: '重做', exact: true }).click();
      await expect.poll(() => editorContent(page)).toBe(expected);
      await waitForDraft(page, document.uri, expected);
      await expectInert();
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator('#save-status')).toHaveText('已保存');
      const saved = prefix + source.replace(tail, replacement).replace(/\n/g, ending.newline);
      expect(await (await page.request.get(downloadUrl)).body()).toEqual(Buffer.from(saved, 'utf8'));
      expect(readFileSync(filename)).toEqual(Buffer.from(saved, 'utf8'));
      await expectInert();
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

test('LaTeX math renders locally with CSP in documents and previews', async ({ page, applicationUrl }, testInfo) => {
  const width = 1280;
  await page.setViewportSize({ width, height: 900 });
  const errors: string[] = [];
  const external: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith(applicationUrl)) external.push(request.url()); });
  await page.addInitScript(() => {
    (window as any).mathCspViolations = [];
    document.addEventListener('securitypolicyviolation', event => (window as any).mathCspViolations.push(event.violatedDirective));
  });
  const assertMathStyles = async () => {
    const styles = await page.locator('style').evaluateAll(nodes => nodes.map(node => ({ nonce: node.nonce, rules: Array.from(node.sheet?.cssRules ?? [], rule => rule.cssText).join('\n') })));
    const mathStyles = styles.filter(style => style.rules.includes('[data-math-style='));
    expect(mathStyles.length).toBeGreaterThan(0);
    const nonce = await page.locator('meta[name="editor-style-nonce"]').getAttribute('content');
    expect(nonce).toBeTruthy();
    for (const style of mathStyles) expect(style.nonce).toBe(nonce);
    expect(styles.map(style => style.rules).join('\n')).not.toMatch(/background\s*:\s*url\s*\(/i);
  };
  const source = String.raw`# LayerNorm 与 RMSNorm

行内均值 $\mu$ 和括号公式 \(x_i\)。

$$
\begin{aligned}
\mu &= \frac{1}{d}\sum_{i=1}^{d}x_i, \\
\sigma^2 &= \frac{1}{d}\sum_{i=1}^{d}(x_i-\mu)^2
\end{aligned}
$$

$$
y_i=\gamma_i\frac{x_i-\mu}{\sqrt{\sigma^2+\varepsilon}}+\beta_i
$$

$$
\begin{aligned}
r &= \sqrt{\frac{1}{d}\sum_{i=1}^{d}x_i^2+\varepsilon}, \\
y_i &= \gamma_i\frac{x_i}{r}
\end{aligned}
$$

${'`$literal$`'}

$$
\frac{
$$

正文仍然可读。

$\href{javascript:alert(1)}{click}$

$\htmlStyle{background:url(https://example.com)}{x}$

$\includegraphics{https://example.com/a.png}$`;
  const created = await page.request.post(applicationUrl + '/new', { form: { vault: 'default', title: '数学公式', content: source }, headers: { Accept: 'application/json' } });
  expect(created.ok()).toBeTruthy();
  await page.goto(applicationUrl + (await created.json()).url);
  await expect(page.locator('article .katex')).toHaveCount(8);
  await expect(page.locator('article math')).toHaveCount(8);
  await expect(page.locator('article mfrac').first()).toBeAttached();
  await expect(page.locator('article .katex-display')).toHaveCount(3);
  await expect(page.locator('article .katex-error')).toHaveCount(1);
  await expect(page.locator('article code')).toHaveText('$literal$');
  await expect(page.locator('article')).toContainText('正文仍然可读。');
  await expect(page.locator('article a, article img, article script, article [style]')).toHaveCount(0);
  await assertMathStyles();
  await expect(page.locator('article .frac-line').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('16px KaTeX_Main'))).toBeTruthy();
  expect(await page.locator('article .katex-html .base').first().evaluate(node => getComputedStyle(node).whiteSpace)).toBe('nowrap');
  expect(await page.locator('article .frac-line').first().evaluate(node => parseFloat(getComputedStyle(node).borderBottomWidth))).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as any).mathCspViolations)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath(`math-${width}.png`), fullPage: true });
  await openInlineEditor(page);
  await expect(liveEditor(page).locator('.katex-display')).toHaveCount(3);
  await expect(liveEditor(page).locator('.katex')).toHaveCount(8);
  await expect(liveEditor(page).locator('math')).toHaveCount(8);
  await expect(liveEditor(page).locator('mfrac').first()).toBeAttached();
  await expect(liveEditor(page)).toContainText('正文仍然可读。');
  await expect(liveEditor(page).locator('a,img,script,[style]')).toHaveCount(0);
  await assertMathStyles();
  await replaceLiveMarkdown(liveEditor(page), '$$\n\\frac{a}{\\sqrt{b}}\n$$');
  await expect(liveEditor(page).locator('.katex-display')).toHaveCount(1);
  await expect(liveEditor(page).locator('.katex-error')).toHaveCount(0);
  expect(await liveEditor(page).locator('.frac-line').first().evaluate(node => parseFloat(getComputedStyle(node).borderBottomWidth))).toBeGreaterThan(0);
  expect(await liveEditor(page).locator('[style]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});

test('CJK bold labels with punctuation render in documents and live previews', async ({ page, applicationUrl }) => {
  const source = '# 中文强调\n\n**参考答案：**不能。同一次注入读取旧 code。\n\n这是**“重点”**内容。\n\n`**参考答案：**不能。`';
  const created = await page.request.post(applicationUrl + '/new', { form: { vault: 'default', title: '中文强调', content: source }, headers: { Accept: 'application/json' } });
  expect(created.ok()).toBeTruthy();
  await page.goto(applicationUrl + (await created.json()).url);
  await expect(page.locator('article strong')).toHaveText(['参考答案：', '“重点”']);
  await expect(page.locator('article code')).toHaveText('**参考答案：**不能。');
  expect(await page.locator('article strong').first().evaluate(node => Number(getComputedStyle(node).fontWeight))).toBeGreaterThanOrEqual(600);
  await openInlineEditor(page);
  await expect(liveEditor(page).locator('strong')).toHaveText(['参考答案：', '“重点”']);
  await replaceLiveMarkdown(liveEditor(page), '**更新答案：**可以。');
  await expect(liveEditor(page).locator('strong')).toHaveText(['更新答案：']);
});

test('Chinese paragraph indentation is opt-in and matches reading and live preview without padding source', async ({ page, applicationUrl }, testInfo) => {
  const prose = '这是用于验证中文首行缩进的普通叙述段落，续行应回到正文左边界。'.repeat(9);
  const body = `# 中文排版\n\n${prose}\n\n## 标题后的首段\n\n第二段包含**加粗文字**、[链接](https://example.com)和行内公式 $x_i$。\n\n- 列表首项\n\n  列表里的独立段落。\n\n> 引用段落保持原有对齐。\n\n| 项目 | 说明 |\n| --- | --- |\n| 表格 | 表格内容 |\n\n![示意图](assets/pixel.png)\n\n*图 1：图片说明保持原有对齐。*\n\n$$\nx_i = 1\n$$\n\n\`单独的代码段落\`\n\n\`\`\`typescript\nconst value = 1;\n\`\`\`\n`;
  const source = '---\ntitle: 中文排版\nparagraph_indent: 2em\n---\n' + body;
  const client = new Client({ name: 'paragraph-layout-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
  let uri = '';
  try {
    const created = await reviewedWrite(client, 'create_document', { vault_id: 'default', title: '中文排版', content: source });
    expect(created.isError).toBeFalsy();
    uri = String(created.structuredContent!.uri);
  } finally { await client.close(); }
  await page.goto(applicationUrl + '/document?uri=' + encodeURIComponent(uri));
  const assertLayout = async (selector: string, enabled: boolean) => {
    const rendered = page.locator(selector);
    await expect(rendered.locator('p').filter({ hasText: '这是用于验证中文首行缩进' })).toHaveCount(1);
    for (const paragraph of [rendered.locator(':scope > p').filter({ hasText: '这是用于验证中文首行缩进' }), rendered.locator(':scope > p').filter({ hasText: '第二段包含' })]) {
      await expect.poll(() => paragraph.evaluate(element => parseFloat(getComputedStyle(element).textIndent) / parseFloat(getComputedStyle(element).fontSize))).toBe(enabled ? 2 : 0);
    }
    for (const selector of ['h2', 'li', 'li p', 'blockquote', 'blockquote p', 'td', 'pre', 'p:has(img)', 'p:has(em)', '.katex-block']) {
      const elements = rendered.locator(selector);
      expect(await elements.count(), selector).toBeGreaterThan(0);
      expect(await elements.evaluateAll(elements => elements.map(element => parseFloat(getComputedStyle(element).textIndent)))).toEqual(Array(await elements.count()).fill(0));
    }
    const codeParagraph = rendered.locator('p').filter({ hasText: '单独的代码段落' });
    await expect(codeParagraph).toHaveCount(1);
    expect(await codeParagraph.evaluate(element => parseFloat(getComputedStyle(element).textIndent))).toBe(0);
  };
  await assertLayout('article', true);
  const lines = await page.locator('article > p').first().evaluate(element => {
    const text = element.firstChild!, range = document.createRange();
    const positions = [];
    for (let i = 0; i < (text.textContent?.length ?? 0); i++) {
      range.setStart(text, i); range.setEnd(text, i + 1);
      const rect = range.getBoundingClientRect();
      positions.push({ x: rect.x - element.getBoundingClientRect().x, y: rect.y });
    }
    return { first: positions[0], second: positions.find(position => position.y > positions[0].y + 5), font: parseFloat(getComputedStyle(element).fontSize) };
  });
  expect(lines.first.x).toBeCloseTo(lines.font * 2, 0);
  expect(lines.second!.x).toBeLessThan(2);
  await page.screenshot({ path: testInfo.outputPath('chinese-paragraph-reading.png'), fullPage: true });
  await openInlineEditor(page);
  await assertLayout('#live-markdown-editor .vditor-ir [contenteditable="true"]', true);
  await page.screenshot({ path: testInfo.outputPath('chinese-paragraph-preview.png') });
  await setDocumentProperties(page, 'title: 中文排版\nparagraph_indent: none\n');
  await expect.poll(() => liveEditor(page).locator(':scope > p').first().evaluate(element => getComputedStyle(element).textIndent)).toBe('0px');
  await assertLayout('#live-markdown-editor .vditor-ir [contenteditable="true"]', false);
  await setDocumentProperties(page, 'title: 中文排版\nparagraph_indent: 2em\n');
  await expect.poll(() => liveEditor(page).locator(':scope > p').first().evaluate(element => parseFloat(getComputedStyle(element).textIndent) / parseFloat(getComputedStyle(element).fontSize))).toBe(2);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await assertLayout('article', true);
  const downloaded = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
  expect(downloaded).toContain(body);
  expect(downloaded).not.toMatch(/\u3000|&emsp;|&#(?:x2003|8195);/i);
  const english = await page.request.post(applicationUrl + '/new', { form: { vault: 'default', title: 'English default', content: 'A normal English paragraph.' }, headers: { Accept: 'application/json' } });
  await page.goto(applicationUrl + (await english.json()).url);
  expect(await page.locator('article > p').evaluate(element => getComputedStyle(element).textIndent)).toBe('0px');
});

test('an agent can retrieve the MCP guide and create a working Mermaid and HTML example', async ({ page, applicationUrl }) => {
  const client = new Client({ name: 'guide-example-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
  try {
    const guide = await client.callTool({ name: 'get_writing_guide', arguments: { topic: 'examples' } });
    expect(guide.isError).toBeFalsy();
    const markdown = String(guide.structuredContent?.markdown).match(/````markdown\r?\n([\s\S]*?)\r?\n````/)?.[1];
    expect(markdown).toBeTruthy();
    const created = await reviewedWrite(client, 'create_document', { vault_id: 'default', title: 'Agent guide example', content: markdown });
    expect(created.isError).toBeFalsy();
    const uri = String(created.structuredContent?.uri);
    const read = await client.callTool({ name: 'read_document', arguments: { uri } });
    expect(String(read.structuredContent?.content)).toContain(markdown!);
    await page.goto(applicationUrl + '/document?uri=' + encodeURIComponent(uri));
    await expect(page.locator('.mermaid-diagram[data-mermaid-state="rendered"]')).toHaveCount(1);
    await expect(page.locator('.html-diagram[data-html-state="rendered"]')).toHaveCount(1);
    const html = page.locator('.html-diagram').frameLocator('iframe');
    await expect(html.getByRole('button', { name: 'Web', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await html.getByRole('button', { name: 'MCP', exact: true }).click();
    await expect(html.locator('#detail')).toContainText('Agent');
    await expect(html.getByRole('button', { name: 'MCP', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally { await client.close(); }
});

test('browse, search, edit preview, download and upload', async ({ page, applicationUrl }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(applicationUrl);
  await expect(page.getByRole('heading', { name: /知识库/, level: 1 })).toBeVisible();
  await expect(page.locator('svg.lucide').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('knowledge-base.png'), fullPage: true });
  await page.getByRole('link', { name: 'default', exact: true }).click();

  await page.getByRole('link', { name: '项目设计', exact: true }).click();
  await expect(page.getByRole('heading', { name: '项目设计', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('document.png'), fullPage: true });

  await openActions(page, '文档操作');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '下载', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('项目设计.md');
  await openInlineEditor(page);
  const editor = liveEditor(page);
  await expect(liveEditor(page)).toContainText('数据模型');
  await page.screenshot({ path: testInfo.outputPath('markdown-editor.png'), fullPage: true });
  await replaceLiveMarkdown(editor, '# 修改后的标题\n\n实时预览内容。');
  await expect(liveEditor(page)).toContainText('实时预览内容');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  await expect(page).toHaveURL(/\/document\?/);
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await expect(page.locator('article')).toContainText('实时预览内容。');
  await expect(page.locator('article > h1')).toHaveCount(0);

  await page.getByRole('searchbox', { name: '搜索知识库' }).fill('实时预览');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.result-item')).toHaveCount(1);
  await page.locator('.result-location').click();
  await openActions(page, '导入文档');
  await page.getByLabel('Markdown 文档').setInputFiles({ name: '上传笔记.md', mimeType: 'text/markdown', buffer: Buffer.from('# 上传内容\n\n上传验证。') });
  await page.getByRole('button', { name: '上传 Markdown' }).click();
  await expect(page.getByRole('link', { name: '上传笔记', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('live writing tools, local drafts and conflict protection', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/?vault=default');
  await page.getByRole('link', { name: '项目设计', exact: true }).click();
  await openInlineEditor(page);
  const editor = liveEditor(page);
  await replaceLiveMarkdown(editor, '写作体验验证');
  await editor.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '加粗', exact: true }).click();
  await expect(editor).toHaveText('**写作体验验证**');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor).toHaveText('写作体验验证');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(editor).toHaveText('**写作体验验证**');
  await expect(liveEditor(page).locator('strong')).toHaveText('写作体验验证');
  await expect(editor).toBeVisible();
  await expect(page.locator('button[data-mode]')).toHaveCount(0);
  await expect(page.locator('[data-focus-editor] svg.lucide-maximize-2')).toBeVisible();
  await page.getByRole('button', { name: '专注模式', exact: true }).click();
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('writing-focused.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await openInlineEditor(page);
  await expect(editor).toHaveText('**写作体验验证**');
  await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
  await editor.press('ControlOrMeta+s');
  await expect(page.locator('#save-status')).toHaveText('已保存');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))
    .every(key => localStorage.getItem('coral:draft-resolved:' + JSON.parse(localStorage.getItem(key)!).id) === '1'))).toBeTruthy();

  // Simulate an Obsidian edit while the browser holds an older version.
  const uri = await page.locator('#document-edit-form [name="uri"]').inputValue();
  const version = await page.locator('#document-edit-form [name="version"]').inputValue();
  const response = await page.request.post(applicationUrl + '/edit', { form: { uri, version, content: 'Obsidian 外部修改' }, headers: { Accept: 'application/json' } });
  expect(response.ok()).toBeTruthy();
  await replaceLiveMarkdown(editor, '浏览器未保存的内容');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-error')).toContainText('文档已被修改');
  await expect(page.getByRole('link', { name: '查看最新版本' })).toBeVisible();
  await expect(page.getByRole('button', { name: '下载我的草稿' })).toBeVisible();
  await expect(editor).toHaveText('浏览器未保存的内容');
  await expect(page.locator('#save-status')).toHaveText('保存失败');
  const latest = await (await page.request.get(applicationUrl + '/api/document?uri=' + encodeURIComponent(uri))).json();
  expect(latest.content).toContain('Obsidian 外部修改');
  await page.screenshot({ path: testInfo.outputPath('writing-conflict.png'), fullPage: true });
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await openInlineEditor(page);
  await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
  await expect(editor).toHaveText('浏览器未保存的内容');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-error')).toContainText('文档已被修改');
});

test('search returns to the same scoped result page after reading and editing', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const root = join(applicationDirectory, 'obsdian/default');
  for (let i = 1; i <= 25; i++) writeFileSync(join(root, `search-${i}.md`), `---\ntitle: 查找笔记 ${i}\n---\n回到原处的搜索流程。`);
  const query = '回到 原处';
  await page.goto(applicationUrl + '/search?' + new URLSearchParams({ q: query, vault: 'default', cursor: '20' }));
  await expect(page.locator('.result-item')).toHaveCount(5);
  await expect(page.locator('.snippet mark').first()).toContainText('回到');
  await page.locator('.result-item > a').first().click();
  await expect(page.getByRole('link', { name: '返回搜索', exact: true })).toBeVisible();
  await openInlineEditor(page);
  await replaceLiveMarkdown(liveEditor(page), '回到原处的搜索流程，补充阅读记录。');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await page.getByRole('link', { name: '返回搜索', exact: true }).click();
  const returned = new URL(page.url());
  expect(returned.searchParams.get('q')).toBe(query);
  expect(returned.searchParams.get('vault')).toBe('default');
  expect(returned.searchParams.get('cursor')).toBe('20');
  await expect(page.locator('.result-item:target')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('search-return.png'), fullPage: true });
});

test('deep folder stays visible and long reading resumes after editing and an MCP update', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const root = join(applicationDirectory, 'obsdian/default');
  for (let i = 0; i < 100; i++) mkdirSync(join(root, `folder${String(i).padStart(3, '0')}`));
  const directory = 'folder099/长文阅读';
  mkdirSync(join(root, directory));
  const body = Array.from({ length: 20 }, (_, i) => `## 第 ${i + 1} 节\n\n` + '阅读位置与文档更新需要保持连续。\n\n'.repeat(8)).join('\n');
  writeFileSync(join(root, directory, '1.md'), '---\ntitle: 长文阅读样例\n---\n' + body);
  writeFileSync(join(root, directory, '2.md'), '---\ntitle: 接下来的一篇\n---\n第二篇内容。');
  const uri = 'coral://vault/default/' + directory.split('/').map(encodeURIComponent).join('/') + '/1.md';
  const url = applicationUrl + '/document?uri=' + encodeURIComponent(uri);
  await page.goto(url);
  const folder = page.getByRole('link', { name: '打开文件夹：' + directory, exact: true });
  const folderBox = (await folder.boundingBox())!, sidebarBox = (await page.locator('.sidebar-scroll').boundingBox())!;
  expect(folderBox.y).toBeGreaterThanOrEqual(sidebarBox.y);
  expect(folderBox.y + folderBox.height).toBeLessThanOrEqual(sidebarBox.y + sidebarBox.height + 1);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.locator('article h2').nth(9).evaluate(element => element.scrollIntoView());
  const position = await page.evaluate(() => scrollY);
  await expect.poll(() => page.evaluate(uri => Boolean(localStorage.getItem('coral:reading-position:' + uri)), uri)).toBeTruthy();
  await openInlineEditor(page);
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(position - 80);
  const client = new Client({ name: 'reading-update-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
  try {
    const read = await client.callTool({ name: 'read_document', arguments: { uri, max_chars: 64000 } });
    const updated = await reviewedWrite(client, 'update_document', { uri, version: read.structuredContent!.version, content: String(read.structuredContent!.content) + '\n## Agent 新增章节\n\nAgent 添加的新内容。' });
    expect(updated.isError).toBeFalsy();
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-reading-update]')).toBeVisible();
    await expect(page.locator('article')).not.toContainText('Agent 添加的新内容。');
    const articleTop = await page.locator('article').evaluate(element => element.getBoundingClientRect().top);
    await page.route('**/api/document/version?**', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '更新检查暂时不可用' }) }));
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-document-update-error]')).toBeVisible();
    await expect(page.locator('[data-document-update-error]')).toHaveText('更新检查暂时不可用');
    await expect(page.locator('[data-reading-update]')).toBeHidden();
    expect(await page.locator('article').evaluate(element => element.getBoundingClientRect().top)).toBe(articleTop);
    await page.unroute('**/api/document/version?**');
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-reading-update]')).toBeVisible();
    await expect(page.locator('[data-document-update-error]')).toBeHidden();
    await page.getByRole('button', { name: '加载更新', exact: true }).click();
    await expect(page.locator('article')).toContainText('Agent 添加的新内容。');
    await expect(page.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('link', { name: 'Agent 新增章节', exact: true })).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(position - 80);
    await page.screenshot({ path: testInfo.outputPath('reading-resumed.png') });
    let navigations = 0;
    page.on('framenavigated', () => navigations++);
    await page.waitForLoadState('networkidle');
    await Promise.all([
      page.waitForResponse(response => response.url().includes('/api/document/version?')),
      page.evaluate(() => dispatchEvent(new Event('focus'))),
    ]);
    expect(navigations).toBe(0);
  } finally { await client.close(); }
  await page.getByRole('navigation', { name: '文末阅读导航' }).getByRole('link', { name: /下一篇/ }).click();
  await expect(page.locator('.page-head h1')).toHaveText('接下来的一篇');
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.goto(url + '#' + encodeURIComponent('第-3-节'));
  await expect.poll(() => page.locator('article h2').nth(2).evaluate(element => element.getBoundingClientRect().top)).toBeLessThan(180);
});

test('two new documents retain independent drafts and saving clears only its own draft', async ({ page, context, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/new?vault=default');
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('第一份草稿');
  await replaceLiveMarkdown(liveEditor(page), '第一份未完成正文');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  const second = await context.newPage();
  try {
    await second.goto(applicationUrl + '/new?vault=default');
    await second.getByRole('textbox', { name: '标题', exact: true }).fill('第二份草稿');
    await replaceLiveMarkdown(liveEditor(second), '第二份未完成正文');
    await expect(second.locator('#save-status')).toHaveText('草稿已存于本机');
    expect(new URL(second.url()).searchParams.get('draft')).not.toBe(new URL(page.url()).searchParams.get('draft'));
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.locator('.page-head h1')).toHaveText('第一份草稿');
    second.once('dialog', dialog => dialog.accept());
    await second.reload();
    await expect(second.getByRole('textbox', { name: '标题', exact: true })).toHaveValue('第二份草稿');
    await expect(liveEditor(second)).toHaveText('第二份未完成正文');
    expect(await second.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:')).map(key => JSON.parse(localStorage.getItem(key)!)).every(draft => draft.title === '第二份草稿'))).toBeTruthy();
    await second.screenshot({ path: testInfo.outputPath('independent-draft.png') });
  } finally { await second.close({ runBeforeUnload: false }); }
});

test('saved reading position survives an image loading above the current section', async ({ page, applicationUrl, applicationDirectory }) => {
  const root = join(applicationDirectory, 'obsdian/default');
  writeFileSync(join(root, 'image-reading.md'), '---\ntitle: 图片加载后的阅读位置\n---\n## 开头\n\n![[assets/pixel.png|600]]\n\n## 当前章节\n\n' + '继续阅读的正文。\n\n'.repeat(80));
  const uri = 'coral://vault/default/image-reading.md';
  await page.goto(applicationUrl + '/document?uri=' + encodeURIComponent(uri));
  const current = page.locator('article h2').nth(1);
  await current.evaluate(element => element.scrollIntoView());
  await expect.poll(() => page.evaluate(uri => JSON.parse(localStorage.getItem('coral:reading-position:' + uri) ?? 'null')?.heading, uri)).toBe('当前章节');
  const top = await current.evaluate(element => element.getBoundingClientRect().top);
  await page.route('**/asset?*', async route => {
    const response = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 700));
    await route.fulfill({ response });
  });
  await page.reload();
  await expect.poll(() => current.evaluate((element, previousTop) => Math.abs(element.getBoundingClientRect().top - previousTop), top)).toBeLessThan(30);
});

interface StoredDraftRecord {
  id: string;
  writer: string;
  resource: string;
  content: string;
  version: string;
  state: 'active' | 'discarded';
}

interface StoredDraftEntry {
  key: string;
  raw: string;
  record: StoredDraftRecord;
  resolved: boolean;
}

interface DraftStorageEvent {
  key: string | null;
  newValue: string | null;
}

interface DraftOwnerVisibility {
  epoch: number;
  state: DocumentVisibilityState;
  processedState: DocumentVisibilityState;
}

interface DraftOwnerCheckpoint {
  entry: StoredDraftEntry;
  visibility: DraftOwnerVisibility;
}

async function storedDraftEntries(page: Page, resource: string): Promise<StoredDraftEntry[]> {
  return page.evaluate(resource => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:')).map(key => {
    const raw = localStorage.getItem(key)!;
    const record = JSON.parse(raw) as StoredDraftRecord;
    return { key, raw, record, resolved: localStorage.getItem('coral:draft-resolved:' + record.id) === '1' };
  }).filter(entry => entry.record.resource === resource), resource);
}

async function waitForDraft(page: Page, resource: string, content: string, previousKeys: string[] = []): Promise<StoredDraftEntry> {
  const matches = (entry: StoredDraftEntry) => entry.record.state === 'active' && entry.record.content === content && !previousKeys.includes(entry.key);
  await expect.poll(async () => (await storedDraftEntries(page, resource))
    .filter(entry => entry.record.state === 'active' && !previousKeys.includes(entry.key)).map(entry => entry.record.content)).toContain(content);
  const entry = (await storedDraftEntries(page, resource)).find(matches)!;
  expect(entry.resolved).toBe(false);
  return entry;
}

async function draftOwnerVisibility(page: Page): Promise<DraftOwnerVisibility> {
  return page.evaluate(() => {
    const owner = (window as unknown as Window & { generatedDraftOwner: { epoch: number; processedState: DocumentVisibilityState } }).generatedDraftOwner;
    return { epoch: owner.epoch, state: document.visibilityState, processedState: owner.processedState };
  });
}

async function showDraftObserver(observer: Page, owner: Page) {
  await observer.bringToFront();
  await expect.poll(() => observer.evaluate(() => document.visibilityState), { message: 'Harness requires the directory observer to stay visible' }).toBe('visible');
  await expect.poll(async () => {
    const visibility = await draftOwnerVisibility(owner);
    return visibility.processedState === visibility.state;
  }, { message: 'Harness requires the owner visibility event to finish' }).toBe(true);
}

async function checkpointDraftOwner(owner: Page, expected: StoredDraftEntry): Promise<DraftOwnerCheckpoint> {
  const before = await draftOwnerVisibility(owner);
  const entries = (await storedDraftEntries(owner, expected.record.resource)).filter(entry => entry.record.state === 'active'
    && entry.record.writer === expected.record.writer && entry.record.content === expected.record.content
    && entry.record.version === expected.record.version);
  const after = await draftOwnerVisibility(owner);
  expect(after, 'Harness quiescence failed while capturing the owner record').toEqual(before);
  expect(after.processedState, 'Harness requires the owner visibility event to finish').toBe(after.state);
  expect(entries, 'The owner must retain its exact unsaved content and version').toHaveLength(1);
  expect(entries[0].resolved).toBe(false);
  return { entry: entries[0], visibility: after };
}

async function expectQuiescentDraft(owner: Page, observer: Page, checkpoint: DraftOwnerCheckpoint): Promise<DraftOwnerCheckpoint> {
  const before = await draftOwnerVisibility(owner);
  const observed = await observer.evaluate(key => ({ state: document.visibilityState, raw: localStorage.getItem(key) }), checkpoint.entry.key);
  const after = await draftOwnerVisibility(owner);
  const stable = before.epoch === checkpoint.visibility.epoch && after.epoch === checkpoint.visibility.epoch
    && before.state === checkpoint.visibility.state && after.state === checkpoint.visibility.state
    && before.processedState === before.state && after.processedState === after.state && observed.state === 'visible';
  expect.soft(stable, 'Harness quiescence failed: visibility changed; raw equality was not evaluated').toBe(true);
  if (stable) {
    expect(observed.raw).toBe(checkpoint.entry.raw);
    return checkpoint;
  }
  return checkpointDraftOwner(owner, checkpoint.entry);
}

async function selectRecoveryEntry(page: Page, id: string) {
  const choices = page.getByRole('combobox', { name: '选择本地草稿', exact: true, includeHidden: true });
  await expect(choices.locator(`option[value="${id}"]`)).toHaveCount(1);
  if (await choices.isVisible()) await choices.selectOption(id);
  else {
    await expect(choices.locator('option')).toHaveCount(1);
    expect(await choices.inputValue()).toBe(id);
  }
}

async function restoreStoredDraft(page: Page, resource: string, entry: StoredDraftEntry): Promise<StoredDraftEntry> {
  const previousKeys = (await storedDraftEntries(page, resource)).map(entry => entry.key);
  await selectRecoveryEntry(page, entry.record.id);
  await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
  await expect.poll(() => editorContent(page)).toBe(entry.record.content);
  return waitForDraft(page, resource, entry.record.content, previousKeys);
}

async function expectLiveDirectoryDraft(page: Page, entry: StoredDraftEntry) {
  await expect.poll(() => page.evaluate(key => (window as unknown as Window & { generatedDraftStorageEvents: DraftStorageEvent[] })
    .generatedDraftStorageEvents.some(event => event.key === key && event.newValue !== null), entry.key)).toBe(true);
  await expect(page.locator(`[data-directory-drafts] a[href*="recover=${encodeURIComponent(entry.record.id)}"]`)).toBeVisible();
}

const generatedDraftBodies = [
  { submitted: '# Submitted\n\nSaved body.\n', saver: '# Saver pending\n\nKeep this exact text.\n',
    peerBefore: '# Peer before\n\nEarlier peer text.\n', peer: '# Peer pending\n\nKeep the other text.\n' },
  { submitted: '# 已提交\n\n已保存正文。😀\n', saver: '# 保存页待处理\n\n保留这一段。😀\n',
    peerBefore: '# 另一页原稿\n\n原有正文。中文\n', peer: '# 另一页待处理\n\n保留另一段。😀中文\n' },
] as const;

for (const copied of [false, true]) for (const saverIndex of [0, 1]) {
  for (const beforeAcknowledgement of [false, true]) for (const action of ['edit', 'reload', 'discard'] as const) {
    const caseId = `${copied ? 'copied' : 'independent'}-save-${saverIndex + 1}-${beforeAcknowledgement ? 'before' : 'after'}-${action}`;
    const sampleBodies = generatedDraftBodies[(Number(copied) + saverIndex + Number(beforeAcknowledgement)) % generatedDraftBodies.length];
    test('generated two-tab draft ownership ' + caseId, async ({ page, context, applicationUrl }) => {
      const second = await context.newPage();
      const observer = await context.newPage();
      const saver = saverIndex === 0 ? page : second;
      const peer = saverIndex === 0 ? second : page;
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      const pageErrors: string[] = [];
      for (const current of [page, second, observer]) current.on('pageerror', error => pageErrors.push(error.message));
      try {
        for (const writer of [page, second]) await writer.addInitScript(() => {
          const owner = { epoch: 0, processedState: document.visibilityState };
          Object.defineProperty(window, 'generatedDraftOwner', { value: owner });
          document.addEventListener('visibilitychange', () => { owner.epoch++; owner.processedState = document.visibilityState; });
        });
        const createdResponse = await page.request.post(applicationUrl + '/new', { form: {
          vault: 'default', title: 'draft-property-' + caseId, content: '# Initial content\n',
        }, headers: { Accept: 'application/json' } });
        expect(createdResponse.ok()).toBe(true);
        const created = await createdResponse.json() as { uri: string };
        const savedInitial = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri: created.uri }))).text();
        const prefix = savedInitial.slice(0, savedInitial.indexOf('# Initial content'));
        const bodies = { submitted: prefix + sampleBodies.submitted, saver: prefix + sampleBodies.saver,
          peerBefore: prefix + sampleBodies.peerBefore, peer: prefix + sampleBodies.peer };
        const target = applicationUrl + '/edit?' + new URLSearchParams({ uri: created.uri });
        await page.goto(target);
        await expect(liveEditor(page)).toBeVisible();
        await expect(page).toHaveURL(/[?&]draft=[A-Za-z0-9_-]{8,100}(?:&|$)/);
        await second.goto(copied ? page.url() : target);
        await expect(liveEditor(second)).toBeVisible();
        await expect(second).toHaveURL(/[?&]draft=[A-Za-z0-9_-]{8,100}(?:&|$)/);
        const firstEditorId = new URL(page.url()).searchParams.get('draft');
        const secondEditorId = new URL(second.url()).searchParams.get('draft');
        expect(firstEditorId).toBeTruthy();
        expect(secondEditorId).toBeTruthy();
        expect(firstEditorId === secondEditorId).toBe(copied);
        const savingEditor = liveEditor(saver);
        const peerEditor = liveEditor(peer);
        await replaceLiveMarkdown(savingEditor, sampleBodies.submitted);
        const submittedDraft = await waitForDraft(saver, created.uri, bodies.submitted);
        await replaceLiveMarkdown(peerEditor, sampleBodies.peerBefore);
        const initialPeer = await waitForDraft(peer, created.uri, bodies.peerBefore);
        expect(initialPeer.record.id).not.toBe(submittedDraft.record.id);
        expect(initialPeer.record.writer).not.toBe(submittedDraft.record.writer);
        await waitForDraft(peer, created.uri, bodies.submitted);
        await observer.addInitScript(() => {
          const events: DraftStorageEvent[] = [];
          Object.defineProperty(window, 'generatedDraftStorageEvents', { value: events });
          window.addEventListener('storage', event => events.push({ key: event.key, newValue: event.newValue }));
        });
        await observer.goto(applicationUrl + '/?vault=default');
        let committed!: (data: { version: string }) => void;
        let rejectCommit!: (reason: unknown) => void;
        const serverCommitted = new Promise<{ version: string }>((resolve, reject) => { committed = resolve; rejectCommit = reject; });
        await saver.route('**/edit', async route => {
          if (route.request().method() !== 'POST') { await route.continue(); return; }
          try {
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            committed(await response.json() as { version: string });
            await hold;
            await route.fulfill({ response });
          } catch (error) { rejectCommit(error); throw error; }
        });
        await saver.getByRole('button', { name: '保存', exact: true }).click();
        const acknowledged = await serverCommitted;
        await expect(saver.locator('#save-status')).toHaveText('正在保存…');
        await replaceLiveMarkdown(savingEditor, sampleBodies.saver);
        let saverDraft = await waitForDraft(saver, created.uri, bodies.saver);
        expect(saverDraft.record.writer).toBe(submittedDraft.record.writer);
        await expectLiveDirectoryDraft(observer, saverDraft);
        const downloadUrl = applicationUrl + '/download?' + new URLSearchParams({ uri: created.uri });
        const savedDownload = await page.request.get(downloadUrl);
        expect(savedDownload.ok()).toBe(true);
        const savedBytes = await savedDownload.body();
        expect(savedBytes.toString('utf8').endsWith(bodies.submitted)).toBe(true);
        const readUrl = applicationUrl + '/api/document?' + new URLSearchParams({ uri: created.uri, max_chars: '64000' });
        const savedReadResponse = await page.request.get(readUrl);
        expect(savedReadResponse.ok()).toBe(true);
        const savedRead = await savedReadResponse.json() as { content: string; version: string; next_offset: number | null };
        expect(savedRead.next_offset).toBeNull();
        expect(savedRead.version).toBe(acknowledged.version);
        expect(savedRead.content.endsWith(bodies.submitted)).toBe(true);
        expect(savedRead.content).not.toContain(bodies.saver);
        expect(savedRead.content).not.toContain(bodies.peer);
        if (!beforeAcknowledgement) {
          release();
          await expect(saver.locator('#save-status')).toHaveText('草稿已存于本机');
          await expect(saver.locator('[name="version"]')).toHaveValue(acknowledged.version);
          saverDraft = await waitForDraft(saver, created.uri, bodies.saver, [saverDraft.key]);
          expect(saverDraft.record.version).toBe(acknowledged.version);
        }
        await showDraftObserver(observer, saver);
        let ownerCheckpoint = await checkpointDraftOwner(saver, saverDraft);
        saverDraft = ownerCheckpoint.entry;
        await replaceLiveMarkdown(peerEditor, sampleBodies.peer);
        let peerDraft = await waitForDraft(peer, created.uri, bodies.peer);
        await expectLiveDirectoryDraft(observer, peerDraft);
        ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
        const peerVersion = peerDraft.record.version;
        if (action !== 'edit') {
          peer.once('dialog', dialog => dialog.accept());
          await peer.reload();
          await expect(liveEditor(peer)).toBeVisible();
          ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
          peerDraft = (await checkpointDraftOwner(peer, peerDraft)).entry;
          if (action === 'discard') {
            await selectRecoveryEntry(peer, peerDraft.record.id);
            const editorBeforeDiscard = await editorContent(peer);
            await peer.getByRole('button', { name: '丢弃草稿', exact: true }).click();
            await expect.poll(() => editorContent(peer)).toBe(editorBeforeDiscard);
            await expect.poll(async () => (await storedDraftEntries(peer, created.uri))
              .some(entry => entry.record.state === 'discarded' && entry.record.content === bodies.peer)).toBe(true);
            ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
            const keysBeforeUndo = (await storedDraftEntries(peer, created.uri)).map(entry => entry.key);
            await peer.getByRole('button', { name: '撤销丢弃', exact: true }).click();
            await expect.poll(() => editorContent(peer)).toBe(editorBeforeDiscard);
            peerDraft = await waitForDraft(peer, created.uri, bodies.peer, keysBeforeUndo);
            ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
          }
          peerDraft = await restoreStoredDraft(peer, created.uri, peerDraft);
          ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
        }
        await expect.poll(() => editorContent(peer)).toBe(bodies.peer);
        await expect(peer.locator('[name="version"]')).toHaveValue(peerVersion);
        if (beforeAcknowledgement) {
          release();
          await expect(saver.locator('#save-status')).toHaveText('草稿已存于本机');
          await expect(saver.locator('[name="version"]')).toHaveValue(acknowledged.version);
          saverDraft = await waitForDraft(saver, created.uri, bodies.saver, [ownerCheckpoint.entry.key]);
          expect(saverDraft.record.version).toBe(acknowledged.version);
          ownerCheckpoint = await checkpointDraftOwner(saver, saverDraft);
        }
        await expect.poll(() => editorContent(saver)).toBe(bodies.saver);
        ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
        const beforeConflictKeys = (await storedDraftEntries(peer, created.uri)).map(entry => entry.key);
        const conflictResponse = peer.waitForResponse(response => new URL(response.url()).pathname === '/edit'
          && response.request().method() === 'POST');
        await peer.getByRole('button', { name: '保存', exact: true }).click();
        expect((await conflictResponse).status()).toBe(409);
        await expect(peer.locator('#save-error')).toContainText('文档已被修改');
        await expect.poll(() => editorContent(peer)).toBe(bodies.peer);
        peerDraft = await waitForDraft(peer, created.uri, bodies.peer, beforeConflictKeys);
        ownerCheckpoint = await expectQuiescentDraft(saver, observer, ownerCheckpoint);
        saverDraft = ownerCheckpoint.entry;
        const afterDownload = await page.request.get(downloadUrl);
        expect(afterDownload.ok()).toBe(true);
        expect(await afterDownload.body()).toEqual(savedBytes);
        const afterReadResponse = await page.request.get(readUrl);
        expect(afterReadResponse.ok()).toBe(true);
        const afterRead = await afterReadResponse.json() as { content: string; version: string };
        expect(afterRead.content).toBe(savedRead.content);
        expect(afterRead.version).toBe(savedRead.version);
        const keysBeforeRecovery = (await storedDraftEntries(peer, created.uri)).map(entry => entry.key);
        const peerRecoveryWriter = peerDraft.record.writer;
        await showDraftObserver(observer, peer);
        await showDraftObserver(observer, saver);
        saverDraft = (await checkpointDraftOwner(saver, saverDraft)).entry;
        const retainedPeer = (await storedDraftEntries(peer, created.uri)).find(entry => entry.key === peerDraft.key);
        peerDraft = retainedPeer ?? await waitForDraft(peer, created.uri, bodies.peer, keysBeforeRecovery);
        expect(peerDraft.record.content).toBe(bodies.peer);
        expect(peerDraft.record.version).toBe(peerVersion);
        expect(peerDraft.record.writer).toBe(peerRecoveryWriter);
        await expectLiveDirectoryDraft(observer, saverDraft);
        await expectLiveDirectoryDraft(observer, peerDraft);
        const saverRecovery = observer.locator(`[data-directory-drafts] a[href*="recover=${encodeURIComponent(saverDraft.record.id)}"]`);
        await saverRecovery.click();
        if (await editorContent(observer) !== bodies.saver) await restoreStoredDraft(observer, created.uri, saverDraft);
        await expect.poll(() => editorContent(observer)).toBe(bodies.saver);
        observer.once('dialog', dialog => dialog.accept());
        await observer.goto(applicationUrl + '/?vault=default');
        await observer.locator(`[data-directory-drafts] a[href*="recover=${encodeURIComponent(peerDraft.record.id)}"]`).click();
        if (await editorContent(observer) !== bodies.peer) await restoreStoredDraft(observer, created.uri, peerDraft);
        await expect.poll(() => editorContent(observer)).toBe(bodies.peer);
        await expect.poll(() => editorContent(saver)).toBe(bodies.saver);
        await expect.poll(() => editorContent(peer)).toBe(bodies.peer);
        const recoveredDownload = await page.request.get(downloadUrl);
        expect(recoveredDownload.ok()).toBe(true);
        expect(await recoveredDownload.body()).toEqual(savedBytes);
        expect(pageErrors).toEqual([]);
      } finally {
        release();
        try { await saver.unrouteAll({ behavior: 'wait' }); }
        finally {
          await second.close({ runBeforeUnload: false });
          await observer.close({ runBeforeUnload: false });
        }
      }
    });
  }
}

test('typing during a delayed save leaves an accurate pending draft status', async ({ page, applicationUrl }) => {
  await page.goto(applicationUrl + '/?vault=default');
  await page.getByRole('link', { name: '项目设计', exact: true }).click();
  await openInlineEditor(page);
  const editor = liveEditor(page);
  await replaceLiveMarkdown(editor, '这部分已提交');
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/edit', async route => {
    const response = await route.fetch();
    await hold;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('正在保存…');
  await replaceLiveMarkdown(editor, '这部分已提交\n继续输入尚未提交');
  release();
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  const uri = await page.locator('#document-edit-form input[name="uri"]').inputValue();
  const read = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri }))).json();
  expect(read.content).not.toContain('继续输入尚未提交');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
});

test('same-note tabs keep independent drafts and directory recovery preserves conflict protection', async ({ page, context, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  const target = applicationUrl + '/edit?' + new URLSearchParams({ uri });
  await page.goto(target);
  await expect(liveEditor(page)).toBeVisible();
  const initial = await editorContent(page);
  const prefix = initial.slice(0, initial.indexOf('# 数据模型'));
  await liveEditor(page).press('ControlOrMeta+A');
  await page.keyboard.insertText('First tab work');
  await expect.poll(() => editorContent(page)).toBe(prefix + 'First tab work');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  const second = await context.newPage();
  await second.goto(target);
  await expect(liveEditor(second)).toBeVisible();
  await expect.poll(() => editorContent(second)).toBe(prefix + 'First tab work');
  await expect(liveEditor(second)).toHaveText('First tab work');
  await liveEditor(second).press('ControlOrMeta+A');
  await second.keyboard.insertText('Second tab work');
  await expect.poll(() => editorContent(second)).toBe(prefix + 'Second tab work');
  await expect(second.locator('#save-status')).toHaveText('草稿已存于本机');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  await second.close({ runBeforeUnload: false });
  await page.goto(applicationUrl + '/?vault=default');
  await page.getByRole('link', { name: '恢复草稿：项目设计', exact: true }).click();
  await expect(page.getByRole('button', { name: '恢复草稿', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
  await expect(liveEditor(page)).toHaveText('Second tab work');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-error')).toContainText('文档已被修改');
  const current = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri }))).json();
  expect(current.content).toContain('First tab work');
});

test('a second writer saving first preserves the original tab and copied-URL draft', async ({ page, context, applicationUrl }) => {
  for (const copied of [false, true]) {
    const title = copied ? 'reverse-copy' : 'reverse-independent';
    const created = await (await page.request.post(applicationUrl + '/new', { form: {
      vault: 'default', title, content: '# Initial content',
    }, headers: { Accept: 'application/json' } })).json();
    const target = applicationUrl + '/edit?' + new URLSearchParams({ uri: created.uri });
    const first = await context.newPage();
    const second = await context.newPage();
    try {
      await first.goto(target);
      await replaceLiveMarkdown(liveEditor(first), 'Original writer remains recoverable');
      await expect(first.locator('#save-status')).toHaveText('草稿已存于本机');
      await second.goto(copied ? first.url() : target);
      await expect(liveEditor(second)).toHaveText('Original writer remains recoverable');
      await replaceLiveMarkdown(liveEditor(second), 'Second writer saved first');
      await second.getByRole('button', { name: '保存', exact: true }).click();
      await expect(second.locator('#save-status')).toHaveText('已保存');
      expect(await second.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))
        .some(key => JSON.parse(localStorage.getItem(key)!).content.endsWith('Original writer remains recoverable')))).toBeTruthy();
    } finally {
      await first.close({ runBeforeUnload: false }); await second.close({ runBeforeUnload: false });
    }
    const recovery = await context.newPage();
    try {
      await recovery.goto(applicationUrl + '/?vault=default');
      await recovery.getByRole('link', { name: '恢复草稿：' + title, exact: true }).click();
      await recovery.getByRole('button', { name: '恢复草稿', exact: true }).click();
      await expect(liveEditor(recovery)).toHaveText('Original writer remains recoverable');
      await recovery.getByRole('button', { name: '保存', exact: true }).click();
      await expect(recovery.locator('#save-error')).toContainText('文档已被修改');
      const current = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: created.uri }))).json();
      expect(current.content).toContain('Second writer saved first');
    } finally { await recovery.close({ runBeforeUnload: false }); }
  }
});

test('discarding a recovered draft returns to the last acknowledged save', async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  await page.goto(applicationUrl + '/?vault=default');
  await page.evaluate(uri => localStorage.setItem('coral:draft:' + uri, JSON.stringify({
    content: 'Older pending work', title: '', directory: '', version: 'stale-version', updated: Date.now(),
  })), uri);
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  const editor = liveEditor(page);
  await replaceLiveMarkdown(editor, 'The newly saved baseline');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  const savedVersion = await page.locator('[name="version"]').inputValue();
  await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
  await expect(editor).toHaveText('Older pending work');
  await page.getByRole('button', { name: '丢弃草稿', exact: true }).click();
  await expect(editor).toHaveText('The newly saved baseline');
  await expect(page.locator('[name="version"]')).toHaveValue(savedVersion);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
});

for (const legacyUrl of [false, true]) test(`inline writing keeps ${legacyUrl ? 'legacy' : 'new'} unsaved drafts reachable from the directory`, async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri }));
  await openInlineEditor(page);
  await replaceLiveMarkdown(liveEditor(page), 'Unsaved work from icon editing');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  page.once('dialog', dialog => dialog.accept());
  await page.goto(applicationUrl + '/?vault=default');
  if (legacyUrl) {
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))) {
        const record = JSON.parse(localStorage.getItem(key)!);
        const url = new URL(record.url, location.origin);
        url.pathname = '/document';
        record.url = url.pathname + url.search;
        localStorage.setItem(key, JSON.stringify(record));
      }
    });
    await page.reload();
  }
  const recovery = page.getByRole('link', { name: '恢复草稿：项目设计', exact: true });
  await expect(recovery).toBeVisible();
  await recovery.click();
  await expect(liveEditor(page)).toHaveText('Unsaved work from icon editing');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  const saved = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri }))).json();
  expect(saved.content).toContain('Unsaved work from icon editing');
});

for (const pathname of ['/edit', '/document']) test(`pending recovery survives typing and discarding can be undone after reload from ${pathname}`, async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  await page.goto(applicationUrl + '/?vault=default');
  await page.evaluate(uri => localStorage.setItem('coral:draft:' + uri, JSON.stringify({
    content: 'An older unmerged draft', title: '', directory: '', version: 'stale-version', updated: Date.now(),
  })), uri);
  await page.goto(applicationUrl + pathname + '?' + new URLSearchParams({ uri }));
  if (pathname === '/document') await openInlineEditor(page);
  const editor = liveEditor(page);
  await expect(page.getByRole('button', { name: '恢复草稿', exact: true })).toBeVisible();
  await replaceLiveMarkdown(editor, 'Keep the text typed before recovery');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  await expect(page.getByRole('button', { name: '恢复草稿', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '丢弃草稿', exact: true }).click();
  await expect(page.getByRole('button', { name: '撤销丢弃', exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  if (pathname === '/document') await openInlineEditor(page);
  await expect(editor).toHaveText('Keep the text typed before recovery');
  await page.getByRole('button', { name: '撤销丢弃', exact: true }).click();
  await expect(editor).toHaveText('Keep the text typed before recovery');
  await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
  await expect(editor).toHaveText('An older unmerged draft');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))
    .some(key => JSON.parse(localStorage.getItem(key)!).content.endsWith('Keep the text typed before recovery')))).toBeTruthy();
});

test('discarding an untouched recovery candidate keeps undo available after reload', async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  const editor = liveEditor(page);
  await replaceLiveMarkdown(editor, 'The older draft still needs recovery');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  const version = await page.locator('[name="version"]').inputValue();
  const external = await page.request.post(applicationUrl + '/edit', { form: { uri, version, content: 'External newer body' },
    headers: { Accept: 'application/json' } });
  expect(external.ok()).toBeTruthy();
  const currentServer = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri }))).json();
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.getByRole('button', { name: '恢复草稿', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '丢弃草稿', exact: true }).click();
  await page.reload();
  await expect.poll(() => editorContent(page)).toBe(currentServer.content);
  await expect(page.locator('[name="version"]')).toHaveValue(currentServer.version);
  await page.getByRole('button', { name: '撤销丢弃', exact: true }).click();
  await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
  await expect(editor).toHaveText('The older draft still needs recovery');
  await expect(page.locator('[name="version"]')).toHaveValue(version);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-error')).toContainText('文档已被修改');
  const afterConflict = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri }))).json();
  expect(afterConflict.content).toBe(currentServer.content);
});

test('abandoned new-note drafts are discoverable from their directory', async ({ page, applicationUrl }) => {
  await page.goto(applicationUrl + '/new?vault=default');
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('还没写完的笔记');
  await replaceLiveMarkdown(liveEditor(page), '这份草稿需要能够重新找到。');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('link', { name: '返回', exact: true }).click();
  await page.getByRole('link', { name: '恢复草稿：还没写完的笔记', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '标题', exact: true })).toHaveValue('还没写完的笔记');
  await expect(liveEditor(page)).toHaveText('这份草稿需要能够重新找到。');
});

test('formatting commands toggle the same live text without nesting markup', async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  const editor = liveEditor(page);
  for (const name of ['加粗', '斜体']) {
    await replaceLiveMarkdown(editor, 'Repeated formatting');
    await selectLiveText(editor, 'Repeated formatting');
    const before = await editorContent(page);
    const command = page.getByRole('button', { name, exact: true });
    await command.click();
    await expect(editor.locator(name === '加粗' ? 'strong' : 'em')).toHaveText('Repeated formatting');
    await selectLiveText(editor, 'Repeated formatting');
    await command.click();
    await expect.poll(() => editorContent(page)).toBe(before);
    await expect(editor.locator('strong,em')).toHaveCount(0);
  }
});

test('formatting preserves existing emphasis in full and partial live selections', async ({ page, applicationUrl }) => {
  const uri = 'coral://vault/default/' + encodeURIComponent('项目设计.md');
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  const editor = liveEditor(page);
  for (const scenario of [
    { source: '**bold**', text: 'bold', to: 4, command: '斜体' },
    { source: '*italic*', text: 'italic', to: 6, command: '加粗' },
    { source: '**partial words**', text: 'partial words', to: 7, command: '斜体' },
  ]) {
    await replaceLiveMarkdown(editor, scenario.source);
    const before = await editorContent(page);
    await selectLiveText(editor, scenario.text, 0, scenario.to);
    await page.getByRole('button', { name: scenario.command, exact: true }).click();
    await expect(editor.locator('strong em,em strong')).toHaveText(scenario.text.slice(0, scenario.to));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(before);
    await expect(editor.locator('strong,em')).toHaveText(scenario.text);
  }
});

test('copy feedback is visible, announced, and resets after repeated clicks or rejection', async ({ page, applicationUrl }) => {
  await page.goto(applicationUrl + '/?vault=default');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async () => {} },
  }));
  await openActions(page, '文档操作：项目设计');
  const copy = page.getByRole('button', { name: '复制文档 URI：项目设计', exact: true });
  await copy.click();
  await copy.click();
  await expect(copy.locator('span:not([aria-hidden])')).toHaveText('已复制');
  await expect(page.getByRole('status').filter({ hasText: '已复制' })).toHaveCount(1);
  await expect(copy).toHaveText('复制链接');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async () => { throw new Error('Clipboard unavailable'); } },
  }));
  await copy.click();
  await expect(copy.locator('span:not([aria-hidden])')).toHaveText('复制失败，请重试');
  await expect(page.getByRole('dialog', { name: '手动复制' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '待复制内容' })).toHaveValue(await copy.getAttribute('data-copy') ?? '');
});

test('move notes from the directory and document pages with collision protection', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const root = join(applicationDirectory, 'obsdian/default');
  mkdirSync(join(root, 'work/2026-11'), { recursive: true });
  const raw = '\uFEFF---\r\ntitle: 每日记录\r\ncustom: preserved\r\n---\r\n# 每日记录\r\n\r\n需要完整保留的工作记录。\r\n';
  writeFileSync(join(root, 'work/2026-11-6.md'), raw);
  writeFileSync(join(root, 'work/2026-11/2026-11-6.md'), '已有文件');
  await page.goto(applicationUrl + '/?' + new URLSearchParams({ vault: 'default', directory: 'work' }));
  await openActions(page, '文档操作：每日记录');
  await page.getByRole('link', { name: '移动文档：每日记录', exact: true }).click();
  const destination = page.getByRole('combobox', { name: '目标文件夹', exact: true });
  await destination.selectOption('work/2026-11');
  await page.getByRole('button', { name: '确认移动', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('同名');
  await expect(destination).toHaveValue('work/2026-11');
  expect(readFileSync(join(root, 'work/2026-11/2026-11-6.md'), 'utf8')).toBe('已有文件');
  rmSync(join(root, 'work/2026-11/2026-11-6.md'));
  await page.getByRole('button', { name: '确认移动', exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get('directory') === 'work/2026-11' && url.hash.startsWith('#doc-'));
  expect(readFileSync(join(root, 'work/2026-11/2026-11-6.md'), 'utf8')).toBe(raw);
  expect(() => readFileSync(join(root, 'work/2026-11-6.md'))).toThrow();
  await page.locator('.file-list').getByRole('link', { name: '每日记录', exact: true }).click();
  await expect(page.locator('article')).toContainText('需要完整保留的工作记录。');
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '移动', exact: true }).click();
  await destination.selectOption('');
  await page.screenshot({ path: testInfo.outputPath('move-note.png'), fullPage: true });
  await page.getByRole('button', { name: '确认移动', exact: true }).click();
  await expect(page).toHaveURL(/uri=coral%3A%2F%2Fvault%2Fdefault%2F2026-11-6.md$/);
  await expect(page.locator('.page-head h1')).toHaveText('每日记录');
  expect(readFileSync(join(root, '2026-11-6.md'), 'utf8')).toBe(raw);
});

test('moving and renaming through Web maintains inbound notes, images and a readable result report', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  const root = join(applicationDirectory, 'obsdian/default');
  mkdirSync(join(root, 'work/assets'), { recursive: true });
  mkdirSync(join(root, 'archive'));
  writeFileSync(join(root, 'work/assets/pixel.png'), readFileSync(join(root, 'assets/pixel.png')));
  writeFileSync(join(root, 'work/day.md'), '---\ntitle: 每日工作\ncustom: keep\n---\n# 每日工作\n\n![示意图](assets/pixel.png)');
  writeFileSync(join(root, 'index.md'), '---\ntitle: 工作索引\n---\n[今天的记录](work/day.md)\n\n[[work/day|每日工作]]');
  await page.goto(applicationUrl + '/document?uri=' + encodeURIComponent('coral://vault/default/work/day.md'));
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '移动', exact: true }).click();
  await page.getByRole('combobox', { name: '目标文件夹' }).selectOption('archive');
  await page.getByRole('button', { name: '确认移动' }).click();
  await expect(page.locator('.page-head h1')).toHaveText('每日工作');
  const result = page.getByRole('region', { name: '整理结果' });
  await expect(result).toContainText('已更新 2 篇笔记的链接');
  await result.locator('summary').first().click();
  await expect(result.getByRole('link', { name: 'default/index.md', exact: true })).toBeVisible();
  await expect.poll(() => page.locator('article img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  expect(readFileSync(join(root, 'index.md'), 'utf8')).toContain('(archive/day.md)');
  expect(readFileSync(join(root, 'archive/day.md'), 'utf8')).toContain('../work/assets/pixel.png');
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '文件名称（含扩展名）' }).fill('每日 #100%.md');
  await page.getByRole('button', { name: '保存名称' }).click();
  await expect(page.locator('.page-head h1')).toHaveText('每日工作');
  expect(readFileSync(join(root, 'index.md'), 'utf8')).toContain('archive/' + encodeURIComponent('每日 #100%.md'));
  await expect.poll(() => page.locator('article img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('relocation-report.png'), fullPage: true });
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await openActions(page, '知识库工具');
  await page.getByRole('link', { name: '重命名当前文件夹', exact: true }).click();
  await page.getByRole('textbox', { name: '文件夹名称', exact: true }).fill('归档资料');
  await page.getByRole('button', { name: '保存名称' }).click();
  await expect(page.getByRole('navigation', { name: '当前位置' })).toContainText('归档资料');
  await page.locator('.file-list').getByRole('link', { name: '每日工作', exact: true }).click();
  await expect.poll(() => page.locator('article img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  expect(readFileSync(join(root, 'index.md'), 'utf8')).toContain(encodeURIComponent('归档资料') + '/');
});

for (const sample of [
  { name: 'ascii', source: 'left Select me right', selected: 'Select me', from: 5, to: 14, replaced: 'left 替换 right' },
  { name: 'chinese', source: '鼠标拖选这段文字，应该能看到清晰的选区。', selected: '鼠标拖选这段文字', from: 0, to: 8, replaced: '替换，应该能看到清晰的选区。' },
  { name: 'unicode', source: 'left 😀中文 right', selected: '😀中文', from: 5, to: 9, replaced: 'left 替换 right' },
]) for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark'] as const) for (const reverse of [false, true]) {
  test(`generated live mouse selection paint keeps copy and replace for ${sample.name} at ${width}px in ${colorScheme} ${reverse ? 'backward' : 'forward'}`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: applicationUrl });
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: 'coral://vault/default/项目设计.md' }));
    const editor = liveEditor(page);
    await expect(liveEditor(page)).toBeVisible();
    await editor.click();
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(sample.source);
    await expect(editor).toHaveText(sample.source);
    await editor.press('Home');
    const endpoints = await editor.locator('p').first().evaluate((line, offsets) => offsets.map(offset => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent!.length;
        if (offset <= length) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.collapse(true);
          const box = range.getBoundingClientRect();
          return { x: box.x, y: box.y + box.height / 2 };
        }
        offset -= length;
      }
      throw new Error('Mouse selection endpoint is outside the editor text');
    }), reverse ? [sample.to, sample.from] : [sample.from, sample.to]);
    const before = await page.screenshot();
    await page.mouse.move(endpoints[0].x, endpoints[0].y);
    await page.mouse.down();
    await page.mouse.move(endpoints[1].x, endpoints[1].y, { steps: 15 });
    await page.mouse.up();
    const selection = await page.evaluate(() => {
      const selected = window.getSelection()!;
      const content = document.querySelector('#live-markdown-editor .vditor-ir [contenteditable="true"]')!;
      const offsets = [[selected.anchorNode!, selected.anchorOffset], [selected.focusNode!, selected.focusOffset]] as const;
      return { text: selected.toString(), offsets: offsets.map(([node, offset]) => {
        const range = document.createRange();
        range.selectNodeContents(content);
        range.setEnd(node, offset);
        return range.toString().length;
      }) };
    });
    expect(selection.text.length).toBeGreaterThan(3);
    expect(selection).toEqual({ text: sample.selected, offsets: reverse ? [sample.to, sample.from] : [sample.from, sample.to] });
    const box = await page.evaluate(() => {
        const bounds = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      });
    expect(box.width).toBeGreaterThan(0);
    const points = [-2, -1, 0, 1, 2].map(offset => ({ x: Math.floor(box.x + box.width / 2) + offset, y: Math.floor(box.y + box.height) - 2 }));
    const after = await page.screenshot({ path: testInfo.outputPath('editor-mouse-selection.png') });
    const pixels = await page.evaluate(async ({ screenshots, points }) => {
      return Promise.all(screenshots.map(async data => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return points.map(point => Array.from(context.getImageData(point.x, point.y, 1, 1).data).slice(0, 3));
      }));
    }, { screenshots: [before.toString('base64'), after.toString('base64')], points });
    const differences = points.map((_, point) => pixels[0][point].reduce((difference, value, index) => difference + Math.abs(value - pixels[1][point][index]), 0));
    const samplesPath = testInfo.outputPath('selection-paint-samples.json');
    writeFileSync(samplesPath, JSON.stringify({ box, points, pixels, differences }, null, 2));
    await testInfo.attach('selection-paint-samples', { path: samplesPath, contentType: 'application/json' });
    // Check the painted background, since an opaque active line can hide a valid selection layer.
    expect(differences.filter(difference => difference > 30).length).toBeGreaterThan(points.length / 2);
    await editor.press('ControlOrMeta+c');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sample.selected);
    await page.keyboard.insertText('替换');
    await expect(editor).toHaveText(sample.replaced);
    await editor.press('ControlOrMeta+z');
    await expect(editor).toHaveText(sample.source);
  });
}

test('create a knowledge base then create and upload Markdown documents', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl);
  await page.getByRole('link', { name: '创建知识库', exact: true }).click();
  await page.getByLabel('知识库名称', { exact: true }).fill('research');
  await expect(page.getByLabel('知识库标识')).toHaveCount(0);
  await page.getByLabel('简介（选填）', { exact: true }).fill('研发设计与记录');
  await page.getByRole('button', { name: '创建知识库', exact: true }).click();
  await expect(page).toHaveURL(/vault=research$/);
  const vaultId = new URL(page.url()).searchParams.get('vault')!;
  await page.getByRole('link', { name: '创建文档' }).click();
  await page.getByLabel('标题', { exact: true }).fill('第一篇文档');
  await replaceLiveMarkdown(liveEditor(page), '# 设计内容\n\n独立仓库的 Markdown。');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.locator('article')).toContainText('独立仓库的 Markdown');
  await openActions(page, '文档操作');
  await expect(page.getByRole('button', { name: '复制 Coral 链接', exact: true })).toHaveAttribute('data-copy', new RegExp(`^coral://vault/${vaultId}/`));
  await page.getByRole('navigation', { name: '当前位置' }).getByRole('link', { name: 'research', exact: true }).click();
  await openActions(page, '导入文档');
  await page.getByLabel('Markdown 文档').setInputFiles({ name: '上传.md', mimeType: 'text/markdown', buffer: Buffer.from('# 上传内容') });
  await page.getByRole('button', { name: '上传 Markdown' }).click();
  await expect(page.getByRole('heading', { name: /research.*2 个文档/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('created-vault.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.getByRole('link', { name: '全部知识库', exact: true }).click();
  await expect(page.getByRole('link', { name: 'research', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'default', exact: true }).click();
  await expect(page.getByRole('link', { name: '第一篇文档', exact: true })).toHaveCount(0);
});

test('create empty folders in the current directory and handle duplicate names', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '知识库工具');
  await page.getByRole('link', { name: '创建文件夹', exact: true }).click();
  await page.getByLabel('文件夹名称').fill('项目资料');
  await page.getByRole('button', { name: '创建文件夹', exact: true }).click();
  await page.getByRole('link', { name: '项目资料', exact: true }).click();
  await openActions(page, '知识库工具');
  await page.getByRole('link', { name: '创建文件夹', exact: true }).click();
  await page.getByLabel('文件夹名称').fill('设计文档');
  await page.getByRole('button', { name: '创建文件夹', exact: true }).click();
  await expect(page.getByRole('link', { name: '设计文档', exact: true })).toBeVisible();
  await openActions(page, '知识库工具');
  await page.getByRole('link', { name: '创建文件夹', exact: true }).click();
  await page.getByLabel('文件夹名称').fill('设计文档');
  await page.getByRole('button', { name: '创建文件夹', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('同名');
  await expect(page.getByLabel('文件夹名称')).toHaveValue('设计文档');
  await page.getByRole('link', { name: '返回', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('directory')).toBe('项目资料');
  await page.getByRole('link', { name: '设计文档', exact: true }).click();
  await expect(page.getByRole('link', { name: '创建文档', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('empty-folder.png'), fullPage: true });
});

test('browse Obsidian folders, create and upload in the selected directory', async ({ page, applicationUrl }, testInfo) => {
  await page.request.post(applicationUrl + '/directories/new', { form: { vault: 'default', name: '项目资料' } });
  await page.request.post(applicationUrl + '/directories/new', { form: { vault: 'default', directory: '项目资料', name: 'docs' } });
  await page.goto(applicationUrl + '/?vault=default');
  await page.getByRole('link', { name: '创建文档', exact: true }).click();
  await expect(page.locator('[name="type"]')).toHaveCount(0);
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('方案');
  await page.locator('details').filter({ has: page.getByText('更改位置', { exact: true }) }).locator('summary').click();
  await page.getByRole('combobox', { name: '保存目录', exact: true }).selectOption('项目资料/docs');
  await replaceLiveMarkdown(liveEditor(page), '# 方案\n\nObsidian 文件夹。');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await openActions(page, '文档操作');
  await expect(page.getByRole('button', { name: '复制 Coral 链接', exact: true })).toHaveAttribute('data-copy', /\/docs\//);
  await expect(page.getByRole('button', { name: '转换分类' })).toHaveCount(0);
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await expect(page.locator('.file-list').getByRole('link', { name: '方案', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '当前位置' }).getByRole('link', { name: 'default', exact: true }).click();
  await page.getByRole('link', { name: '项目资料', exact: true }).click();
  await page.getByRole('link', { name: 'docs', exact: true }).click();
  await expect(page.locator('.file-list').getByRole('link', { name: '方案', exact: true })).toBeVisible();
  await openActions(page, '导入文档');
  await page.getByLabel('Markdown 文档').setInputFiles({ name: '会议.md', mimeType: 'text/markdown', buffer: Buffer.from('---\ntype: meeting\ntags: [研发]\n---\n# 会议记录') });
  await page.getByRole('button', { name: '上传 Markdown' }).click();
  await expect(page).toHaveURL(/directory=/);
  await expect(page.getByRole('link', { name: '会议', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('folder-browser.png'), fullPage: true });
  await page.getByRole('link', { name: '创建文档', exact: true }).click();
  await expect(page.locator('select[name="directory"]')).toHaveValue('项目资料/docs');
  await page.getByRole('link', { name: '返回', exact: true }).click();
  await page.getByRole('link', { name: '上级目录', exact: true }).click();
  await expect(page.getByRole('link', { name: 'docs', exact: true })).toBeVisible();
});

test('delete documents and folders directly from the listing with confirmation', async ({ page, applicationUrl }, testInfo) => {
  await page.request.post(applicationUrl + '/new', { form: { vault: 'default', title: '目录文档', content: 'Nested document', directory: '待删除/nested' } });
  await page.goto(applicationUrl + '/?vault=default');
  await expect(page.getByLabel('文档操作：开发记录', { exact: true })).toBeVisible();
  await expect(page.getByLabel('文件夹操作：待删除', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('listing-delete.png'), fullPage: true });
  await openActions(page, '文档操作：开发记录');
  await page.getByRole('button', { name: '删除文档：开发记录', exact: true }).click();
  await answerConfirmation(page, { accept: false });
  await expect(page.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
  await openActions(page, '文档操作：开发记录');
  await page.getByRole('button', { name: '删除文档：开发记录', exact: true }).click();
  await answerConfirmation(page, { message: '回收站' });
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await expect(page.getByRole('link', { name: '开发记录', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '待删除', exact: true }).click();
  await page.getByRole('link', { name: 'nested', exact: true }).click();
  await openActions(page, '文档操作：目录文档');
  await page.getByRole('button', { name: '删除文档：目录文档', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  expect(new URL(page.url()).searchParams.get('directory')).toBe('待删除/nested');
  await page.getByRole('link', { name: '上级目录', exact: true }).click();
  await openActions(page, '文件夹操作：nested');
  await page.getByRole('button', { name: '删除文件夹：nested', exact: true }).click();
  await answerConfirmation(page, { accept: false });
  await expect(page.getByRole('link', { name: 'nested', exact: true })).toBeVisible();
  await openActions(page, '文件夹操作：nested');
  await page.getByRole('button', { name: '删除文件夹：nested', exact: true }).click();
  await answerConfirmation(page, { message: '全部 0 个文件' });
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await expect(page.getByRole('link', { name: 'nested', exact: true })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('directory')).toBe('待删除');
  await page.getByRole('navigation', { name: '当前位置', exact: true }).getByRole('link', { name: 'default', exact: true }).click();
  await openActions(page, '文件夹操作：assets');
  await page.getByRole('button', { name: '删除文件夹：assets', exact: true }).click();
  await answerConfirmation(page, { message: '附件' });
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await expect(page.getByRole('link', { name: 'assets', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '项目设计', exact: true })).toBeVisible();
});

test('restore documents and folders from trash and confirm permanent deletion and emptying', async ({ page, applicationUrl }, testInfo) => {
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文档操作：项目设计');
  await page.getByRole('button', { name: '删除文档：项目设计', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await page.getByRole('link', { name: '回收站', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('回收站');
  await expect(page.locator('.sidebar-trash')).toHaveAttribute('href', '/trash?vault=default');
  await page.getByRole('button', { name: '恢复：项目设计.md', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('已恢复。');
  await page.getByRole('link', { name: '返回知识库', exact: true }).click();
  await expect(page.getByRole('link', { name: '项目设计', exact: true })).toBeVisible();
  await openActions(page, '文件夹操作：assets');
  await page.getByRole('button', { name: '删除文件夹：assets', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await page.goto(applicationUrl + '/trash');
  await page.getByRole('button', { name: '恢复：assets', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('已恢复。');
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文件夹操作：assets');
  await page.getByRole('button', { name: '删除文件夹：assets', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await page.goto(applicationUrl + '/trash');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('trash-files.png'), fullPage: true });
  await openActions(page, '回收内容操作：assets');
  await page.getByRole('button', { name: '彻底删除：assets', exact: true }).click();
  await answerConfirmation(page, { accept: false, action: '彻底删除' });
  await expect(page.getByRole('button', { name: '恢复：assets', exact: true })).toBeVisible();
  await openActions(page, '回收内容操作：assets');
  await page.getByRole('button', { name: '彻底删除：assets', exact: true }).click();
  await answerConfirmation(page, { action: '彻底删除' });
  await expect(page.getByRole('status')).toHaveText('已彻底删除回收内容。');
  await expect(page.getByRole('button', { name: '恢复：assets', exact: true })).toHaveCount(0);
  await page.goto(applicationUrl + '/?vault=default');
  await openActions(page, '文档操作：开发记录');
  await page.getByRole('button', { name: '删除文档：开发记录', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站');
  await page.goto(applicationUrl + '/trash');
  await openActions(page, '回收站操作');
  await page.getByRole('button', { name: '清空回收站', exact: true }).click();
  await answerConfirmation(page, { action: '清空回收站' });
  await expect(page.getByRole('status')).toHaveText('回收站已清空。');
  await expect(page.getByText('回收站为空。', { exact: true })).toBeVisible();
});

test('recycle an entire knowledge base, restore it, and permanently delete it', async ({ page, applicationUrl }, testInfo) => {
  const created = await page.request.post(applicationUrl + '/vaults/new', { form: { name: 'recycle' }, maxRedirects: 0 });
  const vaultId = new URL(created.headers().location, applicationUrl).searchParams.get('vault')!;
  await page.request.post(applicationUrl + '/new', { form: { vault: vaultId, title: '保留文档', content: '可恢复的内容' } });
  await page.goto(applicationUrl);
  await openActions(page, '知识库操作：recycle');
  await page.getByRole('button', { name: '删除知识库：recycle', exact: true }).click();
  await answerConfirmation(page, { accept: false });
  await expect(page.getByRole('link', { name: 'recycle', exact: true })).toBeVisible();
  await openActions(page, '知识库操作：recycle');
  await page.getByRole('button', { name: '删除知识库：recycle', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站。');
  await expect(page.getByRole('link', { name: 'recycle', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '回收站', exact: true }).click();
  await expect(page.getByRole('button', { name: '恢复知识库：recycle', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('trash-vaults.png'), fullPage: true });
  await page.getByRole('button', { name: '恢复知识库：recycle', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('已恢复。');
  await page.getByRole('link', { name: '返回知识库', exact: true }).click();
  await page.getByRole('link', { name: 'recycle', exact: true }).click();
  await page.getByRole('link', { name: '保留文档', exact: true }).click();
  await expect(page.locator('article')).toHaveText('可恢复的内容');
  await page.goto(applicationUrl);
  await openActions(page, '知识库操作：recycle');
  await page.getByRole('button', { name: '删除知识库：recycle', exact: true }).click();
  await answerConfirmation(page);
  await expect(page.getByRole('status')).toContainText('已移入回收站。');
  await page.getByRole('link', { name: '回收站', exact: true }).click();
  await openActions(page, '回收知识库操作：recycle');
  await page.getByRole('button', { name: '彻底删除知识库：recycle', exact: true }).click();
  await answerConfirmation(page, { action: '彻底删除' });
  await expect(page.getByRole('status')).toHaveText('已彻底删除回收内容。');
  await expect(page.getByRole('button', { name: '恢复知识库：recycle', exact: true })).toHaveCount(0);
});


async function createLanguageFixture(page: Page, applicationUrl: string) {
  const directory = '双语课程';
  await page.request.post(applicationUrl + '/directories/new', { form: { vault: 'default', name: directory } });
  const response = await page.request.post(applicationUrl + '/new', { form: {
    vault: 'default', directory, title: 'KV 缓存', content: '# KV 缓存\n\n中文原文。\n\n## 容量与带宽\n\nKV 缓存的容量与带宽决定并发与解码速度。',
  }, headers: { Accept: 'application/json' } });
  expect(response.ok()).toBeTruthy();
  return { directory, ...await response.json() as { uri: string; version: string; url: string } };
}

test('bilingual notes add and edit a language while browsing and search show one note', async ({ page, applicationUrl }, testInfo) => {
  const source = await createLanguageFixture(page, applicationUrl);
  await page.goto(applicationUrl + source.url);
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '添加语言版本', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '原文语言', exact: true })).toHaveValue('zh');
  await expect(page.locator('input[name="language"]')).toHaveValue('en');
  await expect(page.locator('[data-target-language]')).toHaveText('新增英文版');
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('KV Cache');
  await replaceLiveMarkdown(liveEditor(page), '# KV Cache\n\nEnglish version.\n\n## Bandwidth\n\nKV Cache bandwidth limits decoding.');
  await expect(liveEditor(page).locator('h2')).toContainText('Bandwidth');
  await page.getByRole('button', { name: '保存版本', exact: true }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  const englishUri = new URL(page.url()).searchParams.get('uri')!;
  expect(englishUri).not.toBe(source.uri);
  await expect(page.locator('.page-head h1')).toHaveText('KV Cache');
  await expect(page.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('link', { name: 'Bandwidth', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '文末阅读导航', exact: true })).toContainText('第 1 / 1 篇');
  await page.screenshot({ path: testInfo.outputPath('bilingual-reading-english.png') });
  await page.getByRole('link', { name: '切换到中文', exact: true }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'zh');
  await expect(page.locator('article')).toContainText('中文原文。');
  await expect(page.locator('.page-head h1')).toHaveText('KV 缓存');
  await page.screenshot({ path: testInfo.outputPath('bilingual-reading-chinese.png') });
  await page.getByRole('link', { name: '切换到英文', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  await openInlineEditor(page);
  await expect(liveEditor(page)).toBeVisible();
  await replaceLiveMarkdown(liveEditor(page), '# KV Cache\n\n## Bandwidth\n\nKV Cache bandwidth was updated.');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await expect(page.locator('article')).toContainText('bandwidth was updated');
  const original = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: source.uri }))).json();
  expect(original.content).toContain('中文原文。');
  expect(original.content).not.toContain('bandwidth was updated');
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '所在目录', exact: true }).click();
  await expect(page.locator('.file-list [data-document-uri]')).toHaveCount(1);
  await expect(page.locator('.file-list li:target .page-link')).toHaveText('KV 缓存');
  await expect(page.locator('.file-list .is-last-read .page-link')).toHaveText('KV 缓存');
  await page.goto(applicationUrl + '/search?' + new URLSearchParams({ q: 'KV', vault: 'default' }));
  await expect(page.locator('.result-item')).toHaveCount(1);
  await expect(page.locator('.result-item > a').first()).toHaveText('KV 缓存');
  await expect(page.locator('.snippet')).toContainText('容量与带宽');
  await page.locator('.result-item > a').first().click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'zh');
  await page.getByRole('link', { name: '切换到英文', exact: true }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  await page.getByRole('link', { name: '切换到中文', exact: true }).click();
  await openInlineEditor(page);
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await page.getByRole('link', { name: '返回搜索', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('q')).toBe('KV');
  await expect(page.locator('.result-item:target')).toBeVisible();
  await page.goto(applicationUrl + '/search?' + new URLSearchParams({ q: 'bandwidth', vault: 'default' }));
  await expect(page.locator('.result-item')).toHaveCount(0);
  await expect(page.getByText('没有找到匹配的内容。', { exact: true })).toBeVisible();
  const nextResponse = await page.request.post(applicationUrl + '/new', { form: {
    vault: 'default', directory: source.directory, title: 'zz 下一篇', content: '# zz 下一篇\n\n下一篇的中文正文。',
  }, headers: { Accept: 'application/json' } });
  const next = await nextResponse.json();
  const nextEnglish = await page.request.post(applicationUrl + '/languages/new', { form: {
    uri: next.uri, version: next.version, source_language: 'zh', language: 'en', title: 'Next English', content: '# Next English\n\nNext English version.',
  }, headers: { Accept: 'application/json' } });
  expect(nextEnglish.ok()).toBeTruthy();
  await page.goto(applicationUrl + '/document?' + new URLSearchParams({ uri: englishUri }));
  await page.getByRole('navigation', { name: '文末阅读导航', exact: true }).getByRole('link', { name: /下一篇/ }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'zh');
  await expect(page.locator('.page-head h1')).toHaveText('zz 下一篇');
});

test('bilingual language creation and switching work with native forms without JavaScript', async ({ browser, page, applicationUrl }, testInfo) => {
  const source = await createLanguageFixture(page, applicationUrl);
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const native = await context.newPage();
    await native.goto(applicationUrl + source.url);
    await openActions(native, '文档操作');
    await native.getByRole('link', { name: '添加语言版本', exact: true }).click();
    await native.getByRole('textbox', { name: '标题', exact: true }).fill('Native English');
    await native.getByRole('textbox', { name: '新版本正文', exact: true }).fill('# Native English\n\n## A chapter\n\nCreated without browser scripts.');
    await native.getByRole('button', { name: '保存版本', exact: true }).click();
    await expect(native.locator('article')).toContainText('Created without browser scripts.');
    await native.getByRole('link', { name: '切换到中文', exact: true }).click();
    await expect(native.locator('article')).toContainText('中文原文。');
    await openActions(native, '文档操作');
    await native.getByRole('link', { name: '所在目录', exact: true }).click();
    await expect(native.locator('.file-list [data-document-uri]')).toHaveCount(1);
    await native.screenshot({ path: testInfo.outputPath('bilingual-native-directory.png') });
  } finally { await context.close(); }
});

test('bilingual creation rejects a stale source and retains its independent language draft', async ({ page, context, applicationUrl }, testInfo) => {
  const source = await createLanguageFixture(page, applicationUrl);
  await page.goto(applicationUrl + '/languages/new?' + new URLSearchParams({ uri: source.uri, language: 'en' }));
  const editor = liveEditor(page);
  await replaceLiveMarkdown(editor, '# Unmerged translation\n\nKeep my English draft.');
  const other = await context.newPage();
  try {
    await other.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri: source.uri }));
    await replaceLiveMarkdown(liveEditor(other), '原文的另一个独立草稿。');
    await expect(other.locator('#save-status')).toHaveText('草稿已存于本机');
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('coral:draft:')).length)).toBe(2);
    const updated = await page.request.post(applicationUrl + '/edit', { form: { uri: source.uri, version: source.version, content: '# KV 缓存\n\n外部更新的原文。' }, headers: { Accept: 'application/json' } });
    expect(updated.ok()).toBeTruthy();
    await page.getByRole('button', { name: '保存版本', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('保存失败');
    await expect.poll(() => editorContent(page)).toBe('# Unmerged translation\n\nKeep my English draft.');
    await expect(page.locator('[name="version"]')).toHaveValue(source.version);
    await expect(page.getByRole('link', { name: '查看最新版本', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '下载我的草稿', exact: true })).toBeVisible();
    const current = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: source.uri }))).json();
    expect(current.language_versions).toHaveLength(1);
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe('# Unmerged translation\n\nKeep my English draft.');
    await expect(page.locator('[name="version"]')).toHaveValue(source.version);
    await page.screenshot({ path: testInfo.outputPath('bilingual-source-conflict.png') });
  } finally { await other.close({ runBeforeUnload: false }); }
});

test('bilingual versions added through MCP appear when the reading window is reactivated', async ({ page, applicationUrl }, testInfo) => {
  const source = await createLanguageFixture(page, applicationUrl);
  await page.goto(applicationUrl + source.url);
  const client = new Client({ name: 'bilingual-reader-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
  try {
    const created = await reviewedWrite(client, 'create_language_version', {
      uri: source.uri, version: source.version, language: 'en', title: 'Agent English', content: '# Agent English\n\n## English chapter\n\nThe agent supplied this translation.',
    });
    expect(created.isError).toBeFalsy();
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-reading-update]')).toBeVisible();
    await expect(page.getByRole('link', { name: '切换到英文', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '加载更新', exact: true }).click();
    await expect(page.getByRole('link', { name: '切换到英文', exact: true })).toBeVisible();
    await page.getByRole('link', { name: '切换到英文', exact: true }).click();
    await expect(page.locator('article')).toContainText('The agent supplied this translation.');
    expect(await page.locator('article > p').first().evaluate(element => getComputedStyle(element).textIndent)).toBe('40px');
    await expect(page.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('link', { name: 'English chapter', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('bilingual-mcp-reading.png') });
  } finally { await client.close(); }
});

test('bilingual English originals can add Chinese and restore language choices with the draft', async ({ page, applicationUrl }) => {
  const response = await page.request.post(applicationUrl + '/new', { form: {
    vault: 'default', title: 'An English original', content: '# An English original\n\nThe original is written in English.',
  }, headers: { Accept: 'application/json' } });
  const source = await response.json();
  await page.goto(applicationUrl + source.url);
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '添加语言版本', exact: true }).click();
  await page.getByRole('combobox', { name: '原文语言', exact: true }).selectOption('en');
  await expect(page.locator('input[name="language"]')).toHaveValue('zh');
  await expect(page.locator('[data-target-language]')).toHaveText('新增中文版');
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('中文版本');
  await expect(liveEditor(page)).toBeVisible();
  await replaceLiveMarkdown(liveEditor(page), '# 中文版本\n\n这篇笔记对应同一份英文原文。');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.getByRole('combobox', { name: '原文语言', exact: true })).toHaveValue('en');
  await expect(page.locator('input[name="language"]')).toHaveValue('zh');
  await page.getByRole('button', { name: '保存版本', exact: true }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'zh');
  await expect(page.locator('article')).toContainText('这篇笔记对应同一份英文原文。');
  await page.getByRole('link', { name: '切换到英文', exact: true }).click();
  await expect(page.locator('article')).toContainText('The original is written in English.');
});

test('bilingual backlinks show each referring note once in Chinese and omit the note itself', async ({ page, applicationUrl }) => {
  const source = await createLanguageFixture(page, applicationUrl);
  const englishResponse = await page.request.post(applicationUrl + '/languages/new', { form: {
    uri: source.uri, version: source.version, source_language: 'zh', language: 'en', title: 'English version', content: '# English version\n\n[[双语课程/KV 缓存|Chinese original]]',
  }, headers: { Accept: 'application/json' } });
  expect(englishResponse.ok()).toBeTruthy();
  const english = await englishResponse.json();
  const englishDocument = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: english.uri }))).json();
  const referringResponse = await page.request.post(applicationUrl + '/new', { form: {
    vault: 'default', title: '引用笔记', content: '[[双语课程/KV 缓存]]',
  }, headers: { Accept: 'application/json' } });
  const referring = await referringResponse.json();
  const translatedReferring = await page.request.post(applicationUrl + '/languages/new', { form: {
    uri: referring.uri, version: referring.version, source_language: 'zh', language: 'en', title: 'Referring note', content: '[[' + englishDocument.path.replace(/\.md$/, '') + ']]',
  }, headers: { Accept: 'application/json' } });
  expect(translatedReferring.ok()).toBeTruthy();
  await page.goto(applicationUrl + english.url);
  await expect(page.locator('.backlinks li')).toHaveCount(1);
  await expect(page.locator('.backlinks li > a')).toHaveText('引用笔记');
  await page.locator('.backlinks li > a').click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'zh');
  await expect(page.locator('.page-head h1')).toHaveText('引用笔记');
});

test('bilingual new-version preview keeps its own metadata and resolves relative images from the source', async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
  await page.request.post(applicationUrl + '/directories/new', { form: { vault: 'default', name: '排版预览' } });
  const response = await page.request.post(applicationUrl + '/new', { form: {
    vault: 'default', directory: '排版预览', title: '中文缩进原文', content: '---\nparagraph_indent: 2em\n---\n# 中文缩进原文\n\n原文正文有缩进。\n\n![像素](../assets/pixel.png)',
  }, headers: { Accept: 'application/json' } });
  expect(response.ok()).toBeTruthy();
  const source = await response.json();
  await page.goto(applicationUrl + source.url);
  const sourceParagraph = page.locator('article > p').filter({ hasText: '原文正文有缩进。' });
  expect(await sourceParagraph.evaluate(element => getComputedStyle(element).textIndent)).toBe('40px');
  await openActions(page, '文档操作');
  await page.getByRole('link', { name: '添加语言版本', exact: true }).click();
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('English default indentation');
  const editor = liveEditor(page);
  const content = '# English default indentation\n\nAn English paragraph with default indentation.\n\n![Pixel](../assets/pixel.png)';
  await replaceLiveMarkdown(editor, content);
  const previewParagraph = liveEditor(page).locator(':scope > p').filter({ hasText: 'An English paragraph with default indentation.' });
  await expect.poll(() => previewParagraph.evaluate(element => parseFloat(getComputedStyle(element).textIndent) / parseFloat(getComputedStyle(element).fontSize))).toBe(2);
  await expect.poll(() => liveEditor(page).locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await setDocumentProperties(page, 'paragraph_indent: none\n');
  await expect.poll(() => previewParagraph.evaluate(element => getComputedStyle(element).textIndent)).toBe('0px');
  await setDocumentProperties(page, 'paragraph_indent: 2em\n');
  await expect.poll(() => previewParagraph.evaluate(element => parseFloat(getComputedStyle(element).textIndent) / parseFloat(getComputedStyle(element).fontSize))).toBe(2);
  await page.getByRole('button', { name: '保存版本', exact: true }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  expect(await page.locator('article > p').filter({ hasText: 'An English paragraph with default indentation.' }).evaluate(element => getComputedStyle(element).textIndent)).toBe('40px');
  await expect.poll(() => page.locator('article img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  const englishUri = new URL(page.url()).searchParams.get('uri')!;
  const english = await (await page.request.get(applicationUrl + '/api/document?' + new URLSearchParams({ uri: englishUri }))).json();
  const filename = join(applicationDirectory, 'obsdian/default', english.path);
  const legacy = readFileSync(filename, 'utf8').replace(/^paragraph_indent:.*\r?\n/m, '');
  writeFileSync(filename, legacy);
  await page.reload();
  expect(await page.locator('article > p').first().evaluate(element => getComputedStyle(element).textIndent)).toBe('40px');
  expect(readFileSync(filename, 'utf8')).toBe(legacy);
  await page.screenshot({ path: testInfo.outputPath('english-paragraph-default.png') });
  await openInlineEditor(page);
  const existingEditor = liveEditor(page);
  await replaceLiveMarkdown(existingEditor, '# Updated English\n\nAn updated English paragraph.');
  await expect.poll(() => liveEditor(page).locator(':scope > p').first().evaluate(element => parseFloat(getComputedStyle(element).textIndent) / parseFloat(getComputedStyle(element).fontSize))).toBe(2);
  await setDocumentProperties(page, 'paragraph_indent: none\n');
  await expect.poll(() => liveEditor(page).locator(':scope > p').first().evaluate(element => getComputedStyle(element).textIndent)).toBe('0px');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  await page.getByRole('link', { name: '返回阅读', exact: true }).click();
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  expect(await page.locator('article > p').first().evaluate(element => getComputedStyle(element).textIndent)).toBe('0px');
  await page.getByRole('link', { name: '切换到中文', exact: true }).click();
  expect(await sourceParagraph.evaluate(element => getComputedStyle(element).textIndent)).toBe('40px');
  await page.screenshot({ path: testInfo.outputPath('bilingual-paragraph-parity.png') });
});

for (const width of [1280, 390]) {
  test(`code copy keeps exact source after live edits at ${width}px`, async ({ page, applicationUrl }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: applicationUrl });
    const code = 'const message = "<>&中文";\n\tconsole.log(message);\n';
    const response = await page.request.post(applicationUrl + '/new', {
      headers: { Accept: 'application/json' }, form: { vault: 'default', title: '复制测试', content: '```typescript\n' + code + '```' },
    });
    const saved = await response.json();
    await page.goto(applicationUrl + saved.url);
    const copy = page.getByRole('button', { name: '复制代码', exact: true });
    await copy.focus();
    await page.keyboard.press('Enter');
    await expect(copy).toContainText('已复制');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath(`code-copy-${width}.png`) });
    await openInlineEditor(page);
    await replaceLiveMarkdown(liveEditor(page), '```text\npreview <& 中文\n```');
    await expect(liveEditor(page).locator('[data-type="code-block"] > pre > code:not(.vditor-code-rendered)')).toHaveText('preview <& 中文\n');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    await page.getByRole('link', { name: '返回阅读', exact: true }).click();
    await expect(copy).toHaveAttribute('data-copy', 'preview <& 中文\n');
    await copy.click();
    await expect(copy).toContainText('已复制');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('preview <& 中文\n');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async () => { throw new Error('Clipboard blocked'); } },
    }));
    await copy.click();
    const dialog = page.getByRole('dialog', { name: '手动复制', exact: true });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('textbox', { name: '待复制内容' })).toHaveValue('preview <& 中文\n');
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(copy).toBeFocused();
  });

  test(`todo files share dates and priorities with MCP at ${width}px`, async ({ page, applicationUrl, applicationDirectory }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(applicationUrl);
    await page.getByRole('link', { name: '待办', exact: true }).click();
    await page.getByRole('textbox', { name: '待办文件名称' }).fill('近期安排');
    await page.getByRole('button', { name: '新建待办文件' }).click();
    const uri = new URL(page.url()).searchParams.get('uri')!;
    await page.getByRole('textbox', { name: '新增待办' }).fill('提交项目材料 <&>');
    await page.locator('.todo-create').getByLabel('截止日期').fill('2026-12-20');
    await page.locator('.todo-create').getByLabel('优先级').selectOption('high');
    await page.getByRole('button', { name: '添加待办', exact: true }).click();
    await expect(page.locator('.todo-item')).toContainText('提交项目材料 <&>');
    await expect(page.locator('.todo-item')).toContainText('高优先级');
    await expect(page.locator('.todo-item time')).toHaveAttribute('datetime', '2026-12-20');
    await page.getByRole('checkbox', { name: '标记完成：提交项目材料 <&>' }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('checkbox', { name: '标记未完成：提交项目材料 <&>' })).toHaveAttribute('aria-checked', 'true');
    await openActions(page, '待办操作：提交项目材料 <&>');
    await page.getByRole('textbox', { name: '待办内容' }).fill('提交最终材料');
    await page.locator('.todo-item').getByLabel('截止日期').fill('2026-12-22');
    await page.locator('.todo-item').getByLabel('优先级').selectOption('low');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    const client = new Client({ name: 'todo-browser-agent', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
    try {
      const read = await client.callTool({ name: 'read_todolist', arguments: { uri } });
      expect(read.isError).not.toBe(true);
      const before = read.structuredContent as { uri: string; version: string; title: string; items: { text: string; completed: boolean; due_date: string | null; priority: string }[] };
      expect(before.items).toEqual([{ text: '提交最终材料', completed: true, due_date: '2026-12-22', priority: 'low' }]);
      const updated = await client.callTool({ name: 'update_todolist', arguments: {
        ...before, items: [...before.items, { text: '安排下周计划', completed: false, due_date: null, priority: 'medium' }],
      } });
      expect(updated.isError).not.toBe(true);
      const conflict = await page.request.post(applicationUrl + '/todolists/item', {
        headers: { Accept: 'application/json' }, form: { uri, version: before.version, operation: 'delete', index: '0' },
      });
      expect(conflict.status()).toBe(409);
      await page.reload();
      await expect(page.locator('.todo-item')).toHaveCount(2);
      await expect(page.locator('.todo-item').first()).toContainText('低优先级');
      expect(readFileSync(join(applicationDirectory, 'todolists', uri.split('/').pop()!), 'utf8')).toContain('2026-12-22');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      await page.screenshot({ path: testInfo.outputPath(`todos-${width}.png`) });
      await openActions(page, '待办操作：提交最终材料');
      await page.locator('.todo-item').first().getByRole('button', { name: '删除待办', exact: true }).click();
      await answerConfirmation(page, { accept: false });
      await expect(page.locator('.todo-item')).toHaveCount(2);
      await openActions(page, '待办操作：提交最终材料');
      await page.locator('.todo-item').first().getByRole('button', { name: '删除待办', exact: true }).click();
      await answerConfirmation(page, { action: '删除待办' });
      await expect(page.locator('.todo-item')).toHaveCount(1);
      await page.getByRole('link', { name: '全部待办', exact: true }).click();
      await expect(page.getByRole('link', { name: '近期安排', exact: true })).toBeVisible();
      await page.getByRole('link', { name: '近期安排', exact: true }).click();
      await expect(page.locator('.todo-item')).toContainText('安排下周计划');
    } finally { await client.close(); }
  });
}

test('todo native forms keep deletion confirmation without JavaScript', async ({ browser, applicationUrl }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    await page.goto(applicationUrl + '/todolists');
    await page.getByRole('textbox', { name: '待办文件名称' }).fill('无需脚本');
    await page.getByRole('button', { name: '新建待办文件' }).click();
    await page.getByRole('textbox', { name: '新增待办' }).fill('确认安排');
    await page.getByRole('button', { name: '添加待办', exact: true }).click();
    await page.getByRole('checkbox', { name: '标记完成：确认安排' }).click();
    await expect(page.getByRole('checkbox', { name: '标记未完成：确认安排' })).toHaveAttribute('aria-checked', 'true');
    await openActions(page, '待办操作：确认安排');
    await page.getByRole('button', { name: '删除待办', exact: true }).click();
    await expect(page.getByRole('heading', { name: '删除待办' })).toBeVisible();
    await page.getByRole('link', { name: '取消', exact: true }).click();
    await expect(page.locator('.todo-item')).toHaveCount(1);
    await openActions(page, '待办操作：确认安排');
    await page.getByRole('button', { name: '删除待办', exact: true }).click();
    await page.getByRole('button', { name: '删除待办', exact: true }).click();
    await expect(page.locator('.todo-item')).toHaveCount(0);
  } finally { await context.close(); }
});

test('editing todo dates preserves multiline task text from MCP', async ({ page, applicationUrl }, testInfo) => {
  const client = new Client({ name: 'todo-multiline-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
  try {
    const items = [
      { text: '安排下周计划\n确认项目进度', completed: false, priority: 'medium' },
      { text: '  安排材料\n  保留缩进和空格  \n', completed: true, priority: 'high' },
      { text: '\n确认 <&> 和 </textarea>\n保留首尾空行\n', completed: false, priority: 'low' },
    ];
    const created = await client.callTool({ name: 'create_todolist', arguments: {
      title: '项目安排', items,
    } });
    expect(created.isError).not.toBe(true);
    const uri = (created.structuredContent as { uri: string }).uri;
    await page.goto(applicationUrl + '/todolists?' + new URLSearchParams({ uri }));
    for (const [index, item] of items.entries()) {
      const row = page.locator('.todo-item').nth(index);
      await row.locator('summary').click();
      await expect(row.getByRole('textbox', { name: '待办内容' })).toHaveValue(item.text);
      await row.getByLabel('截止日期').fill('2026-12-22');
      if (index === items.length - 1) await page.screenshot({ path: testInfo.outputPath('todo-multiline-edit.png') });
      await row.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(row.locator('time')).toHaveAttribute('datetime', '2026-12-22');
    }
    const read = await client.callTool({ name: 'read_todolist', arguments: { uri } });
    expect(read.isError).not.toBe(true);
    expect(read.structuredContent?.items).toEqual(items.map(item => ({ ...item, due_date: '2026-12-22' })));
  } finally { await client.close(); }
});

test('live edits separated by selection changes keep undo, redo and a new history branch', async ({ page, applicationUrl }) => {
  const response = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title: 'Shared editor history', content: 'Before 中文😀\n\nTail' }, headers: { Accept: 'application/json' },
  });
  expect(response.ok()).toBeTruthy();
  const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
  const original = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  await expect(liveEditor(page)).toBeVisible();
  const editor = liveEditor(page);
  const content = () => editorContent(page);
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('A');
  await expect.poll(content).toBe(original + 'A');
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('B');
  await expect.poll(content).toBe(original + 'AB');
  await editor.press('ArrowLeft');
  await editor.press('ArrowRight');
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('C');
  await expect.poll(content).toBe(original + 'ABC');
  for (const ending of ['AB', 'A', '']) {
    await editor.press('ControlOrMeta+z');
    await expect.poll(content).toBe(original + ending);
    await expect(editor.locator('p').last()).toHaveText('Tail' + ending);
  }
  for (const ending of ['A', 'AB', 'ABC']) {
    await editor.press('ControlOrMeta+Shift+z');
    await expect.poll(content).toBe(original + ending);
  }
  await editor.press('ControlOrMeta+z');
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('D');
  await editor.press('ControlOrMeta+Shift+z');
  await expect.poll(content).toBe(original + 'ABD');
  await editor.press('ControlOrMeta+s');
  await expect(page.locator('#save-status')).toHaveText('已保存');
  expect(await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text()).toBe(original + 'ABD');
});

for (const sample of [
  { name: 'ASCII', characters: ['A', 'B'] },
  { name: 'CJK', characters: ['中', '文'] },
  { name: 'emoji', characters: ['😀', '🙂'] },
]) for (const reverse of [false, true]) {
  test(`live typing groups ${sample.name} characters and a quick native selection starts independent history ${reverse ? 'backward' : 'forward'}`, async ({ page, applicationUrl }, testInfo) => {
    const response = await page.request.post(applicationUrl + '/new', {
      form: { vault: 'default', title: 'Live selection history', content: 'left Select me right' }, headers: { Accept: 'application/json' },
    });
    expect(response.ok()).toBeTruthy();
    const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
    const original = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
    await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
    await expect(liveEditor(page)).toBeVisible();
    const editor = liveEditor(page);
    const content = () => editorContent(page);
    await editor.press('ControlOrMeta+End');
    await editor.evaluate(element => {
      const inputTimes: number[] = [];
      (element as HTMLElement & { inputTimes: number[] }).inputTimes = inputTimes;
      element.addEventListener('beforeinput', event => {
        if ((event as InputEvent).inputType === 'insertText') inputTimes.push(event.timeStamp);
      }, true);
    });
    await page.keyboard.insertText(sample.characters[0]);
    await page.keyboard.insertText(sample.characters[1]);
    const typed = sample.characters.join('');
    expect(await editor.locator('p').last().evaluate((paragraph, { typed, reverse }) => {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const offset = node.textContent!.lastIndexOf(typed);
        if (offset === -1) continue;
        const selection = getSelection()!;
        selection.setBaseAndExtent(node, offset + (reverse ? typed.length : 0), node, offset + (reverse ? 0 : typed.length));
        return selection.toString();
      }
      throw new Error('Typed characters are not in the live editor');
    }, { typed, reverse })).toBe(typed);
    await page.keyboard.insertText('替换');
    const inputTimes = await editor.evaluate(element => (element as HTMLElement & { inputTimes: number[] }).inputTimes);
    const timingPath = testInfo.outputPath('history-input-times.json');
    writeFileSync(timingPath, JSON.stringify({ sample: sample.name, reverse, inputTimes }, null, 2));
    await testInfo.attach('history-input-times', { path: timingPath, contentType: 'application/json' });
    expect(inputTimes).toHaveLength(3);
    expect(inputTimes[1] - inputTimes[0]).toBeLessThan(500);
    expect(inputTimes[2] - inputTimes[1]).toBeLessThan(500);
    await expect.poll(content).toBe(original + '替换');
    await editor.press('ControlOrMeta+z');
    await expect.poll(content).toBe(original + typed);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(typed);
    await editor.press('ControlOrMeta+z');
    await expect.poll(content).toBe(original);
    await editor.press('ControlOrMeta+Shift+z');
    await expect.poll(content).toBe(original + typed);
    await editor.press('ControlOrMeta+Shift+z');
    await expect.poll(content).toBe(original + '替换');
    await editor.press('ControlOrMeta+z');
    await expect.poll(content).toBe(original + typed);
    await page.keyboard.insertText('分支');
    await editor.press('ControlOrMeta+Shift+z');
    await expect.poll(content).toBe(original + '分支');
    await editor.press('ControlOrMeta+s');
    await expect(page.locator('#save-status')).toHaveText('已保存');
    expect(await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).body()).toEqual(Buffer.from(original + '分支', 'utf8'));
  });
}

test('live composition commits once and undo never restores a partial composition', async ({ page, context, applicationUrl }) => {
  const response = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title: 'Live composition history', content: 'Before\n\nTail' }, headers: { Accept: 'application/json' },
  });
  expect(response.ok()).toBeTruthy();
  const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
  const original = await (await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }))).text();
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  await expect(liveEditor(page)).toBeVisible();
  const editor = liveEditor(page);
  await editor.press('ControlOrMeta+End');
  const session = await context.newCDPSession(page);
  try {
    await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    await session.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
    await expect.poll(() => editorContent(page)).toBe(original);
    await session.send('Input.insertText', { text: '中文' });
    await expect.poll(() => editorContent(page)).toBe(original + '中文');
    await editor.press('ControlOrMeta+z');
    await expect.poll(() => editorContent(page)).toBe(original);
    await expect(editor.locator('p').last()).toHaveText('Tail');
    await editor.press('ControlOrMeta+Shift+z');
    await expect.poll(() => editorContent(page)).toBe(original + '中文');
    await expect(editor.locator('p').last()).toHaveText('Tail中文');
    await editor.press('ControlOrMeta+s');
    await expect(page.locator('#save-status')).toHaveText('已保存');
    const downloaded = await page.request.get(applicationUrl + '/download?' + new URLSearchParams({ uri }));
    expect(await downloaded.body()).toEqual(Buffer.from(original + '中文', 'utf8'));
  } finally { await session.detach(); }
});

test('todo conflicts retain the latest tasks and exact unsaved text without JavaScript', async ({ browser, applicationUrl }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const client = new Client({ name: 'todo-conflict-agent', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(applicationUrl + '/mcp')));
    const created = await client.callTool({ name: 'create_todolist', arguments: {
      title: '项目安排', items: [{ text: '原始安排', completed: false }],
    } });
    expect(created.isError).not.toBe(true);
    const before = created.structuredContent as { uri: string; version: string; title: string };
    await page.goto(applicationUrl + '/todolists?' + new URLSearchParams({ uri: before.uri }));
    await openActions(page, '待办操作：原始安排');
    const draft = '\n  我的安排 <&> </textarea>\n  保留所有空白  \n';
    await page.getByRole('textbox', { name: '待办内容' }).fill(draft);
    await page.locator('.todo-item').getByLabel('截止日期').fill('2026-12-23');
    await page.locator('.todo-item').getByLabel('优先级').selectOption('low');
    const updated = await client.callTool({ name: 'update_todolist', arguments: {
      ...before, items: [{ text: '已确认的最新安排', completed: true, due_date: '2026-12-24', priority: 'high' }],
    } });
    expect(updated.isError).not.toBe(true);
    const response = page.waitForResponse(response => response.url().endsWith('/todolists/item') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    expect((await response).status()).toBe(409);
    await expect(page.getByRole('alert')).toContainText('待办已被修改');
    await expect(page.getByRole('textbox', { name: '未保存的待办' })).toHaveValue(draft);
    await expect(page.locator('.todo-item')).toContainText('已确认的最新安排');
    const read = await client.callTool({ name: 'read_todolist', arguments: { uri: before.uri } });
    expect(read.isError).not.toBe(true);
    expect(read.structuredContent).toEqual(updated.structuredContent);
  } finally { await client.close(); await context.close(); }
});

test('live links follow language changes without full document preview requests', async ({ page, applicationUrl }) => {
  const source = 'Preview scheduling sentinel\n\n[[开发记录]]\n\nTail';
  const fullRequests: string[] = [];
  const linkLanguages: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/preview') return;
    const body = request.postDataJSON() as { markdown: string; language?: string };
    if (body.markdown === '[[开发记录]]') linkLanguages.push(body.language ?? '');
    else fullRequests.push(body.markdown);
  });
  const created = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title: 'Preview scheduling source', content: '原文正文' }, headers: { Accept: 'application/json' },
  });
  expect(created.ok()).toBeTruthy();
  const uri = new URL((await created.json()).url, applicationUrl).searchParams.get('uri')!;
  await page.goto(applicationUrl + '/languages/new?' + new URLSearchParams({ uri, source_language: 'zh', language: 'en' }));
  const editor = liveEditor(page);
  await replaceLiveMarkdown(editor, source);
  await expect(editor.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
  await expect.poll(() => linkLanguages).toContain('en');
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('L');
  await expect(editor.locator('p').last()).toHaveText('TailL');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  await page.getByRole('combobox', { name: '原文语言', exact: true }).selectOption('en');
  await expect(page.locator('input[name="language"]')).toHaveValue('zh');
  await expect.poll(() => linkLanguages).toContain('zh');
  await expect(editor.getByRole('link', { name: '开发记录', exact: true })).toBeVisible();
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('W');
  await expect(editor.locator('p').last()).toHaveText('TailLW');
  await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
  expect(fullRequests).toEqual([]);
  await expect(page.locator('button[data-mode]')).toHaveCount(0);
  await expect(page.locator('#preview')).toHaveCount(0);
});
