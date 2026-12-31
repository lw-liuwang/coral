import { test as base, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

interface Server { url: string; directory: string }
const test = base.extend<{ intranetServer: Server }>({
  intranetServer: async ({}, use) => {
    const address = Object.values(networkInterfaces()).flat().find(item => item?.family === 'IPv4' && !item.internal)?.address;
    if (!address) throw new Error('Intranet HTTP verification requires a non-loopback IPv4 interface');
    const directory = mkdtempSync(join(tmpdir(), 'coral-install-browser-'));
    const config = join(directory, 'config.yaml');
    writeFileSync(config, JSON.stringify({ data_dir: directory, vaults: {} }));
    const vault = join(directory, 'obsdian/default'); mkdirSync(join(vault, 'assets'), { recursive: true });
    writeFileSync(join(vault, 'assets/pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S8AAAAASUVORK5CYII=', 'base64'));
    const source = '# 离线安装检查\n\n保存并选择这段文字。\n\n行内公式 $x_i^2$。\n\n$$\n\\frac{1}{2}\n$$\n\n![本地附件](assets/pixel.png)\n\n```mermaid\nflowchart LR\nA[离线安装] --> B[开始使用]\n```\n\n```html\n<label>示例数值 <input type="range" min="0" max="10" value="3" oninput="document.querySelector(\'output\').textContent=this.value"></label><output>3</output>\n```';
    writeFileSync(join(vault, 'offline.md'), source);
    const child = spawn(resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral'), ['--config', config, '--listen', `${address}:0`], {
      env: { ...process.env, CORAL_DATA_DIR: directory, CORAL_CONFIG: config }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>(done => child.once('exit', () => done()));
    let output = '';
    try {
      const url = await new Promise<string>((done, fail) => {
        const timeout = setTimeout(() => fail(new Error('Intranet server startup timeout: ' + output)), 15000);
        child.once('error', error => { clearTimeout(timeout); fail(error); });
        child.once('exit', code => { clearTimeout(timeout); fail(new Error(`Intranet server exited ${code}: ${output}`)); });
        child.stderr.on('data', bytes => { output += bytes.toString(); });
        child.stdout.on('data', bytes => {
          output += bytes.toString(); const match = /coral: (http:\/\/[^\s]+)/.exec(output);
          if (match) { clearTimeout(timeout); done(match[1]); }
        });
      });
      await use({ url, directory });
    } finally { child.kill(); await exited; rmSync(directory, { recursive: true, force: true }); }
  },
});

const documentPath = '/document?' + new URLSearchParams({ uri: 'coral://vault/default/offline.md' });

async function openInlineEditor(page: import('@playwright/test').Page) {
  const editor = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
  if (!(await editor.isVisible().catch(() => false))) await page.locator('[data-inline-edit-toggle]').click();
  await expect(editor).toBeVisible({ timeout: 15000 });
}

test('plain intranet HTTP copies synchronously and preserves selection and focus', async ({ page, intranetServer }) => {
  await page.goto(intranetServer.url + documentPath);
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  expect(await page.evaluate(() => typeof navigator.clipboard)).toBe('undefined');
  await page.getByLabel('文档操作', { exact: true }).click();
  const copy = page.getByRole('button', { name: '复制 Coral 链接', exact: true });
  await copy.focus();
  const original = await page.evaluate(() => {
    const text = document.querySelector('article > p')!.firstChild!;
    const range = document.createRange(); range.selectNodeContents(text);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    const execute = document.execCommand.bind(document);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: (command: string) => {
      document.documentElement.dataset.copySelected = (document.activeElement as HTMLTextAreaElement).value;
      return execute(command);
    } });
    return selection.toString();
  });
  await page.keyboard.press('Space');
  await expect(copy).toContainText('已复制');
  await expect(copy).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(original);
  await expect(page.locator('html')).toHaveAttribute('data-copy-selected', 'coral://vault/default/offline.md');
  await page.keyboard.press('Space');
  await expect(copy).toContainText('已复制');
  await expect(copy).toHaveText('复制链接');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const failure of ['missing', 'denied'] as const) {
  test(`copy offers selected manual text when clipboard is ${failure}`, async ({ page, intranetServer }, testInfo) => {
    if (failure === 'missing') {
      await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: 'dark' });
    }
    await page.goto(intranetServer.url + documentPath);
    await page.evaluate(mode => {
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: mode === 'missing' ? undefined
        : { writeText: async () => { throw new Error('Clipboard denied'); } } });
    }, failure);
    const summary = page.getByLabel('文档操作', { exact: true }); await summary.click();
    const copy = page.getByRole('button', { name: '复制 Coral 链接', exact: true }); await copy.click();
    const dialog = page.getByRole('dialog', { name: '手动复制', exact: true });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole('textbox', { name: '待复制内容', exact: true });
    await expect(input).toHaveValue('coral://vault/default/offline.md'); await expect(input).toBeFocused();
    expect(await input.evaluate(element => {
      const text = element as HTMLTextAreaElement; return text.selectionStart === 0 && text.selectionEnd === text.value.length;
    })).toBe(true);
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('manual-copy.png') });
    await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(copy).toBeFocused();
    await copy.click(); await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '完成', exact: true }).click(); await expect(copy).toBeFocused();
  });
}

