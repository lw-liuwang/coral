import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const executablePath = process.env.CORAL_BROWSER_EXECUTABLE
  ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : chromium.executablePath());

interface Interval { from: number; to: number }
interface Probe {
  query(items: { reveal?: Interval }[], blocks: Interval[], ranges: Interval[]): string;
}
interface TransitionResult { checks: number; frozen: number; multiple: number }
interface TransitionProbe {
  run(seed: number): TransitionResult;
  parse(): Promise<{ checks: number; progressed: boolean }>;
}

declare global { interface Window { coralSelectionProbe: Probe; coralSelectionTransitions: TransitionProbe } }

test('live selection index preserves closed intervals, nested ranges and selection unions', {
  skip: !existsSync(executablePath), timeout: 30000,
}, async () => {
  const built = await build({ stdin: {
    contents: `import { selectionIndex, selectionSignature } from './live-markdown.ts';
      window.coralSelectionProbe = { query(items, blocks, ranges) {
        return selectionSignature({ selection: { ranges } }, selectionIndex(items, blocks));
      } };`,
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', platform: 'browser', plugins: [{
    name: 'private-selection-functions', setup(builder) {
      builder.onLoad({ filter: /[/\\]live-markdown\.ts$/ }, args => ({
        contents: readFileSync(args.path, 'utf8') + '\nexport { selectionIndex, selectionSignature };', loader: 'ts',
      }));
    },
  }] });
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: built.outputFiles[0].text });
    const result = await page.evaluate(() => {
      let queries = 0;
      const oracle = { check(items: { reveal?: Interval }[], blocks: Interval[], ranges: Interval[], label: string) {
        const expected = [...items.map(item => item.reveal), ...blocks]
          .flatMap((interval, id) => interval && ranges.some(range => range.from <= interval.to && range.to >= interval.from) ? [id] : [])
          .join(',');
        const actual = window.coralSelectionProbe.query(items, blocks, ranges);
        if (actual !== expected) throw new Error(`${label}: ${actual} != ${expected}`);
        queries++;
      } };
      for (let seed = 0; seed < 256; seed++) {
        let random = seed + 1;
        const randomizer = { next(limit: number) {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          return random % limit;
        }, interval() {
          const from = randomizer.next(1024);
          return { from, to: from + randomizer.next(1025 - from) };
        } };
        const items = Array.from({ length: seed % 128 }, () => randomizer.next(5) ? { reveal: randomizer.interval() } : {});
        const blocks = Array.from({ length: seed % 17 }, randomizer.interval);
        for (const ranges of [[], [{ from: 0, to: 0 }], [{ from: 1024, to: 1024 }], [{ from: 0, to: 1024 }],
          [randomizer.interval()], [randomizer.interval(), randomizer.interval()],
          [randomizer.interval(), randomizer.interval(), randomizer.interval()]]) {
          oracle.check(items, blocks, ranges, `seed=${seed}`);
        }
        for (const target of [...items.flatMap(item => 'reveal' in item ? [item.reveal!] : []), ...blocks].slice(0, 5)) {
          oracle.check(items, blocks, [{ from: target.from, to: target.from }], `start seed=${seed}`);
          oracle.check(items, blocks, [{ from: target.to, to: target.to }], `end seed=${seed}`);
        }
      }
      const nested = [{ reveal: { from: 0, to: 100000 } }, ...Array.from({ length: 8192 }, (_, index) => ({
        reveal: { from: index * 10 + 2, to: index * 10 + 5 },
      })), { reveal: { from: 0, to: 100000 } }];
      oracle.check(nested, [], [{ from: 99999, to: 99999 }], 'long outer range');
      oracle.check(nested, [{ from: 100000, to: 100000 }], [{ from: 100000, to: 100000 }, { from: 99999, to: 99999 }], 'shared endpoint');
      return { queries };
    });
    assert.ok(result.queries > 4000);
  } finally { await browser.close(); }
});

