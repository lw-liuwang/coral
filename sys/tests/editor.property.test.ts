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
  codeBlock?: { from: number; to: number; text: string };
  fencedParent?: string;
  existingMarkup?: { name: string; from: number; to: number };
}

interface PrefixCase extends FormattingCase {
  again: string;
  againSelection: [number, number];
}

const wrappingCommands = [
  { name: 'bold', before: '**', after: '**', fallback: '加粗文字' },
  { name: 'italic', before: '*', after: '*', fallback: '斜体文字' },
  { name: 'link', before: '[', after: '](https://)', fallback: '链接文字' },
  { name: 'code', before: '```\n', after: '\n```', fallback: '代码' },
];
const formattingCases: FormattingCase[] = [];
for (const command of wrappingCommands) for (const [payloadIndex, payload] of ['', 'plain', '中文😀', 'e\u0301', 'first\nsecond'].entries()) {
  for (const [contextIndex, context] of [{ before: '', after: '' }, { before: '前😀\n\n', after: '\n\n後e\u0301' }].entries()) {
    const from = context.before.length, selected = payload || command.fallback;
    formattingCases.push({
      label: `${command.name}/${payloadIndex}/${contextIndex}`,
      source: context.before + payload + context.after,
      selection: [from, from + payload.length], command: command.name,
      formatted: context.before + command.before + selected + command.after + context.after,
      formattedSelection: [from + command.before.length, from + command.before.length + selected.length],
      codeBlock: command.name === 'code' ? { from, to: from + selected.length + 8, text: selected } : undefined,
    });
  }
}
for (const selection of [[7, 13], [7, 7], [0, 0], [19, 19]] as [number, number][]) {
  formattingCases.push({ label: `code/partial-line/${selection.join('-')}`, command: 'code',
    source: 'Before target after\n\nNext paragraph.', selection,
    formatted: '```\nBefore target after\n```\n\nNext paragraph.', formattedSelection: [4, 23],
    codeBlock: { from: 0, to: 27, text: 'Before target after' } });
}
formattingCases.push(
  { label: 'code/next-line-start', command: 'code', source: 'Before\nfirst target\nsecond target\nAfter', selection: [13, 34],
    formatted: 'Before\n```\nfirst target\nsecond target\n```\nAfter', formattedSelection: [11, 37],
    codeBlock: { from: 7, to: 41, text: 'first target\nsecond target' } },
  { label: 'code/selected-fence', command: 'code', source: 'first\n```\nsecond', selection: [0, 16],
    formatted: '````\nfirst\n```\nsecond\n````', formattedSelection: [5, 21],
    codeBlock: { from: 0, to: 26, text: 'first\n```\nsecond' } },
  { label: 'code/keep-existing-language-fence', command: 'code',
    source: '```rust\nlet keep = 1;\n```\n\nBefore target after\n\nNext paragraph.', selection: [34, 40],
    formatted: '```rust\nlet keep = 1;\n```\n\n```\nBefore target after\n```\n\nNext paragraph.', formattedSelection: [31, 50],
    codeBlock: { from: 27, to: 54, text: 'Before target after' } },
  { label: 'code/reopened-long-fence', command: 'code', source: '````\nfirst\n```\nsecond\n````', selection: [6, 9],
    formatted: 'first\n```\nsecond', formattedSelection: [1, 4] },
  { label: 'code/existing-language-fence', command: 'code', source: '```rust\nlet keep = 1;\n```', selection: [12, 16],
    formatted: 'let keep = 1;', formattedSelection: [4, 8] },
  { label: 'code/longer-closing-fence', command: 'code', source: '~~~js\nalpha\n~~~~~', selection: [7, 10],
    formatted: 'alpha', formattedSelection: [1, 4] },
  { label: 'code/empty-fence', command: 'code', source: '````\n````', selection: [5, 5],
    formatted: '', formattedSelection: [0, 0] },
  { label: 'code/keep-trailing-empty-line', command: 'code', source: '````\nalpha\n\n````', selection: [7, 10],
    formatted: 'alpha\n', formattedSelection: [2, 5] },
  { label: 'code/keep-quote-prefix', command: 'code', source: '> ```\n> alpha\n> ```', selection: [9, 12],
    formatted: '> ```\n```\n> alpha\n```\n> ```', formattedSelection: [10, 17], fencedParent: 'Blockquote' },
  { label: 'code/keep-list-prefix', command: 'code', source: '- ```\n  alpha\n  ```', selection: [9, 12],
    formatted: '- ```\n```\n  alpha\n```\n  ```', formattedSelection: [10, 17], fencedParent: 'ListItem' },
  { label: 'code/keep-indented-fence', command: 'code', source: '  ```\nalpha\n  ```', selection: [7, 10],
    formatted: '  ```\n```\nalpha\n```\n  ```', formattedSelection: [10, 15], fencedParent: 'Document' },
);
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
for (const [syntaxIndex, syntax] of [
  { command: 'bold', name: 'StrongEmphasis', before: '__', after: '__' },
  { command: 'bold', name: 'StrongEmphasis', before: '**', after: '**' },
  { command: 'italic', name: 'Emphasis', before: '_', after: '_' },
  { command: 'italic', name: 'Emphasis', before: '*', after: '*' },
  { command: 'link', name: 'Link', before: '[', after: '](https://example.com/path?q=value#part)' },
  { command: 'link', name: 'Link', before: '[', after: '](../target.md "A title")' },
  { command: 'link', name: 'Link', before: '[', after: '](<target with spaces.md> \'A title\')' },
].entries()) {
  const words = syntax.command === 'bold' ? ['plain', '中文😀', 'e\u0301', 'a *b* c']
    : syntax.command === 'italic' ? ['plain', '中文😀', 'e\u0301', 'a **b** c']
    : ['plain', '中文😀', 'e\u0301', '**label**'];
  for (const [wordIndex, word] of words.entries()) {
    for (const [contextIndex, context] of [{ before: '', after: '' }, { before: '前😀 **保留**\n\n', after: '\n\n後e\u0301 [stay](../stay.md "Keep")' }].entries()) {
      const from = context.before.length, contentFrom = from + syntax.before.length;
      const to = contentFrom + word.length + syntax.after.length;
      const selections: [number, number][] = [[contentFrom, contentFrom + word.length], [from, to], [contentFrom - 1, contentFrom + 1]];
      for (const [selectionIndex, selection] of selections.entries()) formattingCases.push({
        label: `existing/${syntaxIndex}/${wordIndex}/${contextIndex}/${selectionIndex}`,
        source: context.before + syntax.before + word + syntax.after + context.after,
        selection, command: syntax.command, formatted: context.before + word + context.after,
        formattedSelection: [from, from + word.length], existingMarkup: { name: syntax.name, from, to },
      });
    }
  }
}