function copyFailureOrders(values: number[]): number[][] {
  if (!values.length) return [[]];
  return values.flatMap((value, index) => copyFailureOrders(values.filter((_, position) => position !== index)).map(rest => [value, ...rest]));
}

interface CopyScheduleWindow extends Window {
  copyWrites: { text: string; resolve: () => void; reject: (reason: Error) => void }[];
  copyOrigin: { focus: HTMLElement; element?: HTMLInputElement | HTMLTextAreaElement; snippet?: Element };
}

function selectCopyOrigin(mode: 'dom' | 'input' | 'textarea') {
  const state = window as unknown as CopyScheduleWindow;
  getSelection()?.removeAllRanges();
  if (mode === 'dom') {
    const snippet = document.querySelector('.result-item .snippet')!;
    const range = document.createRange(); range.selectNodeContents(snippet);
    getSelection()!.addRange(range);
    state.copyOrigin = { focus: document.activeElement as HTMLElement, snippet };
    return { focused: true, text: getSelection()!.toString(), ranges: 1, startInSnippet: true, endInSnippet: true, start: 0, end: snippet.childNodes.length };
  }
  const element = document.createElement(mode);
  element.id = 'copy-selection-origin';
  element.value = mode === 'input' ? 'A😀B中文Z' : 'A😀\nB中文Z';
  document.body.append(element); element.focus();
  const end = mode === 'input' ? 6 : 7;
  const direction = mode === 'input' ? 'backward' : 'forward';
  element.setSelectionRange(1, end, direction);
  state.copyOrigin = { focus: element, element };
  return { focused: true, start: 1, end, direction };
}

function readCopyOrigin() {
  const { focus, element, snippet } = (window as unknown as CopyScheduleWindow).copyOrigin;
  if (element) return { focused: document.activeElement === focus, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection };
  const selection = getSelection()!;
  const range = selection.rangeCount ? selection.getRangeAt(0) : undefined;
  return { focused: document.activeElement === focus, text: selection.toString(), ranges: selection.rangeCount,
    startInSnippet: range?.startContainer === snippet, endInSnippet: range?.endContainer === snippet,
    start: range?.startOffset, end: range?.endOffset };
}

