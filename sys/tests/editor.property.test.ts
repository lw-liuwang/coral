import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const executablePath = process.env.CORAL_BROWSER_EXECUTABLE
  ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : chromium.executablePath());

interface FormattingCase {
  label: string;
  source: string;
  selection: [number, number];
  command: string;
  formatted: string;
  formattedSelection: [number, number];
  emphasis?: boolean;
}

const formattingCases: FormattingCase[] = [];
for (const command of [
  { name: 'bold', before: '**', after: '**', fallback: '加粗文字' },
  { name: 'italic', before: '*', after: '*', fallback: '斜体文字' },
  { name: 'link', before: '[', after: '](https://)', fallback: '链接文字' },
  { name: 'code', before: '```\n', after: '\n```', fallback: '代码' },
]) for (const [payloadIndex, payload] of ['', 'plain', '中文😀', 'e\u0301', 'first\nsecond'].entries()) {
  for (const [contextIndex, context] of [{ before: '', after: '' }, { before: '前😀\n\n', after: '\n\n後e\u0301' }].entries()) {
    const from = context.before.length, selected = payload || command.fallback;
    formattingCases.push({
      label: `${command.name}/${payloadIndex}/${contextIndex}`,
      source: context.before + payload + context.after,
      selection: [from, from + payload.length], command: command.name,
      formatted: context.before + command.before + selected + command.after + context.after,
      formattedSelection: [from + command.before.length, from + command.before.length + selected.length],
    });
  }
}
for (const word of ['plain', '中文😀', 'e\u0301']) {
  formattingCases.push(
    { label: `strong-text/${word}`, source: '**' + word + '**', selection: [2, 2 + word.length],
      command: 'italic', formatted: '***' + word + '***', formattedSelection: [3, 3 + word.length], emphasis: true },
    { label: `emphasis-text/${word}`, source: '*' + word + '*', selection: [1, 1 + word.length],
      command: 'bold', formatted: '***' + word + '***', formattedSelection: [3, 3 + word.length], emphasis: true },
    { label: `partial-text/${word}`, source: '**' + word + ' tail**', selection: [2, 2 + word.length],
      command: 'italic', formatted: '***' + word + '* tail**', formattedSelection: [3, 3 + word.length], emphasis: true },
    { label: `partial-marker/${word}`, source: '**' + word + '**', selection: [1, 3],
      command: 'italic', formatted: '***' + word + '***', formattedSelection: [1, 5 + word.length], emphasis: true },
  );
}

