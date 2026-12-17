import { test as base, expect, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { editorContent } from './editor-content.js';

const test = base.extend<{ applicationUrl: string }>({
  applicationUrl: async ({}, use) => {
    const temporaryRoot = resolve(process.env.CORAL_TEST_TMP ?? '../tmp');
    mkdirSync(temporaryRoot, { recursive: true });
    const directory = mkdtempSync(join(temporaryRoot, 'coral-source-session-'));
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

async function openNote(page: Page, applicationUrl: string, title: string) {
  const response = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title, content: 'Before\n\nTail' }, headers: { Accept: 'application/json' },
  });
  expect(response.ok()).toBeTruthy();
  const uri = new URL((await response.json()).url, applicationUrl).searchParams.get('uri')!;
  const downloadUrl = applicationUrl + '/download?' + new URLSearchParams({ uri });
  const original = await (await page.request.get(downloadUrl)).text();
  await page.route('**/static/vditor/index.js', route => route.abort('failed'));
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('#save-status')).toHaveText('实时编辑暂不可用，仍可书写和保存');
  await expect(page.locator('button[data-mode], .writing-modes')).toHaveCount(0);
  return { uri, original, downloadUrl };
}

for (const replace of [false, true]) {
  test(`source fallback ${replace ? 'selected replacement' : 'append'} composition is one history step and never restores intermediate text`, async ({ page, context, applicationUrl }) => {
    const time = Date.now();
    await page.clock.setFixedTime(new Date(time));
    const { original, downloadUrl } = await openNote(page, applicationUrl, 'Source composition history');
    const editor = page.locator('.cm-content');
    await editor.press('ControlOrMeta+End');
    if (replace) await editor.press('ControlOrMeta+a');
    const prefix = replace ? '' : original;
    const tail = replace ? '' : 'Tail';
    const session = await context.newCDPSession(page);
    try {
      await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      await expect(editor.locator('.cm-line').last()).toHaveText(tail + '中');
      await page.clock.setFixedTime(new Date(time + 60000));
      await session.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
      await expect(editor.locator('.cm-line').last()).toHaveText(tail + '中文');
      await session.send('Input.insertText', { text: '中文' });
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文');
      await editor.press('ControlOrMeta+z');
      await expect.poll(() => editorContent(page)).toBe(original);
      await expect(editor.locator('.cm-line').last()).toHaveText('Tail');
      await editor.press('ControlOrMeta+Shift+Z');
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文');
      await expect(editor.locator('.cm-line').last()).toHaveText(tail + '中文');
      await page.keyboard.insertText('x');
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文x');
      await editor.press('ControlOrMeta+z');
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文');
      await editor.press('ControlOrMeta+Shift+Z');
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文x');
      await session.send('Input.imeSetComposition', { text: '第', selectionStart: 1, selectionEnd: 1 });
      await expect(editor.locator('.cm-line').last()).toHaveText(tail + '中文x第');
      await session.send('Input.imeSetComposition', { text: '第二', selectionStart: 2, selectionEnd: 2 });
      await expect(editor.locator('.cm-line').last()).toHaveText(tail + '中文x第二');
      await session.send('Input.insertText', { text: '第二' });
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文x第二');
      await editor.press('ControlOrMeta+z');
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文x');
      await editor.press('ControlOrMeta+Shift+Z');
      await expect.poll(() => editorContent(page)).toBe(prefix + '中文x第二');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator('#save-status')).toHaveText('已保存');
      const saved = await page.request.get(downloadUrl);
      expect(await saved.body()).toEqual(Buffer.from(replace ? original.replace('Before\n\nTail', '中文x第二') : original + '中文x第二', 'utf8'));
    } finally { await session.detach(); }
  });
}

test('CRLF draft stays exact in source fallback and one typing undo restores its original bytes', async ({ page, applicationUrl }) => {
  await page.clock.setFixedTime(new Date());
  const { uri, original, downloadUrl } = await openNote(page, applicationUrl, 'CRLF draft session');
  expect(original).not.toContain('\r');
  const editor = page.locator('.cm-content');
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('A');
  await expect.poll(() => page.evaluate(uri => Object.keys(localStorage)
    .filter(key => key.startsWith('coral:draft:v2:')).some(key => {
      const record = JSON.parse(localStorage.getItem(key)!);
      return record.resource === uri && record.state === 'active' && record.content.endsWith('TailA');
    }), uri)).toBe(true);
  const restored = (original + 'A').replace(/\n/g, '\r\n');
  await page.addInitScript(({ uri, restored }) => {
    for (const key of Object.keys(localStorage).filter(key => key.startsWith('coral:draft:v2:'))) {
      const record = JSON.parse(localStorage.getItem(key)!);
      if (record.resource !== uri || record.state !== 'active') continue;
      localStorage.setItem(key, JSON.stringify({ ...record, content: restored }));
    }
  }, { uri, restored });
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('实时编辑暂不可用，仍可书写和保存');
  await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
  await expect.poll(() => editorContent(page)).toBe(restored);
  await expect(page.locator('#word-count')).toHaveText(`${Array.from(original + 'A').length} 字符 · ${original.split('\n').length} 行`);
  await expect(editor.locator('.cm-line').last()).toHaveText('TailA');
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('中');
  await page.keyboard.insertText('😀');
  const typed = original + 'A中😀';
  await expect.poll(() => editorContent(page)).toBe(typed);
  await expect(page.locator('#word-count')).toHaveText(`${Array.from(typed).length} 字符 · ${typed.split('\n').length} 行`);
  await editor.press('ControlOrMeta+z');
  await expect.poll(() => editorContent(page)).toBe(restored);
  await expect(editor.locator('.cm-line').last()).toHaveText('TailA');
  await expect(page.locator('#word-count')).toHaveText(`${Array.from(original + 'A').length} 字符 · ${original.split('\n').length} 行`);
  await editor.press('ControlOrMeta+Shift+Z');
  await expect.poll(() => editorContent(page)).toBe(typed);
  await expect(page.locator('#word-count')).toHaveText(`${Array.from(typed).length} 字符 · ${typed.split('\n').length} 行`);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  expect(await (await page.request.get(downloadUrl)).body()).toEqual(Buffer.from(typed, 'utf8'));
});