for (const pending of [2, 3]) {
  for (const order of copyFailureOrders(Array.from({ length: pending }, (_, index) => index))) {
    for (const close of ['Escape', 'Done'] as const) {
      const form = (order[0] + pending) % 2 ? 'input' : 'textarea';
      test(`manual copy keeps selection across ${pending} failures in order ${order.join('-')}, closed with ${close}, then ${form}`, async ({ page, intranetServer }) => {
        for (let index = 1; index < pending; index++) {
          writeFileSync(join(intranetServer.directory, `obsdian/default/extra-${index}.md`), `# 离线笔记 ${index}\n\n离线资料 ${index}，保留阅读选择。`);
        }
        await page.goto(intranetServer.url + '/search?' + new URLSearchParams({ q: '离线', vault: 'default' }));
        const copies = page.locator('.result-item button[data-copy]');
        await expect(copies).toHaveCount(pending);
        const values = await copies.evaluateAll(buttons => buttons.map(button => (button as HTMLButtonElement).dataset.copy!));
        await page.evaluate(() => {
          const state = window as unknown as CopyScheduleWindow;
          state.copyWrites = [];
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            writeText: (text: string) => new Promise<void>((resolve, reject) => state.copyWrites.push({ text, resolve, reject })),
          } });
        });
        for (const mode of ['dom', form] as const) {
          await test.step(`${mode} selection survives ${pending} pending failures`, async () => {
            await page.evaluate(() => { (window as unknown as CopyScheduleWindow).copyWrites = []; });
            for (let index = 0; index < pending; index++) await copies.nth(index).click();
            await expect.poll(() => page.evaluate(() => (window as unknown as CopyScheduleWindow).copyWrites.map(write => write.text))).toEqual(values);
            const original = await page.evaluate(selectCopyOrigin, mode);
            if (mode === 'dom') expect(original.text!.length).toBeGreaterThan(0);
            const dialog = page.getByRole('dialog', { name: '手动复制', exact: true });
            const input = dialog.getByRole('textbox', { name: '待复制内容', exact: true });
            for (const index of order) {
              await page.evaluate(index => { (window as unknown as CopyScheduleWindow).copyWrites[index].reject(new Error(`Clipboard denied ${index}`)); }, index);
              await expect(dialog).toHaveCount(1); await expect(dialog).toBeVisible();
              await expect(input).toHaveValue(values[index]); await expect(input).toBeFocused();
              expect(await input.evaluate(element => {
                const text = element as HTMLTextAreaElement;
                return text.selectionStart === 0 && text.selectionEnd === text.value.length;
              })).toBe(true);
            }
            if (close === 'Escape') await page.keyboard.press('Escape');
            else await dialog.getByRole('button', { name: '完成', exact: true }).click();
            await expect(dialog).not.toBeVisible();
            await expect.poll(() => page.evaluate(readCopyOrigin)).toEqual(original);
          });
        }
      });
    }
  }
}