test('generated editor changes and formatting keep counts, content and dirty state in sync', { skip: !existsSync(executablePath), timeout: 30000 }, async () => {
  const built = await build({ stdin: {
    contents: 'export { mountEditor } from "./editor.ts"; export { EditorView } from "@codemirror/view"; export { isolateHistory } from "@codemirror/commands";',
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', globalName: 'CoralClients', platform: 'browser' });
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    for (const length of [0, 1, 100, 100000]) {
      const context = await browser.newContext({ locale: 'en-US' });
      try {
        await context.route('http://coral.test/**', route => route.fulfill({ json: { html: 'Preview' } }));
        const page = await context.newPage();
        await page.goto('http://coral.test/edit');
        await page.setContent(`<!doctype html><html><head><meta name="editor-style-nonce" content="test-nonce"><style>[hidden]{display:none!important}.cm-editor{height:250px}</style></head><body>
          <button type="submit" form="editor-form">保存</button><form id="editor-form" action="/edit" method="post">
          <input name="title" value="Original"><input name="directory" value="notes"><input name="language" value="en"><input name="source_language" value="zh">
          <input name="uri" value="coral://vault/default/note.md"><input name="version" value="v1"><input id="preview-uri" value="coral://vault/default/note.md"><input id="preview-vault" value="default">
          <section class="writing-surface"><div class="draft-notice" hidden><span data-draft-message></span><button type="button" data-restore-draft>恢复草稿</button><button type="button" data-discard-draft>丢弃草稿</button></div>
          <div>${['bold', 'italic', 'link', 'code', 'undo', 'redo'].map(command => `<button type="button" data-editor-command="${command}">${command}</button>`).join('')}</div>
          <textarea id="editor" name="content"></textarea><div id="markdown-editor"></div><div id="preview"></div><button type="button" data-focus-editor>专注模式</button>
          <div id="save-status"></div><div id="word-count"></div><div id="save-error" hidden></div></section></form></body></html>`);
        const original = '中文😀\nordinary text\n'.repeat(Math.ceil(length / 20)).slice(0, length);
        await page.locator('textarea').evaluate((field: HTMLTextAreaElement, value) => { field.defaultValue = value; }, original);
        await page.addScriptTag({ content: built.outputFiles[0].text });
        const result = await page.evaluate(({ original, length, formattingCases }) => {
          const clients = (window as unknown as { CoralClients: {
            mountEditor(): void;
            isolateHistory: typeof import('@codemirror/commands').isolateHistory;
            EditorView: { findFromDOM(element: Element): import('@codemirror/view').EditorView };
          } }).CoralClients;
          clients.mountEditor();
          const view = clients.EditorView.findFromDOM(document.querySelector('.cm-content')!);
          const failures: string[] = [];
          let expected = original;
          const check = { run(label: string) {
            if (document.querySelector<HTMLInputElement>('#editor')!.value !== expected) failures.push(label + ': content');
            const count = `${Array.from(expected).length.toLocaleString()} 字符 · ${expected.split('\n').length} 行`;
            if (document.querySelector('#word-count')!.textContent !== count) failures.push(label + ': count');
            const status = expected === original ? '未修改' : '未保存';
            if (document.querySelector('#save-status')!.textContent !== status) failures.push(label + ': status');
          } };
          check.run('initial');
          const inserts = ['😀', '\ud83d', '\ude00', '\n', '', '中文'];
          for (let step = 0; step < 36; step++) {
            const from = (step * 17 + length) % (expected.length + 1);
            const to = Math.min(expected.length, from + step % 4);
            const insert = inserts[step % inserts.length];
            expected = expected.slice(0, from) + insert + expected.slice(to);
            view.dispatch({ changes: { from, to, insert } });
            check.run('step ' + step);
          }
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: original } });
          expected = original;
          check.run('revert');
          for (const name of ['title', 'directory', 'language', 'source_language']) {
            const input = document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
            input.value += '-changed';
            input.dispatchEvent(new Event(name.endsWith('language') ? 'change' : 'input'));
            if (document.querySelector('#save-status')!.textContent !== '未保存') failures.push(name + ': dirty');
            input.value = input.defaultValue;
            input.dispatchEvent(new Event(name.endsWith('language') ? 'change' : 'input'));
            check.run(name + ': revert');
          }
          if (length === 0) {
            const formatting = {
              setup(scenario: FormattingCase, reverse: boolean) {
                const [from, to] = scenario.selection;
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: scenario.source },
                  selection: { anchor: reverse ? to : from, head: reverse ? from : to },
                  annotations: clients.isolateHistory.of('full') });
              },
              command(name: string) {
                document.querySelector<HTMLButtonElement>(`[data-editor-command="${name}"]`)!.click();
              },
              check(label: string, content: string, range?: [number, number]) {
                expected = content;
                check.run(label);
                if (view.state.doc.toString() !== content) failures.push(label + ': editor document');
                const selection = view.state.selection.main;
                if (range && (selection.from !== range[0] || selection.to !== range[1])) failures.push(label + ': selection ' + JSON.stringify({ expected: range, actual: [selection.from, selection.to] }));
              },
            };
            for (const scenario of formattingCases) for (const reverse of [false, true]) {
              const label = `${scenario.label}/${reverse ? 'reverse' : 'forward'}`;
              formatting.setup(scenario, reverse);
              formatting.check(label + '/initial', scenario.source, scenario.selection);
              for (let step = 1; step <= 4; step++) {
                formatting.command(scenario.command);
                formatting.check(label + '/toggle-' + step, step % 2 ? scenario.formatted : scenario.source,
                  step % 2 ? scenario.formattedSelection : scenario.selection);
                if (scenario.emphasis && step % 2) for (const command of ['bold', 'italic']) {
                  if (document.querySelector(`[data-editor-command="${command}"]`)!.getAttribute('aria-pressed') !== 'true') {
                    failures.push(label + '/toggle-' + step + ': ' + command + ' state');
                  }
                }
              }
              formatting.setup(scenario, reverse);
              formatting.command(scenario.command);
              formatting.check(label + '/before-undo', scenario.formatted, scenario.formattedSelection);
              formatting.command('undo');
              formatting.check(label + '/undo', scenario.source, scenario.selection);
              formatting.command('redo');
              formatting.check(label + '/redo', scenario.formatted);
            }
          }
          return failures;
        }, { original, length, formattingCases });
        assert.deepEqual(result, [], `length=${length}`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});
