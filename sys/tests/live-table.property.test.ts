import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const executablePath = process.env.CORAL_BROWSER_EXECUTABLE
  ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : chromium.executablePath());

interface TableCell {
  row: number;
  column: number;
  from: number;
  to: number;
  value: string;
}

interface TableCase {
  label: string;
  input: string;
  source: string;
  from: number;
  to: number;
  columns: number;
  rows: number;
  cells: TableCell[];
}

interface TableResult { edits: number; navigation: number; responses: number; layouts: number; fallbacks: number }
interface TableProbe {
  run(sample: TableCase): Promise<TableResult>;
  fallback(source: string): Promise<number>;
}

declare global { interface Window { coralLiveTables: TableProbe } }

function tableCase(seed: number): TableCase {
  const columns = 2 + seed % 3, rows = 2 + Math.floor(seed / 3) % 3;
  const atoms = ['普通**重点**内容', '中文😀', 'e\u0301', '👩‍💻', '', '[link](target.md "$1 [[title]] *")', '`code`', '**bold**', '`$literal [[x]] *`', '\u00a0留\u00a0'];
  const paddings = [[' ', ' '], ['', ''], ['\t', '  '], ['  ', '\t']];
  const [left, right] = paddings[Math.floor(seed / 9) % paddings.length];
  let source = '---\ntitle: "Table 中文😀 ' + seed + '"\n---\nBefore e\u0301\n\n';
  const from = source.length, cells: TableCell[] = [];
  for (let row = 0; row < rows; row++) {
    source += '|';
    for (let column = 0; column < columns; column++) {
      const value = row === 0 ? 'Header ' + column + ' 😀' : atoms[(seed + row * 5 + column * 3) % atoms.length];
      source += left;
      const start = source.length;
      source += value;
      const end = source.length;
      source += right;
      cells.push({ row, column, from: value ? start : source.length, to: value ? end : source.length, value });
      source += '|';
    }
    if (row === 0) source += '\n|' + ' --- |'.repeat(columns);
    if (row + 1 < rows) source += '\n';
  }
  const to = source.length;
  source += '\n\nAfter 中文🙂';
  return { label: 'seed=' + seed, input: seed % 2 ? source.replaceAll('\n', '\r\n') : source,
    source, from, to, columns, rows, cells };
}

const cases = Array.from({ length: 36 }, (_, seed) => tableCase(seed));
const fallbacks = [
  '| H1 | H2 |\n| --- | --- |\n| [[Target|中文]] | tail |',
  '| H1 | H2 | H3 |\n| --- | --- | --- |\n| [[Target|中文]] | tail |',
  '| H1 | H2 | H3 |\n| --- | --- | --- |\n| ![[pixel.png|200]] | tail |',
  ...[
    '[[Target]]', '![[pixel.png]]', '![Pixel](assets/pixel.png)', '$x^2$',
    '<strong>HTML</strong>', '<!-- comment -->', '<?process value?>',
    '<https://example.com>', '<me@example.com>', '&amp;', 'a\\|b', '`a\\|b`', '\\*literal\\*',
    '[label][ref]', '[ref][]', '[ref]',
    '这里是**“重点”**内容', '**参考答案：**不能。', '这里是*“重点”*内容', 'literal *',
  ].map(value => '| H1 | H2 |\n| --- | --- |\n| ' + value + ' | tail |\n\n[ref]: target.md'),
  '| H1 | H2 |\n| --- | --- |\n| a |',
  '| H1 | H2 |\n| --- | --- |\n| a | b | extra |',
  '| H1 | H2 |\n| --- | --- |\n| `a|b` | tail |',
  '> | H1 | H2 |\n> | --- | --- |\n> | 中文😀 | b |',
  '- | H1 | H2 |\n  | --- | --- |\n  | a | b |',
];