const prefixCases: PrefixCase[] = [];
for (const [markerIndex, marker] of [
  { command: 'heading', before: '', after: '## ', again: '' },
  { command: 'heading', before: '# ', after: '## ', again: '' },
  { command: 'heading', before: '##\t', after: '', again: '## ' },
  { command: 'heading', before: '###### ', after: '## ', again: '' },
  { command: 'heading', before: '#', after: '## #', again: '#' },
  { command: 'heading', before: '####### ', after: '## ####### ', again: '####### ' },
  { command: 'list', before: '1. ', after: '- ', again: '' },
  { command: 'list', before: '9) ', after: '- ', again: '' },
  { command: 'list', before: '123456789. ', after: '- ', again: '' },
  { command: 'list', before: '1234567890. ', after: '- 1234567890. ', again: '1234567890. ' },
  { command: 'list', before: '1.', after: '- 1.', again: '1.' },
  { command: 'list', before: '+ ', after: '', again: '- ' },
  { command: 'list', before: '*\t', after: '', again: '- ' },
  { command: 'list', before: '- [x] ', after: '- ', again: '' },
  { command: 'task', before: '3. ', after: '- [ ] ', again: '' },
  { command: 'task', before: '- ', after: '- [ ] ', again: '' },
  { command: 'task', before: '- [ ] ', after: '', again: '- [ ] ' },
  { command: 'task', before: '- [X] ', after: '', again: '- [ ] ' },
  { command: 'task', before: '2) [x]\t', after: '', again: '- [ ] ' },
  { command: 'task', before: '- [x]', after: '- [ ] [x]', again: '[x]' },
  { command: 'quote', before: '- ', after: '> - ', again: '- ' },
  { command: 'quote', before: '> # ', after: '# ', again: '> # ' },
  { command: 'quote', before: '> > ', after: '> ', again: '' },
  { command: 'quote', before: '>', after: '> >', again: '>' },
].entries()) for (const [payloadIndex, payload] of ['plain', '中文😀', 'e\u0301'].entries()) {
  for (const [indentIndex, indent] of ['', '  ', '\t'].entries()) {
    const start = indent.length + marker.before.length;
    const formattedStart = indent.length + marker.after.length;
    const againStart = indent.length + marker.again.length;
    prefixCases.push({ label: `prefix/${marker.command}/${markerIndex}/${payloadIndex}/${indentIndex}`,
      command: marker.command, source: indent + marker.before + payload,
      formatted: indent + marker.after + payload, again: indent + marker.again + payload,
      selection: [start, start + payload.length],
      formattedSelection: [formattedStart, formattedStart + payload.length],
      againSelection: [againStart, againStart + payload.length] });
  }
}
for (const scenario of [
  { label: 'mixed-headings', command: 'heading', before: ['# first😀', '### second'], after: ['## first😀', '## second'], again: ['first😀', 'second'], starts: [2, 3, 0] },
  { label: 'all-headings', command: 'heading', before: ['  ## first😀', '\t## second'], after: ['  first😀', '\tsecond'], again: ['  ## first😀', '\t## second'], starts: [5, 2, 5] },
  { label: 'mixed-lists', command: 'list', before: ['+ first😀', '2) second', '- [x] third'], after: ['- first😀', '- second', '- third'], again: ['first😀', 'second', 'third'], starts: [2, 2, 0] },
  { label: 'all-lists', command: 'list', before: ['* first😀', '\t+ second'], after: ['first😀', '\tsecond'], again: ['- first😀', '\t- second'], starts: [2, 0, 2] },
  { label: 'mixed-tasks', command: 'task', before: ['- first😀', '3. second', '+ [x] third'], after: ['- [ ] first😀', '- [ ] second', '- [ ] third'], again: ['first😀', 'second', 'third'], starts: [2, 6, 0] },
  { label: 'all-tasks', command: 'task', before: ['- [ ] first😀', '2) [x] second', '* [X] third'], after: ['first😀', 'second', 'third'], again: ['- [ ] first😀', '- [ ] second', '- [ ] third'], starts: [6, 0, 6] },
  { label: 'mixed-quotes', command: 'quote', before: ['  > # first😀', '\tsecond'], after: ['  > > # first😀', '\t> second'], again: ['  > # first😀', '\tsecond'], starts: [6, 8, 6] },
  { label: 'nested-quotes', command: 'quote', before: ['> > first😀', '> second'], after: ['> first😀', 'second'], again: ['> > first😀', '> second'], starts: [4, 2, 4] },
]) for (const nextLineStart of [false, true]) {
  const before = 'untouched before\n', after = '\n## untouched after';
  const source = scenario.before.join('\n'), formatted = scenario.after.join('\n'), again = scenario.again.join('\n');
  const endOffset = Number(nextLineStart);
  prefixCases.push({ label: `prefix/${scenario.label}/${nextLineStart ? 'next-line-start' : 'body-end'}`,
    command: scenario.command, source: before + source + after, formatted: before + formatted + after, again: before + again + after,
    selection: [before.length + scenario.starts[0], before.length + source.length + endOffset],
    formattedSelection: [before.length + scenario.starts[1], before.length + formatted.length + endOffset],
    againSelection: [before.length + scenario.starts[2], before.length + again.length + endOffset] });
}
for (const [command, marker] of Object.entries({ heading: '## ', list: '- ', task: '- [ ] ', quote: '> ' })) {
  for (const [source, cursor, indent] of [['before😀after', 0, 0], ['before😀after', 8, 0], ['  before😀after', 10, 2], [' \t', 2, 2]] as const) {
    const formatted = source.slice(0, indent) + marker + source.slice(indent);
    prefixCases.push({ label: `prefix/cursor/${command}/${cursor}/${source.length}`, command, source,
      selection: [cursor, cursor], formatted, formattedSelection: [cursor + marker.length, cursor + marker.length],
      again: source, againSelection: [cursor, cursor] });
  }
}
prefixCases.push({ label: 'prefix/task/empty-checked', command: 'task', source: '- [X]', selection: [5, 5],
  formatted: '', formattedSelection: [0, 0], again: '- [ ] ', againSelection: [6, 6] });