test('live selection cache follows real editor transitions and composition boundaries', {
  skip: !existsSync(executablePath), timeout: 30000,
}, async () => {
  const built = await build({ stdin: {
    contents: String.raw`
      import { EditorSelection, EditorState, RangeSet } from '@codemirror/state';
      import { EditorView } from '@codemirror/view';
      import { forceParsing, syntaxTree } from '@codemirror/language';
      import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
      import { yamlFrontmatter } from '@codemirror/lang-yaml';
      import { liveMarkdown, setLiveBlocks, setLiveMode, presentation, syntaxPresentation,
        decorations, nativeTables, composition, parsed } from './live-markdown.ts';

      function require(condition, label) {
        if (!condition) throw new Error(label);
      }

      function mount(source, anchor) {
        const host = document.createElement('div');
        document.body.append(host);
        const view = new EditorView({ parent: host, state: EditorState.create({
          doc: source, selection: { anchor }, extensions: [
            yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }),
            EditorState.allowMultipleSelections.of(true), liveMarkdown,
          ],
        }) });
        return { view, host };
      }

      function checkFresh(view, source, label) {
        const state = view.state, value = state.field(presentation);
        require(state.doc.toString() === source, label + ': source');
        require(!value.composing, label + ': composing');
        require(value.tree === syntaxTree(state), label + ': parser tree');
        const items = syntaxPresentation(state);
        const expected = [...items.map(item => item.reveal), ...value.blocks]
          .flatMap((interval, id) => interval && state.selection.ranges.some(range =>
            range.from <= interval.to && range.to >= interval.from) ? [id] : []).join(',');
        require(value.signature === expected, label + ': membership ' + value.signature + ' != ' + expected);
        const fresh = decorations(state, items, value.blocks, nativeTables(state), value.enabled);
        require(RangeSet.eq([value.decorations], [fresh.decorations]), label + ': fresh decorations');
        require(RangeSet.eq([value.tableCells], [fresh.tableCells]), label + ': fresh table cells');
        require(RangeSet.eq([value.tableStructure], [fresh.tableStructure]), label + ': fresh table structure');
      }

      window.coralSelectionTransitions = {
        run(seed) {
          const properties = '---\ntitle: "中文😀 ' + seed + '"\n---\n';
          let source = properties + 'Start\n\n**bold *nested* 😀**\n\n- [ ] task\n\n'
            + '| Name | Value |\n| --- | --- |\n| cell | two | extra |\n\nEnd\n\n'
            + '| Left | Right |\n| --- | --- |\n| Live 中文 | end |\n';
          const { view, host } = mount(source, properties.length);
          let checks = 0, frozen = 0, multiple = 0, random = seed + 1;
          const next = limit => {
            random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
            return (random >>> 8) % limit;
          };
          const check = (label, previous, changes) => {
            label = 'seed=' + seed + ' ' + checks + ' ' + label;
            const value = view.state.field(presentation);
            require(view.state.doc.toString() === source, label + ': source');
            if (value.composing) {
              require(previous && value.items === previous.items && value.tables === previous.tables && value.index === previous.index
                && value.signature === previous.signature && value.tree === previous.tree, label + ': frozen index');
              const expected = changes ? previous.decorations.map(changes) : previous.decorations;
              require(RangeSet.eq([value.decorations], [expected]), label + ': mapped composition decorations');
              const expectedCells = changes ? previous.tableCells.map(changes) : previous.tableCells;
              require(RangeSet.eq([value.tableCells], [expectedCells]), label + ': mapped composition cells');
              const expectedStructure = changes ? previous.tableStructure.map(changes) : previous.tableStructure;
              require(RangeSet.eq([value.tableStructure], [expectedStructure]), label + ': mapped composition structure');
              frozen++;
            } else checkFresh(view, source, label);
            if (view.state.selection.ranges.length > 1) multiple++;
            checks++;
          };
          const apply = (label, spec) => {
            const previous = view.state.field(presentation), transaction = view.state.update(spec);
            view.dispatch(transaction);
            if (!transaction.docChanged && !transaction.effects.length) {
              require(view.state.field(presentation).tableLayout === previous.tableLayout,
                label + ': selection reuses table layout');
            }
            check(label, previous, transaction.changes);
          };
          const select = (label, positions) => apply(label, {
            selection: EditorSelection.create(positions.map(position => EditorSelection.cursor(position))),
          });
          const insert = (label, position, text) => {
            source = source.slice(0, position) + text + source.slice(position);
            apply(label, { changes: { from: position, insert: text } });
          };
          const blocks = (label, empty = false) => {
            const previous = view.state.field(presentation), from = source.indexOf('| Name | Value |');
            setLiveBlocks(view, empty ? [] : [{ from, to: source.indexOf('\n\n', from), kind: 'table',
              html: '<table><tbody><tr><td>' + label + '</td></tr></tbody></table>' }]);
            check('rendered ' + label, previous);
          };
          const mode = enabled => {
            const previous = view.state.field(presentation);
            setLiveMode(view, enabled);
            check('mode=' + enabled, previous);
          };
          const count = selector => view.dom.querySelectorAll(selector).length;
          const strongText = () => view.dom.querySelector('.cm-live-strong')?.textContent;
          try {
            require(forceParsing(view, source.length, 1000), 'seed=' + seed + ': complete fixture parse');
            view.dispatch({ effects: parsed.of(null) });
            check('create');
            require(count('.cm-live-properties') === 1 && strongText() === 'bold nested 😀'
              && count('.cm-live-task') === 1 && count('.cm-live-table-cell') === 4, 'seed=' + seed + ': initial DOM');
            blocks('rendered');
            const table = view.dom.querySelector('.cm-live-block');
            require(table?.querySelector('td')?.textContent === 'rendered', 'seed=' + seed + ': rendered DOM');
            select('stable body cursor', [properties.length + 1]);
            select('stable body cursor back', [properties.length + 2]);
            require(view.dom.querySelector('.cm-live-block') === table, 'seed=' + seed + ': stable widget DOM');
            for (const position of [0, properties.length - 1]) {
              select('frontmatter source endpoint', [position]);
              require(count('.cm-live-properties') === 0 && view.contentDOM.textContent.includes('title:'),
                'seed=' + seed + ': revealed properties DOM');
            }
            select('frontmatter body boundary', [properties.length]);
            require(count('.cm-live-properties') === 1, 'seed=' + seed + ': compact body boundary');
            select('multi-selection closed endpoints', [properties.length, source.indexOf('**bold'),
              view.state.field(presentation).blocks[0].to]);
            require(view.state.selection.ranges.length === 3 && count('.cm-live-block') === 0
              && strongText() === '**bold nested 😀**', 'seed=' + seed + ': selection union DOM');
            select('body before prefix edit', [properties.length]);
            insert('prefix edit maps blocks', properties.length, '前😀');
            require(!view.state.field(presentation).blocks[0].pending && count('.cm-live-block') === 1,
              'seed=' + seed + ': untouched mapped block');
            select('mapped table endpoint', [view.state.field(presentation).blocks[0].to]);
            require(count('.cm-live-block') === 0, 'seed=' + seed + ': mapped closed endpoint');
            select('body before table edit', [properties.length]);
            insert('table edit marks pending', source.indexOf('cell'), '新');
            require(view.state.field(presentation).blocks[0].pending && count('.cm-live-block') === 0,
              'seed=' + seed + ': pending block DOM');
            blocks('fresh');
            require(view.dom.querySelector('.cm-live-block td')?.textContent === 'fresh',
              'seed=' + seed + ': fresh rendered DOM');
            apply('parsed refresh', { effects: parsed.of(null) });
            mode(false);
            require(count('.cm-live-properties,.cm-live-strong,.cm-live-block') === 0,
              'seed=' + seed + ': source mode DOM');
            mode(true);
            require(count('.cm-live-properties') === 1 && count('.cm-live-block') === 1
              && strongText() === 'bold nested 😀', 'seed=' + seed + ': live mode DOM');
            apply('composition start', { effects: composition.of(true) });
            select('composition selection', [source.indexOf('**bold')]);
            apply('composition parsed', { effects: parsed.of(null) });
            insert('composition table edit', source.indexOf('cell'), '中😀');
            insert('composition native cell edit', source.indexOf('Live 中文'), '输入😀');
            blocks('composition response');
            mode(false);
            require(count('.cm-live-block') === 1 && strongText() === 'bold nested 😀',
              'seed=' + seed + ': composition keeps mapped DOM');
            apply('composition end', { effects: composition.of(false) });
            require(count('.cm-live-properties,.cm-live-strong,.cm-live-block') === 0,
              'seed=' + seed + ': composition applies source mode');
            mode(true);
            select('body after composition', [properties.length]);
            require(view.dom.querySelector('.cm-live-block td')?.textContent === 'composition response',
              'seed=' + seed + ': composition applies rendered response');

            for (let step = 0; step < 40; step++) {
              const operation = next(10), label = 'generated step=' + step;
              if (operation === 0) {
                const value = view.state.field(presentation);
                const endpoints = [0, properties.length - 1, properties.length, source.length,
                  ...syntaxPresentation(view.state).flatMap(item => item.reveal ? [item.reveal.from, item.reveal.to] : []),
                  ...value.blocks.flatMap(block => [block.from, block.to])];
                select(label + ' endpoint', [endpoints[next(endpoints.length)]]);
              } else if (operation === 1) select(label + ' multi-selection', [0, source.length]);
              else if (operation === 2) insert(label + ' prefix edit', source.indexOf('Start') + 5, next(2) ? '文' : '😀');
              else if (operation === 3) insert(label + ' block edit', source.indexOf('cell'), '字');
              else if (operation === 4) blocks('response-' + seed + '-' + step, next(3) === 0);
              else if (operation === 5) mode(next(2) === 1);
              else if (operation === 6) apply(label + ' parsed', { effects: parsed.of(null) });
              else if (operation === 7) apply(label + ' composition', {
                effects: composition.of(!view.state.field(presentation).composing),
              });
              else if (operation === 8) apply(label + ' range', { selection: {
                anchor: properties.length, head: source.indexOf('**bold') + 2,
              } });
              else apply(label + ' no-op', {});
            }
            apply('final composition end', { effects: composition.of(false) });
            mode(true);
            select('final body boundary', [properties.length]);
            blocks('final');
            require(count('.cm-live-properties') === 1 && strongText() === 'bold nested 😀'
              && view.dom.querySelector('.cm-live-block td')?.textContent === 'final',
              'seed=' + seed + ': final DOM');
            blocks('empty', true);
            require(count('.cm-live-block') === 0, 'seed=' + seed + ': empty rendered response DOM');
            return { checks, frozen, multiple };
          } finally { view.destroy(); host.remove(); }
        },
        async parse() {
          const source = 'Start\n\n' + Array.from({ length: 600 }, (_, index) =>
            'Paragraph ' + index + ' **bold ' + index + '**').join('\n\n') + '\n\n**last**';
          const { view, host } = mount(source, 0);
          try {
            const before = view.state.field(presentation).tree;
            require(forceParsing(view, source.length, 1000), 'parser: complete parse');
            await Promise.resolve();
            checkFresh(view, source, 'parser plugin refresh');
            const value = view.state.field(presentation), last = source.lastIndexOf('**last**');
            require(value.items.some(item => item.reveal?.from === last && item.reveal.to === source.length),
              'parser: final strong reveal');
            view.dispatch({ selection: EditorSelection.create([
              EditorSelection.cursor(0), EditorSelection.cursor(last), EditorSelection.cursor(source.length),
            ]) });
            checkFresh(view, source, 'parser final multi-selection');
            return { checks: 2, progressed: before !== value.tree };
          } finally { view.destroy(); host.remove(); }
        },
      };`,
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', platform: 'browser', plugins: [{
    name: 'private-selection-transitions', setup(builder) {
      builder.onLoad({ filter: /[/\\]live-markdown\.ts$/ }, args => ({
        contents: readFileSync(args.path, 'utf8')
          + '\nexport { presentation, syntaxPresentation, decorations, nativeTables, composition, parsed };', loader: 'ts',
      }));
    },
  }] });
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body></body>');
    await page.addStyleTag({ content: '.cm-editor { height: 700px; width: 900px; }' });
    await page.addScriptTag({ content: built.outputFiles[0].text });
    const result = await page.evaluate(async () => {
      const totals = { checks: 0, frozen: 0, multiple: 0 };
      for (let seed = 0; seed < 32; seed++) {
        const result = window.coralSelectionTransitions.run(seed);
        for (const key of ['checks', 'frozen', 'multiple'] as const) totals[key] += result[key];
      }
      return { ...totals, parser: await window.coralSelectionTransitions.parse() };
    });
    assert.ok(result.checks > 2000);
    assert.ok(result.frozen >= 32 * 6);
    assert.ok(result.multiple >= 32);
    assert.equal(result.parser.checks, 2);
    assert.equal(result.parser.progressed, true);
  } finally { await browser.close(); }
});