test('generated live tables retain exact source, native cells, history and keyboard navigation', {
  skip: !existsSync(executablePath), timeout: 30000,
}, async () => {
  const built = await build({ stdin: {
    contents: String.raw`
      import { EditorSelection, EditorState } from '@codemirror/state';
      import { EditorView, keymap } from '@codemirror/view';
      import { defaultKeymap, history, historyKeymap, undo, redo } from '@codemirror/commands';
      import { forceParsing } from '@codemirror/language';
      import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
      import { yamlFrontmatter } from '@codemirror/lang-yaml';
      import { search, SearchQuery, setSearchQuery, openSearchPanel, closeSearchPanel } from '@codemirror/search';
      import { liveMarkdown, setLiveBlocks, setLiveMode } from './live-markdown.ts';

      function require(condition, label) {
        if (!condition) throw new Error(label);
      }

      async function mount(source) {
        const host = document.createElement('div');
        host.className = 'writing-surface';
        host.dataset.mode = 'live';
        document.body.append(host);
        const view = new EditorView({ parent: host, state: EditorState.create({ doc: source, extensions: [
          yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }), liveMarkdown, history(), search(),
          EditorView.lineWrapping, keymap.of([...defaultKeymap, ...historyKeymap]),
        ] }) });
        require(forceParsing(view, view.state.doc.length, 1000), 'complete table fixture parse');
        await Promise.resolve();
        return { view, host };
      }

      function key(view, key, shiftKey = false) {
        const event = new KeyboardEvent('keydown', { key, code: key, shiftKey, bubbles: true, cancelable: true });
        view.contentDOM.dispatchEvent(event);
        return event.defaultPrevented;
      }

      window.coralLiveTables = {
        async run(sample) {
          const { view, host } = await mount(sample.input);
          const totals = { edits: 0, navigation: 0, responses: 0, layouts: 0, fallbacks: 0 };
          const source = () => view.state.doc.toString();
          const sameSource = (expected, label) => require(source() === expected, sample.label + ': ' + label + ': source');
          const cursor = (position, label) => {
            const range = view.state.selection.main;
            require(range.empty && range.head === position, sample.label + ': ' + label + ': cursor ' + range.head + ' != ' + position);
          };
          const layout = (rows = sample.rows) => {
            require(host.querySelectorAll('.cm-live-table-row').length === rows, sample.label + ': row layout');
            require(host.querySelectorAll('.cm-live-table-header').length === 1, sample.label + ': header layout');
            require(!host.querySelector('.cm-live-block[data-live-kind="table"]'), sample.label + ': no whole-table widget');
            const left = [];
            for (let row = 0; row < rows; row++) for (let column = 0; column < sample.columns; column++) {
              const matches = host.querySelectorAll('.cm-live-table-cell[data-table-row="' + row + '"][data-table-column="' + column + '"]');
              require(matches.length === 1, sample.label + ': one cell at ' + row + ',' + column + ': ' + matches.length);
              const bounds = matches[0].getBoundingClientRect();
              require(bounds.width > 0 && bounds.height > 0, sample.label + ': cell has an editing target');
              if (row === 0) left[column] = bounds.left;
              else require(Math.abs(left[column] - bounds.left) < 1, sample.label + ': aligned column ' + column
                + ', row=' + row + ', headerLeft=' + left[column] + ', cellLeft=' + bounds.left);
            }
            totals.layouts++;
          };
          const response = (to, suffix = 0) => {
            const before = source();
            setLiveBlocks(view, [{ from: sample.from, to: to + suffix, kind: 'table',
              html: '<table><tr><th>Delayed preview</th></tr></table>' }]);
            sameSource(before, 'server metadata');
            layout();
            setLiveBlocks(view, []);
            sameSource(before, 'empty server metadata');
            layout();
            totals.responses += 2;
          };
          try {
            sameSource(sample.source, 'initial LF-normalized document');
            layout();
            openSearchPanel(view);
            view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'Header' })) });
            require(host.querySelector('.cm-searchMatch'), sample.label + ': real search matches');
            sameSource(sample.source, 'search preserves source');
            layout();
            view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '' })) });
            closeSearchPanel(view);
            require(!host.querySelector('.cm-searchMatch'), sample.label + ': search cleared');
            layout();
            response(sample.to);
            response(sample.to, 1);
            for (const [index, cell] of sample.cells.entries()) {
              const anchor = index % 2 ? cell.to : cell.from, head = index % 2 ? cell.from : cell.to;
              view.dispatch({ selection: EditorSelection.range(anchor, head) });
              require(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) === cell.value,
                sample.label + ': independently recorded UTF-16 cell ' + index);
              const replacement = '替换😀' + index;
              const expected = sample.source.slice(0, cell.from) + replacement + sample.source.slice(cell.to);
              view.dispatch({ ...view.state.replaceSelection(replacement), userEvent: 'input.type' });
              sameSource(expected, 'replace cell ' + index);
              cursor(cell.from + replacement.length, 'edited cell ' + index);
              layout();
              response(sample.to + replacement.length - cell.value.length);
              setLiveMode(view, false);
              sameSource(expected, 'source mode');
              require(!host.querySelector('.cm-live-table-cell'), sample.label + ': source mode has no table layout');
              setLiveMode(view, true);
              layout();
              require(undo(view), sample.label + ': edit undo exists');
              sameSource(sample.source, 'one edit undo');
              const restored = view.state.selection.main;
              require(restored.anchor === anchor && restored.head === head, sample.label + ': undo selection direction');
              layout();
              require(redo(view), sample.label + ': edit redo exists');
              sameSource(expected, 'one edit redo');
              const redone = view.state.selection.main;
              if (cell.from === cell.to) cursor(cell.from + replacement.length, 'empty cell redo selection');
              else require(redone.anchor === (index % 2 ? cell.from + replacement.length : cell.from)
                && redone.head === (index % 2 ? cell.from : cell.from + replacement.length),
                sample.label + ': redo keeps the replacement selection');
              require(undo(view), sample.label + ': return to fixture');
              sameSource(sample.source, 'fixture restored');
              totals.edits++;
            }
            for (let index = 0; index + 1 < sample.cells.length; index++) {
              view.dispatch({ selection: EditorSelection.cursor(sample.cells[index].from) });
              require(key(view, 'Tab'), sample.label + ': Tab is handled');
              cursor(sample.cells[index + 1].from, 'Tab next cell');
              require(key(view, 'Tab', true), sample.label + ': Shift-Tab is handled');
              cursor(sample.cells[index].from, 'Shift-Tab previous cell');
              sameSource(sample.source, 'navigation preserves source');
              totals.navigation += 2;
            }
            const last = sample.cells[sample.cells.length - 1];
            view.dispatch({ selection: EditorSelection.cursor(last.from) });
            require(key(view, 'Tab'), sample.label + ': last Tab is handled');
            const inserted = '\n|' + '  |'.repeat(sample.columns);
            const appended = sample.source.slice(0, sample.to) + inserted + sample.source.slice(sample.to);
            sameSource(appended, 'last Tab appends only one empty row');
            cursor(sample.to + 4, 'appended first cell');
            layout(sample.rows + 1);
            require(undo(view), sample.label + ': append undo exists');
            sameSource(sample.source, 'one append undo');
            cursor(last.from, 'append undo selection');
            layout();
            require(redo(view), sample.label + ': append redo exists');
            sameSource(appended, 'one append redo');
            cursor(last.from, 'append redo selection');
            layout(sample.rows + 1);
            totals.navigation++;
            return totals;
          } finally { view.destroy(); host.remove(); }
        },
        async fallback(source) {
          const prefix = 'Before fallback\n\n';
          const document = prefix + source + '\n\nAfter fallback';
          const { view, host } = await mount(document);
          try {
            require(view.state.doc.toString() === document, 'fallback preserves source');
            require(!host.querySelector('.cm-live-table-cell,.cm-live-table-row'), 'complex table retains source');
            const end = source.indexOf('\n\n');
            const to = prefix.length + (end < 0 ? source.length : end);
            setLiveBlocks(view, [{ from: prefix.length, to, kind: 'table', html: '<table><tr><td>Complex preview</td></tr></table>' }]);
            require(host.querySelector('.cm-live-block td')?.textContent === 'Complex preview', 'fallback keeps server preview');
            view.dispatch({ selection: EditorSelection.cursor(prefix.length + 2) });
            require(view.state.doc.toString() === document, 'fallback click selection preserves source');
            require(!host.querySelector('.cm-live-table-cell,.cm-live-table-row,.cm-live-block'), 'complex table opens whole source');
            for (const line of document.split('\n')) require(view.contentDOM.textContent.includes(line), 'fallback retains source line ' + line);
            return 1;
          } finally { view.destroy(); host.remove(); }
        },
      };`,
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', platform: 'browser' });
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<!doctype html><body></body>');
    await page.addStyleTag({ content: readFileSync(new URL('../static/coral.css', import.meta.url), 'utf8')
      + '\n.cm-editor { height: 650px; width: 1000px; }' });
    await page.addScriptTag({ content: built.outputFiles[0].text });
    const totals: TableResult = { edits: 0, navigation: 0, responses: 0, layouts: 0, fallbacks: 0 };
    for (const sample of cases) {
      const result = await page.evaluate(sample => window.coralLiveTables.run(sample), sample);
      for (const key of Object.keys(totals) as (keyof TableResult)[]) totals[key] += result[key];
    }
    for (const source of fallbacks) totals.fallbacks += await page.evaluate(source => window.coralLiveTables.fallback(source), source);
    assert.equal(totals.edits, cases.reduce((total, sample) => total + sample.cells.length, 0));
    assert.equal(totals.navigation, cases.reduce((total, sample) => total + 2 * (sample.cells.length - 1) + 1, 0));
    assert.equal(totals.responses, 4 * cases.length + 2 * totals.edits);
    assert.equal(totals.fallbacks, fallbacks.length);
    assert.ok(totals.layouts > totals.edits * 4);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
