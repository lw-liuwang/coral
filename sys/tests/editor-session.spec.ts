import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { editorContent } from './editor-content.js';

const test = base.extend<{ applicationUrl: string }>({
  applicationUrl: async ({}, use) => {
    const temporaryRoot = resolve(process.env.CORAL_TEST_TMP ?? '../tmp');
    mkdirSync(temporaryRoot, { recursive: true });
    const directory = mkdtempSync(join(temporaryRoot, 'coral-editor-session-'));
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

async function openNote(page: Page, applicationUrl: string, title: string, content: string) {
  const created = await page.request.post(applicationUrl + '/new', {
    form: { vault: 'default', title, content }, headers: { Accept: 'application/json' },
  });
  expect(created.ok()).toBeTruthy();
  const uri = new URL((await created.json()).url, applicationUrl).searchParams.get('uri')!;
  const downloadUrl = applicationUrl + '/download?' + new URLSearchParams({ uri });
  const download = await page.request.get(downloadUrl);
  expect(download.ok()).toBeTruthy();
  const original = await download.text();
  await page.goto(applicationUrl + '/edit?' + new URLSearchParams({ uri }));
  await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
  await expect(page.locator('#live-markdown-editor [contenteditable="true"]')).toBeVisible();
  await expect.poll(() => editorContent(page)).toBe(original);
  return { uri, original, downloadUrl };
}

async function blockContent(block: Locator) {
  return block.evaluate(element => {
    const content = element.cloneNode(true) as HTMLElement;
    content.querySelectorAll('.vditor-ir__marker').forEach(marker => marker.remove());
    return content.textContent;
  });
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

test('live writing and document properties share history without mode controls', async ({ page, applicationUrl }) => {
  const errors: string[] = [];
  let saveRequests = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/edit') saveRequests += 1;
  });
  const { original, downloadUrl } = await openNote(page, applicationUrl, 'Live session document properties',
    '---\ncustom: keep\n---\n\n# Heading\n\nTail');
  const live = page.locator('#live-markdown-editor [contenteditable="true"]');
  await expect(page.locator('button[data-mode], .writing-modes')).toHaveCount(0);
  await expect(page.locator('.cm-editor')).toBeHidden();
  await live.press('ControlOrMeta+End');
  await page.keyboard.insertText('A');
  const typed = original + 'A';
  await expect.poll(() => editorContent(page)).toBe(typed);
  await page.getByRole('button', { name: '编辑文档属性', exact: true }).click();
  const properties = page.getByRole('dialog');
  const yaml = properties.getByRole('textbox', { name: '文档属性', exact: true });
  await expect(yaml).toHaveValue(/custom: keep/);
  const originalProperties = await yaml.inputValue();
  await properties.getByRole('button', { name: '应用', exact: true }).click();
  await expect(properties).not.toBeVisible();
  await expect.poll(() => editorContent(page)).toBe(typed);
  await page.getByRole('button', { name: '编辑文档属性', exact: true }).click();
  await yaml.fill(originalProperties + '---\n');
  await properties.getByRole('button', { name: '应用', exact: true }).click();
  await expect(properties).toBeVisible();
  await expect(properties.getByRole('alert')).toHaveText('属性中不能包含单独一行的 ---');
  await expect.poll(() => editorContent(page)).toBe(typed);
  await yaml.fill(originalProperties.replace('custom: keep', 'custom: changed'));
  for (const shortcut of ['ControlOrMeta+s', 'ControlOrMeta+Enter']) {
    await yaml.press(shortcut);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(properties).toBeVisible();
    await expect(yaml).toHaveValue(originalProperties.replace('custom: keep', 'custom: changed'));
    await expect.poll(() => editorContent(page)).toBe(typed);
    expect(saveRequests).toBe(0);
  }
  await properties.getByRole('button', { name: '应用', exact: true }).click();
  await expect(properties).not.toBeVisible();
  const metadata = typed.replace('custom: keep', 'custom: changed');
  await expect.poll(() => editorContent(page)).toBe(metadata);
  await page.getByRole('button', { name: '编辑文档属性', exact: true }).click();
  await yaml.fill('custom: cancelled');
  await properties.getByRole('button', { name: '取消', exact: true }).click();
  await expect(properties).not.toBeVisible();
  await expect.poll(() => editorContent(page)).toBe(metadata);
  await live.press('ControlOrMeta+End');
  await live.press('Home');
  await live.press('Shift+End');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('TailA');
  await page.locator('[data-editor-command="heading"]').click();
  const heading = metadata.replace(/\nTailA$/, '\n## TailA');
  await expect.poll(() => editorContent(page)).toBe(heading);
  await expect.poll(() => blockContent(live.locator('h2'))).toBe('TailA');
  await live.press('ControlOrMeta+End');
  await page.keyboard.insertText('B');
  const final = heading + 'B';
  await expect.poll(() => editorContent(page)).toBe(final);
  await expect.poll(() => blockContent(live.locator('h2'))).toBe('TailAB');

  for (const checkpoint of [
    { content: heading, tag: 'h2', tail: 'TailA' },
    { content: metadata, tag: 'p', tail: 'TailA' },
    { content: typed, tag: 'p', tail: 'TailA' },
    { content: original, tag: 'p', tail: 'Tail' },
  ]) {
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(checkpoint.content);
    await expect.poll(() => blockContent(live.locator(checkpoint.tag).last())).toBe(checkpoint.tail);
  }
  for (const checkpoint of [
    { content: typed, tag: 'p', tail: 'TailA' },
    { content: metadata, tag: 'p', tail: 'TailA' },
    { content: heading, tag: 'h2', tail: 'TailA' },
    { content: final, tag: 'h2', tail: 'TailAB' },
  ]) {
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(checkpoint.content);
    await expect.poll(() => blockContent(live.locator(checkpoint.tag).last())).toBe(checkpoint.tail);
  }
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveText('已保存');
  const saved = await page.request.get(downloadUrl);
  expect(saved.ok()).toBeTruthy();
  expect(await saved.body()).toEqual(Buffer.from(final, 'utf8'));
  expect(errors).toEqual([]);
});

test('live input after a submitted save keeps its dirty checkpoint and recoverable draft', async ({ page, applicationUrl }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const { uri, original, downloadUrl } = await openNote(page, applicationUrl, 'Pending live session save', 'Opening paragraph\n\nTail');
  const live = page.locator('#live-markdown-editor [contenteditable="true"]');
  await live.press('ControlOrMeta+End');
  await page.keyboard.insertText('A');
  const submitted = original + 'A';
  const pending = submitted + 'B';
  await expect.poll(() => editorContent(page)).toBe(submitted);

  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let committed!: (version: string) => void;
  let rejectCommit!: (reason: unknown) => void;
  const serverCommitted = new Promise<string>((resolve, reject) => { committed = resolve; rejectCommit = reject; });
  let held = false;
  await page.route('**/edit', async route => {
    if (route.request().method() !== 'POST' || held) { await route.continue(); return; }
    held = true;
    try {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      committed((await response.json()).version);
      await hold;
      await route.fulfill({ response });
    } catch (error) { rejectCommit(error); throw error; }
  });
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('正在保存…');
    const savedVersion = await serverCommitted;
    await live.press('ControlOrMeta+End');
    await page.keyboard.insertText('B');
    await expect.poll(() => editorContent(page)).toBe(pending);
    await expect(live.locator('p').last()).toHaveText('TailAB');
    await expect.poll(async () => (await activeDraft(page, uri))?.content).toBe(pending);
    release();
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    await expect.poll(() => activeDraft(page, uri)).toEqual({ content: pending, version: savedVersion });
    const firstSave = await page.request.get(downloadUrl);
    expect(firstSave.ok()).toBeTruthy();
    expect(await firstSave.body()).toEqual(Buffer.from(submitted, 'utf8'));
    await expect.poll(() => editorContent(page)).toBe(pending);
    await expect(live.locator('p').last()).toHaveText('TailAB');

    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(submitted);
    await expect(live.locator('p').last()).toHaveText('TailA');
    await expect(page.locator('#save-status')).toHaveText('未修改');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => editorContent(page)).toBe(pending);
    await expect(page.locator('#save-status')).toHaveText('草稿已存于本机');
    await expect.poll(() => activeDraft(page, uri)).toEqual({ content: pending, version: savedVersion });

    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
    await expect(page.locator('.draft-notice')).toContainText('已恢复本地草稿');
    await expect.poll(() => editorContent(page)).toBe(pending);
    await expect(live.locator('p').last()).toHaveText('TailAB');
    await expect(page.locator('[name="version"]')).toHaveValue(savedVersion);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('#save-status')).toHaveText('已保存');
    const finalSave = await page.request.get(downloadUrl);
    expect(finalSave.ok()).toBeTruthy();
    expect(await finalSave.body()).toEqual(Buffer.from(pending, 'utf8'));
    expect(errors).toEqual([]);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
