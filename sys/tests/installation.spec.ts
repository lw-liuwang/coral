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
    const dialog = page.getByRole('dialog', { name: '手动复制链接', exact: true });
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

test('overlapping copy failures preserve the original reading selection and focus', async ({ page, intranetServer }) => {
  writeFileSync(join(intranetServer.directory, 'obsdian/default/second.md'), '# 第二篇离线笔记\n\n第二篇离线资料，保留阅读选择。');
  await page.goto(intranetServer.url + '/search?' + new URLSearchParams({ q: '离线', vault: 'default' }));
  const copies = page.locator('.result-item [data-copy]'); await expect(copies).toHaveCount(2);
  await page.evaluate(() => {
    const failures: ((reason: Error) => void)[] = [];
    (window as Window & { copyFailures?: typeof failures }).copyFailures = failures;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: () => new Promise<void>((_resolve, reject) => failures.push(reject)),
    } });
  });
  await copies.nth(0).click(); await copies.nth(1).click();
  const selected = await page.evaluate(() => {
    const range = document.createRange(); range.selectNodeContents(document.querySelector('.result-item .snippet')!);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    return selection.toString();
  });
  expect(selected.length).toBeGreaterThan(0);
  await page.evaluate(() => (window as Window & { copyFailures: ((reason: Error) => void)[] }).copyFailures[0](new Error('First copy denied')));
  const dialog = page.getByRole('dialog', { name: '手动复制链接', exact: true });
  const input = dialog.getByRole('textbox', { name: '待复制内容', exact: true });
  await expect(dialog).toBeVisible(); await expect(input).toHaveValue(await copies.nth(0).getAttribute('data-copy') ?? '');
  await page.evaluate(() => (window as Window & { copyFailures: ((reason: Error) => void)[] }).copyFailures[1](new Error('Second copy denied')));
  await expect(dialog).toHaveCount(1); await expect(input).toHaveValue(await copies.nth(1).getAttribute('data-copy') ?? '');
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(copies.nth(1)).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(selected);
});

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
  await page.getByRole('link', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown 正文', exact: true });
  await expect(editor).toBeVisible();
  await editor.fill('# 离线编辑成功\n\n无需公网依赖。');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toContainText('已保存');
  expect(resources.some(url => /\/static\/chunks\/editor-/.test(url))).toBe(true);
  expect(resources.some(url => /\/katex\/fonts\//.test(url))).toBe(true);
  expect(forbidden).toEqual([]); expect(errors).toEqual([]);
});