for (const sameButton of [false, true]) {
  for (const succeeded of [[false, true], [true, false]]) {
    for (const order of copyFailureOrders([0, 1])) {
      const buttons = sameButton ? [0, 0] : [0, 1];
      const close = (order[0] + Number(succeeded[0])) % 2 ? 'Escape' : 'Done';
      test(`mixed copy ${sameButton ? 'same-button' : 'distinct-button'} results ${succeeded.map(value => value ? 'success' : 'failure').join('-')} in order ${order.join('-')} preserve input and textarea selection`, async ({ page, intranetServer }) => {
        if (!sameButton) writeFileSync(join(intranetServer.directory, 'obsdian/default/extra-1.md'), '# 离线笔记 1\n\n离线资料 1，保留阅读选择。');
        await page.goto(intranetServer.url + '/search?' + new URLSearchParams({ q: '离线', vault: 'default' }));
        const copies = page.locator('.result-item button[data-copy]');
        await expect(copies).toHaveCount(sameButton ? 1 : 2);
        const values = await copies.evaluateAll(elements => elements.map(element => (element as HTMLButtonElement).dataset.copy!));
        await page.evaluate(() => {
          const state = window as unknown as CopyScheduleWindow;
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            writeText: (text: string) => new Promise<void>((resolve, reject) => state.copyWrites.push({ text, resolve, reject })),
          } });
        });
        for (const mode of ['input', 'textarea'] as const) {
          await test.step(`${mode} selection survives mixed clipboard results`, async () => {
            await page.evaluate(() => { (window as unknown as CopyScheduleWindow).copyWrites = []; });
            for (const button of buttons) await copies.nth(button).click();
            await expect.poll(() => page.evaluate(() => (window as unknown as CopyScheduleWindow).copyWrites.map(write => write.text))).toEqual(buttons.map(button => values[button]));
            const titles = await copies.evaluateAll(elements => elements.map(element => (element as HTMLButtonElement).title));
            const original = await page.evaluate(selectCopyOrigin, mode);
            const observations = await page.evaluate(async ({ order, succeeded }) => {
              const states = [];
              for (const index of order) {
                const write = (window as unknown as CopyScheduleWindow).copyWrites[index];
                if (succeeded[index]) write.resolve();
                else write.reject(new Error(`Clipboard denied ${index}`));
                await new Promise<void>(done => requestAnimationFrame(() => done()));
                const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-labelledby="coral-copy-title"]');
                const input = dialog?.querySelector('textarea');
                states.push({
                  buttons: Array.from(document.querySelectorAll<HTMLButtonElement>('.result-item button[data-copy]'), button => ({ busy: button.getAttribute('aria-busy') === 'true', title: button.title })),
                  manual: dialog?.open ? { text: input!.value, focused: document.activeElement === input, start: input!.selectionStart, end: input!.selectionEnd } : null,
                });
              }
              return states;
            }, { order, succeeded });
            const settled = new Set<number>();
            let manual: number | undefined;
            for (const [position, index] of order.entries()) {
              settled.add(index);
              if (buttons.lastIndexOf(buttons[index]) === index && !succeeded[index]) manual = index;
              expect(observations[position]).toEqual({
                buttons: values.map((_, button) => {
                  const latest = buttons.lastIndexOf(button);
                  return { busy: !settled.has(latest), title: settled.has(latest) ? succeeded[latest] ? '已复制' : '复制失败，请重试' : titles[button] };
                }),
                manual: manual === undefined ? null : { text: values[buttons[manual]], focused: true, start: 0, end: values[buttons[manual]].length },
              });
            }
            const dialog = page.getByRole('dialog', { name: '手动复制', exact: true });
            if (manual !== undefined) {
              if (close === 'Escape') await page.keyboard.press('Escape');
              else await dialog.getByRole('button', { name: '完成', exact: true }).click();
            }
            await expect(dialog).not.toBeVisible();
            await expect.poll(() => page.evaluate(readCopyOrigin)).toEqual(original);
          });
        }
      });
    }
  }
}

test('cold browser loads editor, formulas, diagrams, attachments and HTML with only intranet requests', async ({ page, intranetServer }) => {
  const forbidden: string[] = [], errors: string[] = [], resources: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.context().route('**/*', route => {
    const url = route.request().url(); resources.push(url);
    if (new URL(url).origin !== intranetServer.url) { forbidden.push(url); return route.abort(); }
    return route.continue();
  });
  await page.goto(intranetServer.url + documentPath);
  await expect(page.locator('[data-math-rendered] .katex')).toHaveCount(2);
  await expect(page.locator('[data-mermaid-state="rendered"]')).toHaveCount(1);
  await expect(page.locator('[data-html-state="rendered"]')).toHaveCount(1);
  await expect(page.locator('article img')).toHaveJSProperty('naturalWidth', 1);
  const example = page.frameLocator('.html-frame');
  await example.getByRole('slider').press('ArrowRight'); await expect(example.locator('output')).toHaveText('4');
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('16px KaTeX_Main'))).toBe(true);
  await openInlineEditor(page);
  const editor = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
  await expect(editor).toBeVisible();
  await editor.fill('# 离线编辑成功\n\n无需公网依赖。');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toContainText('已保存');
  expect(resources.some(url => /\/static\/chunks\/editor-/.test(url))).toBe(true);
  expect(resources.some(url => /\/katex\/fonts\//.test(url))).toBe(true);
  expect(forbidden).toEqual([]); expect(errors).toEqual([]);
});
