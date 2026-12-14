import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect, type Page } from '@playwright/test';
import type { EditorView } from '@codemirror/view';
import type { LiveBlock } from '../src/live-markdown.js';

const executablePath = process.env.CORAL_BROWSER_EXECUTABLE
  ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : chromium.executablePath());

interface Client {
  view: EditorView;
  source(): string;
  blocks(blocks: LiveBlock[]): void;
  live(enabled: boolean): void;
}

declare global { interface Window { liveClient: Client; mountLive(source: string): void } }

test('live Markdown keeps one editable source, stable widgets and undo', { skip: !existsSync(executablePath), timeout: 30000 }, async t => {
  const built = await build({ stdin: { contents: `
    import { EditorState } from '@codemirror/state';
    import { EditorView, keymap } from '@codemirror/view';
    import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
    import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
    import { yamlFrontmatter } from '@codemirror/lang-yaml';
    import { liveMarkdown, setLiveBlocks, setLiveMode } from './live-markdown.ts';
    window.mountLive = source => {
      const view = new EditorView({ parent: document.querySelector('#host'), state: EditorState.create({doc:source, extensions:[
        yamlFrontmatter({content:markdown({base:markdownLanguage})}), liveMarkdown, history(), EditorView.lineWrapping,
        keymap.of([...defaultKeymap,...historyKeymap]),
      ]}) });
      window.liveClient = {view, source:()=>view.state.doc.toString(), blocks:blocks=>setLiveBlocks(view,blocks), live:enabled=>setLiveMode(view,enabled)};
    };`, resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', platform: 'browser' });
  const css = readFileSync(new URL('../static/coral.css', import.meta.url), 'utf8');
  const browser = await chromium.launch({ executablePath, headless: true });
  async function mount(page: Page, source: string) {
    await page.route('http://editor.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.goto('http://editor.test/');
    await page.setContent('<!doctype html><html><body><section class="writing-surface" data-mode="live"><div id="host"></div></section></body></html>');
    await page.addStyleTag({ content: css + '\n#host {height:650px}.cm-editor {height:100%}' });
    await page.addScriptTag({ content: built.outputFiles[0].text });
    await page.evaluate(source => window.mountLive(source), source);
  }
  try {
    await t.test('rendered text accepts keyboard edits and task changes undo once', async () => {
      const page = await browser.newPage();
      try {
        const source = 'Start\n\n# 标题😀\n\n**bold** and *italic* and [link](https://example.com)\n\n- [ ] task\n\nEnd\n';
        await mount(page, source);
        await expect(page.locator('.cm-live-heading')).toHaveText('标题😀');
        await expect(page.locator('.cm-live-strong')).toHaveText('bold');
        await expect(page.locator('.cm-live-emphasis')).toHaveText('italic');
        await expect(page.locator('.cm-live-link')).toHaveText('link');
        await page.locator('.cm-live-strong').click();
        await expect(page.locator('.cm-live-strong')).toHaveText('**bold**');
        const position = await page.evaluate(() => window.liveClient.view.state.selection.main.head);
        await page.keyboard.type('中文');
        const edited = source.slice(0, position) + '中文' + source.slice(position);
        assert.equal(await page.evaluate(() => window.liveClient.source()), edited);
        await page.locator('.cm-live-task').check();
        assert.equal(await page.evaluate(() => window.liveClient.source()), edited.replace('- [ ] task', '- [x] task'));
        await page.keyboard.press('Control+z');
        assert.equal(await page.evaluate(() => window.liveClient.source()), edited);
        await page.evaluate(() => window.liveClient.live(false));
        assert.equal(await page.evaluate(() => window.liveClient.source()), edited);
        await page.keyboard.press('Control+z');
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
        await page.evaluate(() => window.liveClient.live(true));
        await page.keyboard.press('Control+Shift+z');
        assert.equal(await page.evaluate(() => window.liveClient.source()), edited);
      } finally { await page.close(); }
    });

    await t.test('uneven tables retain server DOM on cursor movement and expose exact source cells', async () => {
      const page = await browser.newPage();
      try {
        const table = '| Name | Value |\n| --- | --- |\n| 中文😀 | two | extra |';
        const source = 'Start here\n\n' + table + '\n\nEnd\n';
        const from = source.indexOf(table);
        const cell = source.indexOf('中文😀');
        await mount(page, source);
        await page.evaluate(({ from, table, cell }) => window.liveClient.blocks([{ from, to: from + table.length, kind: 'table',
          html: '<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>中文😀</td><td>two</td></tr></tbody></table>',
          cells: [{ from: from + 2, to: from + 6 }, { from: from + 9, to: from + 14 }, { from: cell, to: cell + 4 }, { from: cell + 7, to: cell + 10 }],
        }]), { from, table, cell });
        await expect(page.locator('.cm-live-block table')).toBeVisible();
        await page.locator('.cm-content').press('ArrowRight');
        await page.locator('.cm-live-block').evaluate(node => { (window as unknown as { savedWidget: Element }).savedWidget = node; });
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await page.locator('.cm-live-block').evaluate(node => node === (window as unknown as { savedWidget: Element }).savedWidget), true);
        await page.evaluate(() => window.liveClient.live(false));
        await expect(page.locator('.cm-live-block')).toHaveCount(0);
        await page.evaluate(() => window.liveClient.live(true));
        await expect(page.locator('.cm-live-block table')).toBeVisible();
        await page.getByRole('cell', { name: '中文😀' }).click();
        await expect(page.locator('.cm-live-block')).toHaveCount(0);
        assert.equal(await page.evaluate(() => {
          const view = window.liveClient.view, range = view.state.selection.main;
          return view.state.sliceDoc(range.from, range.to);
        }), '中文😀');
        await page.keyboard.type('New');
        assert.equal(await page.evaluate(() => window.liveClient.source()), source.replace('中文😀', 'New'));
        await page.keyboard.press('Control+z');
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
      } finally { await page.close(); }
    });

    await t.test('revealed server paragraphs show exact CJK source and keep ordinary inline rendering', async () => {
      const page = await browser.newPage();
      try {
        const paragraph = '**参考答案：**不能。这里是**“重点”**内容。';
        const source = 'Start\n\n' + paragraph + '\n\n**outside**\n\nEnd\n';
        const from = source.indexOf(paragraph);
        await mount(page, source);
        await page.evaluate(({ from, paragraph }) => window.liveClient.blocks([{ from, to: from + paragraph.length, kind: 'paragraph',
          html: '<p><strong>参考答案：</strong>不能。这里是<strong>“重点”</strong>内容。</p>',
        }]), { from, paragraph });
        await expect(page.locator('.cm-live-block strong')).toHaveText(['参考答案：', '“重点”']);
        await page.locator('.cm-live-block strong').first().click();
        await expect(page.locator('.cm-live-block')).toHaveCount(0);
        await expect(page.locator('.cm-line').filter({ hasText: '参考答案' })).toHaveText(paragraph);
        await expect(page.locator('.cm-live-strong')).toHaveText('outside');
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
        await page.keyboard.press('End');
        await page.keyboard.insertText(' 新内容');
        let updatedParagraph = paragraph + ' 新内容';
        assert.equal(await page.evaluate(() => window.liveClient.source()), source.replace(paragraph, updatedParagraph));
        await expect(page.locator('.cm-line').filter({ hasText: '参考答案' })).toHaveText(updatedParagraph);
        await expect(page.locator('.cm-live-strong')).toHaveText('outside');
        await page.keyboard.press('Home');
        await page.keyboard.insertText('前缀');
        updatedParagraph = '前缀' + updatedParagraph;
        assert.equal(await page.evaluate(() => window.liveClient.source()), source.replace(paragraph, updatedParagraph));
        await expect(page.locator('.cm-line').filter({ hasText: '参考答案' })).toHaveText(updatedParagraph);
        await page.keyboard.press('Control+End');
        await expect(page.locator('.cm-live-block')).toHaveCount(0);
        await expect(page.locator('.cm-line').filter({ hasText: '参考答案' })).toHaveText(updatedParagraph);
        await page.evaluate(({ from, updatedParagraph }) => window.liveClient.blocks([{ from, to: from + updatedParagraph.length, kind: 'paragraph',
          html: '<p>前缀<strong>参考答案：</strong>不能。这里是<strong>“重点”</strong>内容。 新内容</p>',
        }]), { from, updatedParagraph });
        await expect(page.locator('.cm-live-block strong')).toHaveText(['参考答案：', '“重点”']);
        await expect(page.locator('.cm-live-block p')).toHaveText('前缀参考答案：不能。这里是“重点”内容。 新内容');
      } finally { await page.close(); }
    });

    await t.test('composition state freezes presentation and mode changes preserve all source text', async () => {
      const page = await browser.newPage();
      try {
        const source = '---\nunknown: "keep"\n---\n\nStart\n\n**粗体😀**\n\n[[Target|别名]]  \n\n[id]: note.md\n\n```unknown\n**literal**\n```\n';
        await mount(page, source);
        const start = source.indexOf('粗体');
        await page.locator('.cm-live-strong').evaluate(node => { (window as unknown as { savedStrong: Element }).savedStrong = node; });
        await page.locator('.cm-content').dispatchEvent('compositionstart');
        await page.evaluate(start => window.liveClient.view.dispatch({ selection: { anchor: start } }), start);
        assert.equal(await page.locator('.cm-live-strong').evaluate(node => node === (window as unknown as { savedStrong: Element }).savedStrong), true);
        await expect(page.locator('.cm-live-strong')).toHaveText('粗体😀');
        await page.locator('.cm-content').dispatchEvent('compositionend');
        await expect(page.locator('.cm-live-strong')).toHaveText('**粗体😀**');
        for (const enabled of [false, true, false, true]) await page.evaluate(enabled => window.liveClient.live(enabled), enabled);
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
      } finally { await page.close(); }
    });

    await t.test('document properties compact at the body boundary and remain editable from the keyboard', async () => {
      const page = await browser.newPage();
      try {
        const properties = '---\nunknown: "中文😀"\n---\n';
        const source = properties + '\nBody text';
        await mount(page, source);
        await page.evaluate(position => window.liveClient.view.dispatch({ selection: { anchor: position } }), properties.length);
        const edit = page.getByRole('button', { name: '编辑文档属性', exact: true });
        await expect(edit).toBeVisible();
        await expect(page.locator('.cm-content')).not.toContainText('unknown:');
        await edit.focus();
        await page.keyboard.press('Enter');
        await expect(edit).toHaveCount(0);
        await expect(page.locator('.cm-content')).toContainText('unknown: "中文😀"');
        await page.keyboard.press('Control+End');
        await expect(edit).toBeVisible();
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
        await page.evaluate(() => window.liveClient.live(false));
        await expect(edit).toHaveCount(0);
        await expect(page.locator('.cm-content')).toContainText('unknown: "中文😀"');
        await page.evaluate(() => window.liveClient.live(true));
        await expect(edit).toBeVisible();
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
      } finally { await page.close(); }
    });

    await t.test('compacted properties keep the first body line formatting without a blank line', async () => {
      const page = await browser.newPage();
      try {
        const properties = '---\ntitle: "中文😀"\n---\n';
        const source = properties + '# 标题😀\n\nBody text';
        await mount(page, source);
        await page.evaluate(position => window.liveClient.view.dispatch({ selection: { anchor: position } }), properties.length);
        await expect(page.getByRole('button', { name: '编辑文档属性', exact: true })).toBeVisible();
        await expect(page.locator('.cm-live-heading.cm-live-h1')).toHaveText('# 标题😀');
        await page.locator('.cm-content').focus();
        await page.keyboard.insertText('正文开头\n\n');
        assert.equal(await page.evaluate(() => window.liveClient.source()), properties + '正文开头\n\n# 标题😀\n\nBody text');
        await page.keyboard.press('Control+z');
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
        await page.locator('.cm-content').press('Control+End');
        await expect(page.locator('.cm-live-heading.cm-live-h1')).toHaveText('标题😀');
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
      } finally { await page.close(); }
    });

    await t.test('a note with only document properties keeps its source visible at the end', async () => {
      const page = await browser.newPage();
      try {
        const source = '---\nunknown: "keep"\n---';
        await mount(page, source);
        await page.locator('.cm-content').press('Control+End');
        await expect(page.getByRole('button', { name: '编辑文档属性', exact: true })).toHaveCount(0);
        await expect(page.locator('.cm-line')).toHaveText(['---', 'unknown: "keep"', '---']);
        assert.equal(await page.evaluate(() => window.liveClient.source()), source);
      } finally { await page.close(); }
    });
  } finally { await browser.close(); }
});