const editorGroups = ['edits', 'wrapping', 'wrapping bold', 'wrapping italic', 'wrapping link', 'heading', 'list', 'task', 'quote', 'history'] as const;
for (const group of editorGroups) test(`generated editor ${group}: counts, content and dirty state stay in sync`, { skip: !existsSync(executablePath), timeout: 30000 }, async () => {
  const built = await build({ stdin: {
    contents: 'export { mountEditor } from "./editor.ts"; export { Text } from "@codemirror/state"; export { EditorView } from "@codemirror/view"; export { isolateHistory } from "@codemirror/commands"; export { syntaxTree } from "@codemirror/language";',
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', globalName: 'CoralClients', platform: 'browser' });
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const longProperties = '---\n' + 'custom: value\n'.repeat(1000) + '---\n';
    const sources = group === 'edits'
      ? [0, 1, 100, 100000].map(length => '中文😀\nordinary text\n'.repeat(Math.ceil(length / 20)).slice(0, length)) : [''];
    if (group === 'edits') sources.push(longProperties + '\nBody');
    for (const original of sources) {
      const length = original.length;
      const context = await browser.newContext({ locale: 'en-US' });
      try {
        await context.route('http://coral.test/**', route => route.fulfill({ json: { html: 'Preview' } }));
        const page = await context.newPage();
        await page.goto('http://coral.test/edit');
        await page.setContent(`<!doctype html><html><head><meta name="editor-style-nonce" content="test-nonce"><style>[hidden]{display:none!important}.cm-editor{height:250px}</style></head><body>
          <button type="submit" form="editor-form">保存</button><form id="editor-form" action="/edit" method="post">
          <input name="title" value="Original"><input name="directory" value="notes"><input name="language" value="en"><input name="source_language" value="zh">
          <input name="uri" value="coral://vault/default/note.md"><input name="version" value="v1"><input id="preview-uri" value="coral://vault/default/note.md"><input id="preview-vault" value="default">
          <section class="writing-surface" data-mode="write"><div class="draft-notice" hidden><span data-draft-message></span><button type="button" data-restore-draft>恢复草稿</button><button type="button" data-discard-draft>丢弃草稿</button></div>
          <div class="writing-toolbar">${['bold', 'italic', 'link', 'code', 'heading', 'list', 'task', 'quote', 'undo', 'redo'].map(command => `<button type="button" data-editor-command="${command}">${command}</button>`).join('')}</div>
          <textarea id="editor" name="content"></textarea><div id="markdown-editor"></div><button type="button" data-focus-editor>专注模式</button>
          <div id="save-status"></div><div id="word-count"></div><div id="save-error" hidden></div></section></form></body></html>`);
        await page.locator('textarea').evaluate((field: HTMLTextAreaElement, value) => { field.defaultValue = value; }, original);
        await page.addScriptTag({ content: built.outputFiles[0].text });
        await page.evaluate(() => (window as unknown as { CoralClients: { mountEditor(): void } }).CoralClients.mountEditor());
        await page.locator('.cm-content').waitFor({ state: 'visible' });
        const result = await page.evaluate(({ original, length, propertiesEnd, formattingCases, prefixCases, wrappingCommands, group }) => {
          const clients = (window as unknown as { CoralClients: {
            Text: typeof import('@codemirror/state').Text;
            isolateHistory: typeof import('@codemirror/commands').isolateHistory;
            syntaxTree: typeof import('@codemirror/language').syntaxTree;
            EditorView: { findFromDOM(element: Element): import('@codemirror/view').EditorView };
          } }).CoralClients;
          const view = clients.EditorView.findFromDOM(document.querySelector('.cm-content')!);
          const failures: string[] = [];
          if (document.querySelector('#save-status')!.textContent !== '实时编辑暂不可用，仍可书写和保存') failures.push('fallback status');
          document.querySelector('[name="title"]')!.dispatchEvent(new Event('input'));
          if (document.querySelector('[name="content"]')) failures.push('mounted content has a second form value');
          if (view.state.selection.main.head !== 0 && view.state.selection.main.head !== propertiesEnd) failures.push('initial cursor inside document properties');
          let expected = original;
          const check = { run(label: string) {
            if (view.state.doc.toString() !== expected) failures.push(label + ': content');
            const submitted = new FormData(document.querySelector<HTMLFormElement>('#editor-form')!);
            if (submitted.getAll('content').length !== 1 || submitted.get('content') !== new URLSearchParams({ content: expected }).get('content')) failures.push(label + ': submitted content');
            const count = `${Array.from(expected).length.toLocaleString()} 字符 · ${expected.split('\n').length} 行`;
            if (document.querySelector('#word-count')!.textContent !== count) failures.push(label + ': count');
            const status = expected === original ? '未修改' : '未保存';
            if (document.querySelector('#save-status')!.textContent !== status) failures.push(label + ': status');
          } };
          check.run('initial');
          if (group === 'edits') {
            const inserts = ['😀', '\ud83d', '\ude00', '\n', '', '中文'];
            for (let step = 0; step < 36; step++) {
              const from = (step * 17 + length) % (expected.length + 1);
              const to = Math.min(expected.length, from + step % 4);
              const insert = inserts[step % inserts.length];
              expected = expected.slice(0, from) + insert + expected.slice(to);
              const stringify = clients.Text.prototype.toString;
              let exports = 0;
              clients.Text.prototype.toString = function() { if (this === view.state.doc) exports++; return stringify.call(this); };
              try { view.dispatch({ changes: { from, to, insert } }); }
              finally { clients.Text.prototype.toString = stringify; }
              if (exports !== 0) failures.push('step ' + step + ': canonical export during input');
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
          } else {
            const formatting = {
              setup(scenario: Pick<FormattingCase, 'source' | 'selection'>, reverse: boolean) {
                const [from, to] = scenario.selection;
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: scenario.source },
                  selection: { anchor: reverse ? to : from, head: reverse ? from : to },
                  annotations: clients.isolateHistory.of('full') });
              },
              command(name: string) {
                document.querySelector<HTMLButtonElement>(`[data-editor-command="${name}"]`)!.click();
              },
              check(label: string, content: string, range?: [number, number], reverse?: boolean) {
                expected = content;
                check.run(label);
                if (view.state.doc.toString() !== content) failures.push(label + ': editor document');
                const selection = view.state.selection.main;
                if (range && (selection.from !== range[0] || selection.to !== range[1])) failures.push(label + ': selection ' + JSON.stringify({ expected: range, actual: [selection.from, selection.to] }));
                if (range && reverse !== undefined) {
                  const anchor = reverse ? range[1] : range[0], head = reverse ? range[0] : range[1];
                  if (selection.anchor !== anchor || selection.head !== head) failures.push(label + ': direction ' + JSON.stringify({ expected: [anchor, head], actual: [selection.anchor, selection.head] }));
                }
              },
              type(insert: string) {
                const { from, to } = view.state.selection.main;
                view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.type' });
              },
              code(label: string, block: NonNullable<FormattingCase['codeBlock']>) {
                let matched = false;
                clients.syntaxTree(view.state).iterate({ enter(node) {
                  if (node.name !== 'FencedCode' || node.from !== block.from || node.to !== block.to) return;
                  const text = node.node.getChild('CodeText');
                  matched = Boolean(text && view.state.sliceDoc(text.from, text.to) === block.text);
                } });
                if (!matched) failures.push(label + ': standalone code block');
              },
            };
            for (const scenario of formattingCases) for (const reverse of [false, true]) {
              const label = `${scenario.label}/${reverse ? 'reverse' : 'forward'}`;
              formatting.setup(scenario, reverse);
              formatting.check(label + '/initial', scenario.source, scenario.selection, reverse);
              if (scenario.existingMarkup) {
                let matched = false;
                clients.syntaxTree(view.state).iterate({ enter(node) {
                  const expected = scenario.existingMarkup!;
                  if (node.name === expected.name && node.from === expected.from && node.to === expected.to) matched = true;
                } });
                if (!matched) failures.push(label + ': parsed existing markup');
                if (document.querySelector(`[data-editor-command="${scenario.command}"]`)!.getAttribute('aria-pressed') !== 'true') {
                  failures.push(label + ': existing format state');
                }
              }
              if (scenario.fencedParent) {
                let matched = false;
                clients.syntaxTree(view.state).iterate({ enter(node) {
                  if (node.name === 'FencedCode' && node.from === 2 && node.node.parent?.name === scenario.fencedParent) matched = true;
                } });
                if (!matched) failures.push(label + ': parsed fence context');
              }
              for (let step = 1; step <= 4; step++) {
                formatting.command(scenario.command);
                formatting.check(label + '/toggle-' + step, step % 2 ? scenario.formatted : scenario.source,
                  step % 2 ? scenario.formattedSelection : scenario.selection, step % 2 ? undefined : reverse);
                if (scenario.existingMarkup && document.querySelector(`[data-editor-command="${scenario.command}"]`)!.getAttribute('aria-pressed') !== String(step % 2 === 0)) {
                  failures.push(label + '/toggle-' + step + ': format state');
                }
                if (scenario.codeBlock && step % 2) formatting.code(label + '/toggle-' + step, scenario.codeBlock);
                if (scenario.emphasis && step % 2) for (const command of ['bold', 'italic']) {
                  if (document.querySelector(`[data-editor-command="${command}"]`)!.getAttribute('aria-pressed') !== 'true') {
                    failures.push(label + '/toggle-' + step + ': ' + command + ' state');
                  }
                }
              }
              formatting.setup(scenario, reverse);
              formatting.command(scenario.command);
              formatting.check(label + '/before-undo', scenario.formatted, scenario.formattedSelection);
              if (scenario.codeBlock) formatting.code(label + '/before-undo', scenario.codeBlock);
              formatting.command('undo');
              formatting.check(label + '/undo', scenario.source, scenario.selection, reverse);
              formatting.command('redo');
              formatting.check(label + '/redo', scenario.formatted);
              if (scenario.codeBlock) formatting.code(label + '/redo', scenario.codeBlock);
            }
            if (group === 'wrapping') for (const reverse of [false, true]) {
              formatting.setup({ source: 'first\n```\nsecond', selection: [0, 16] }, reverse);
              formatting.command('code');
              formatting.check('code/moved/created', '````\nfirst\n```\nsecond\n````', [5, 21]);
              view.dispatch({ selection: { anchor: reverse ? 9 : 6, head: reverse ? 6 : 9 } });
              formatting.command('code');
              formatting.check('code/moved/removed', 'first\n```\nsecond', [1, 4], reverse);
              formatting.command('code');
              formatting.check('code/moved/restored', '````\nfirst\n```\nsecond\n````', [6, 9], reverse);
              formatting.command('undo');
              formatting.check('code/moved/undo', 'first\n```\nsecond', [1, 4], reverse);
              formatting.command('redo');
              formatting.check('code/moved/redo', '````\nfirst\n```\nsecond\n````', [6, 9], reverse);
            }
            for (const scenario of prefixCases) for (const reverse of [false, true]) {
              const label = `${scenario.label}/${reverse ? 'reverse' : 'forward'}`;
              formatting.setup(scenario, reverse);
              formatting.check(label + '/initial', scenario.source, scenario.selection, reverse);
              formatting.command(scenario.command);
              formatting.check(label + '/first', scenario.formatted, scenario.formattedSelection, reverse);
              formatting.command(scenario.command);
              formatting.check(label + '/second', scenario.again, scenario.againSelection, reverse);
              formatting.command('undo');
              formatting.check(label + '/undo-second', scenario.formatted, scenario.formattedSelection, reverse);
              formatting.command('undo');
              formatting.check(label + '/undo-first', scenario.source, scenario.selection, reverse);
              formatting.command('redo');
              formatting.check(label + '/redo-first', scenario.formatted, scenario.formattedSelection, reverse);
              formatting.command('redo');
              formatting.check(label + '/redo-second', scenario.again, scenario.againSelection, reverse);
            }
            if (group === 'history') {
              const originalNow = Date.now, now = Date.now();
              Date.now = () => now;
              try {
                formatting.setup({ source: 'plain', selection: [5, 5] }, false);
                formatting.type('\n');
                formatting.check('history/heading/typed-first', 'plain\n');
                formatting.command('heading');
                formatting.check('history/heading/formatted', 'plain\n## ');
                formatting.type('2');
                formatting.check('history/heading/typed-second', 'plain\n## 2');
                for (const [step, content] of ['plain\n## ', 'plain\n', 'plain'].entries()) {
                  formatting.command('undo'); formatting.check(`history/heading/undo-${step}`, content);
                }
                for (const [step, content] of ['plain\n', 'plain\n## ', 'plain\n## 2'].entries()) {
                  formatting.command('redo'); formatting.check(`history/heading/redo-${step}`, content);
                }
                for (const command of wrappingCommands) {
                  const formatted = command.name === 'code' ? '```\nbase1\n```' : 'base1' + command.before + command.fallback + command.after;
                  const typed = command.name === 'code' ? '```\n2\n```' : 'base1' + command.before + '2' + command.after;
                  formatting.setup({ source: 'base', selection: [4, 4] }, false);
                  formatting.type('1');
                  formatting.check(`history/${command.name}/typed-first`, 'base1');
                  formatting.command(command.name);
                  formatting.check(`history/${command.name}/formatted`, formatted);
                  formatting.type('2');
                  formatting.check(`history/${command.name}/typed-second`, typed);
                  for (const [step, content] of [formatted, 'base1', 'base'].entries()) {
                    formatting.command('undo'); formatting.check(`history/${command.name}/undo-${step}`, content);
                  }
                  for (const [step, content] of ['base1', formatted, typed].entries()) {
                    formatting.command('redo'); formatting.check(`history/${command.name}/redo-${step}`, content);
                  }
                  formatting.setup({ source: 'base', selection: [4, 4] }, false);
                  formatting.type('1');
                  formatting.command(command.name);
                  formatting.command(command.name);
                  formatting.check(`history/${command.name}/cancel`, 'base1', [5, 5]);
                  formatting.type('2');
                  formatting.check(`history/${command.name}/after-cancel`, 'base12');
                  for (const [step, content] of ['base1', formatted, 'base1', 'base'].entries()) {
                    formatting.command('undo'); formatting.check(`history/${command.name}/cancel-undo-${step}`, content);
                  }
                  for (const [step, content] of ['base1', formatted, 'base1', 'base12'].entries()) {
                    formatting.command('redo'); formatting.check(`history/${command.name}/cancel-redo-${step}`, content);
                  }
                }
              } finally { Date.now = originalNow; }
            }
          }
          return failures;
        }, { original, length, propertiesEnd: original.startsWith(longProperties) ? longProperties.length + 1 : 0,
          formattingCases: formattingCases.filter(scenario => scenario.existingMarkup ? group === `wrapping ${scenario.command}` : group === 'wrapping'),
          prefixCases: prefixCases.filter(scenario => scenario.command === group), wrappingCommands, group });
        assert.deepEqual(result, [], `length=${length}`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});
