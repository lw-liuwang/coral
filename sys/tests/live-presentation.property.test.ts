import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const executablePath = process.env.CORAL_BROWSER_EXECUTABLE
  ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : chromium.executablePath());

interface PresentationResult {
  checks: number;
  histories: number;
  compositions: number;
  shared: number;
  shifted: number;
  partial: number;
}

declare global {
  interface Window {
    coralPresentationProperties: {
      run(seed: number): Promise<PresentationResult>;
      reuse(): Promise<PresentationResult>;
      partial(): Promise<PresentationResult>;
      known(): Promise<PresentationResult>;
    };
  }
}

test('generated live presentation analysis matches full recomputation through syntax and history changes', {
  skip: !existsSync(executablePath), timeout: 90000,
}, async () => {
  const built = await build({ stdin: {
    contents: String.raw`
      import { EditorSelection, EditorState, RangeSet } from '@codemirror/state';
      import { EditorView, WidgetType } from '@codemirror/view';
      import { history, isolateHistory, undo, redo } from '@codemirror/commands';
      import { forceParsing, LanguageSupport, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
      import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
      import { yamlFrontmatter } from '@codemirror/lang-yaml';
      import { liveMarkdown, setLiveBlocks, setLiveMode, presentation, syntaxPresentation,
        nativeTables, tablePresentation, decorations, composition, parsed } from './live-markdown.ts';

      function require(condition, label) {
        if (!condition) throw new Error(label);
      }
      function semantic(value) {
        if (Array.isArray(value)) return value.map(semantic);
        if (!value || typeof value !== 'object') return value;
        const result = value instanceof WidgetType ? { widget: value.constructor.name } : {};
        for (const key of Object.keys(value).sort()) {
          if (typeof value[key] !== 'function') result[key] = semantic(value[key]);
        }
        return result;
      }
      function same(actual, expected, label) {
        const left = JSON.stringify(semantic(actual)), right = JSON.stringify(semantic(expected));
        require(left === right, label + ': ' + left.slice(0, 1200) + ' != ' + right.slice(0, 1200));
      }
      function rangeSummary(from, to, value) {
        return { from, to, type: value.constructor.name, startSide: value.startSide,
          endSide: value.endSide, point: value.point, spec: semantic(value.spec) };
      }
      function setSummary(set) {
        const ranges = [];
        for (let cursor = set.iter(); cursor.value; cursor.next()) ranges.push(rangeSummary(cursor.from, cursor.to, cursor.value));
        return ranges;
      }
      function itemSummary(items) {
        return items.map(item => ({ range: rangeSummary(item.range.from, item.range.to, item.range.value), reveal: item.reveal }));
      }
      function totals() {
        return { checks: 0, histories: 0, compositions: 0, shared: 0, shifted: 0, partial: 0 };
      }
      function mount(source, completeParsing = false) {
        let language = yamlFrontmatter({ content: markdown({ base: markdownLanguage }) });
        if (completeParsing) {
          language = new LanguageSupport(language.language.configure({ wrap: inner => ({
            advance() {
              let tree;
              while (!(tree = inner.advance())) {}
              return tree;
            },
            get parsedPos() { return inner.parsedPos; },
            get stoppedAt() { return inner.stoppedAt; },
            stopAt(position) { inner.stopAt(position); },
          }) }), language.support);
        }
        const host = document.createElement('div');
        host.className = 'writing-surface';
        host.dataset.mode = 'live';
        document.body.append(host);
        const view = new EditorView({ parent: host, state: EditorState.create({
          doc: source, selection: { anchor: source.length }, extensions: [
            language, liveMarkdown, history(),
            EditorState.allowMultipleSelections.of(true), EditorView.lineWrapping,
          ],
        }) });
        return { view, host };
      }
      function checkFresh(view, source, label, result) {
        const state = view.state, value = state.field(presentation);
        require(state.doc.toString() === source, label + ': exact source');
        require(!value.composing, label + ': composition ended');
        require(value.tree === syntaxTree(state), label + ': current parse tree');
        const items = syntaxPresentation(state), tables = nativeTables(state), layout = tablePresentation(tables);
        same(itemSummary(value.items), itemSummary(items), label + ': inline ranges, widgets and reveal intervals');
        same(value.tables, tables, label + ': native table data');
        for (const key of ['cells', 'structure']) {
          same(setSummary(value.tableLayout[key]), setSummary(layout[key]), label + ': table layout ' + key);
          require(RangeSet.eq([value.tableLayout[key]], [layout[key]]), label + ': equivalent table layout ' + key);
        }
        const fresh = decorations(state, items, value.blocks, tables, value.enabled, layout);
        for (const key of ['decorations', 'tableCells', 'tableStructure']) {
          same(setSummary(value[key]), setSummary(fresh[key]), label + ': output ' + key);
          require(RangeSet.eq([value[key]], [fresh[key]]), label + ': equivalent output ' + key);
        }
        const signature = [...items.map(item => item.reveal), ...value.blocks].flatMap((interval, index) =>
          interval && state.selection.ranges.some(range => range.from <= interval.to && range.to >= interval.from) ? [index] : []).join(',');
        require(value.signature === signature, label + ': reveal selection membership');
        result.checks++;
      }
      async function settle(view, source, label, result) {
        require(forceParsing(view, source.length, 1000), label + ': full parse available');
        await Promise.resolve();
        view.dispatch({ effects: parsed.of(null) });
        checkFresh(view, source, label, result);
      }
      function patch(source, changes) {
        for (const change of [...changes].sort((left, right) => right.from - left.from)) {
          source = source.slice(0, change.from) + change.insert + source.slice(change.to ?? change.from);
        }
        return source;
      }
      function fixture(seed) {
        const tick = String.fromCharCode(96), fence = tick.repeat(3);
        const cases = [
          { name: 'opening fence', source: '# Heading\n\n**bold**\n\nTail marker', change: source => [{ from: 0, insert: fence + '\n' }] },
          { name: 'closing fence removed', source: fence + '\ncode\n' + fence + '\n\n# Heading\n\nTail marker',
            change: source => [{ from: source.indexOf(fence, 3), to: source.indexOf(fence, 3) + 3, insert: '' }] },
          { name: 'list context', source: '- item\n\n  | H | V |\n  | --- | --- |\n  | a | b |\n\nTail marker',
            change: source => [{ from: 0, to: 2, insert: '' }] },
          { name: 'quote context', source: '> **quoted**\n> tail\n\nTail marker', change: source => [
            { from: 0, to: 2, insert: '' }, { from: source.indexOf('> tail'), to: source.indexOf('> tail') + 2, insert: '' }] },
          { name: 'frontmatter close', source: '---\ntitle: keep\ncustom: value\n---\n# Heading\n\nTail marker',
            change: source => [{ from: source.indexOf('\n---\n') + 1, to: source.indexOf('\n---\n') + 4, insert: '--' }] },
          { name: 'setext boundary', source: 'Title\n---\n\nTail marker', change: source => [{ from: 6, to: 9, insert: '--' }] },
          { name: 'duplicate blocks', source: Array.from({ length: 18 }, () => '**same** with [link](https://example.com)').join('\n\n') + '\n\nTail marker',
            change: source => [{ from: source.lastIndexOf('same'), to: source.lastIndexOf('same') + 4, insert: 'other' }] },
          { name: 'indentation prefix', source: '  # Heading\n\n[label](https://example.com)\n\nTail marker',
            change: source => [{ from: 0, to: 2, insert: '    ' }] },
          { name: 'link preceding character', source: '[label](https://example.com)\n\nTail marker', change: source => [{ from: 0, insert: '[' }] },
          { name: 'table width', source: '| H | V |\n| --- | --- |\n| short | b |\n\nTail marker',
            change: source => [{ from: source.indexOf('short'), to: source.indexOf('short') + 5, insert: 'a'.repeat(40) }] },
          { name: 'rich table fallback', source: '| H | V |\n| --- | --- |\n| plain | b |\n\nTail marker',
            change: source => [{ from: source.indexOf('plain'), to: source.indexOf('plain') + 5, insert: '[[wiki]]' }] },
          { name: 'empty line merge', source: '**open\n\nclose**\n\nTail marker',
            change: source => [{ from: source.indexOf('\n\n'), to: source.indexOf('\n\n') + 1, insert: '' }] },
          { name: 'reference definition', source: '[go][id]\n\n[id]: https://old.example\n\nTail marker',
            change: source => [{ from: source.indexOf('old.example'), to: source.indexOf('old.example') + 11, insert: 'new.example' }] },
        ];
        const selected = cases[seed % cases.length];
        const atoms = seed % 2 ? '中文😀 e\u0301' : 'plain 👩‍💻';
        const suffix = Array.from({ length: 8 }, (_, index) => '\n\nstable-' + seed + '-' + index + ' **keep** ' + atoms
          + ' with [link](https://example.com) and ' + 'padding '.repeat(12)).join('');
        return { ...selected, source: selected.source + suffix };
      }
      window.coralPresentationProperties = {
        async run(seed) {
          const sample = fixture(seed), initial = sample.source;
          let source = initial;
          const { view, host } = mount(source), result = totals();
          const label = text => 'seed=' + seed + ' ' + sample.name + ' ' + text;
          const apply = async (name, changes) => {
            source = patch(source, changes);
            view.dispatch({ changes, annotations: isolateHistory.of('full'), userEvent: 'input' });
            checkFresh(view, source, label(name + ' immediate'), result);
            await settle(view, source, label(name + ' parsed'), result);
          };
          const roundTrip = async (name, changes) => {
            const before = source;
            await apply(name, changes);
            const after = source;
            require(undo(view), label(name + ': undo exists'));
            source = before;
            checkFresh(view, source, label(name + ' undo immediate'), result);
            await settle(view, source, label(name + ' undo parsed'), result);
            require(redo(view), label(name + ': redo exists'));
            source = after;
            checkFresh(view, source, label(name + ' redo immediate'), result);
            await settle(view, source, label(name + ' redo parsed'), result);
            result.histories += 2;
          };
          try {
            await settle(view, source, label('initial'), result);
            await roundTrip('syntax mutation', sample.change(source));
            const position = source.indexOf('stable-' + seed + '-0') + 7;
            await roundTrip('multiple disjoint changes', [{ from: position, insert: '中😀' }, { from: source.length, insert: '\n\nlast' }]);
            const inserts = ['*', '\n\n', '> ', '|', '[', String.fromCharCode(96), '文😀', '  '];
            for (let step = 0; step < 4; step++) {
              const marker = 'stable-' + seed + '-' + (step + 1);
              const from = source.indexOf(marker) + marker.length;
              await roundTrip('generated edit=' + step, [{ from, insert: inserts[(seed + step) % inserts.length] }]);
            }
            view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(source.length)]) });
            checkFresh(view, source, label('closed endpoint selection'), result);
            const previous = view.state.field(presentation);
            view.dispatch({ effects: composition.of(true) });
            require(view.state.field(presentation).cache === undefined, label('composition drops cache'));
            for (const text of ['输入', '😀']) {
              const frozen = view.state.field(presentation);
              const transaction = view.state.update({ changes: { from: source.length, insert: text }, userEvent: 'input' });
              source += text;
              view.dispatch(transaction);
              const value = view.state.field(presentation);
              require(view.state.doc.toString() === source, label('composition exact source'));
              require(value.items === previous.items && value.tables === previous.tables && value.index === previous.index,
                label('composition retains analysis'));
              for (const key of ['decorations', 'tableCells', 'tableStructure']) {
                const mapped = frozen[key].map(transaction.changes);
                same(setSummary(value[key]), setSummary(mapped), label('composition mapped ' + key));
                require(RangeSet.eq([value[key]], [mapped]), label('composition equivalent ' + key));
              }
              result.compositions++;
            }
            view.dispatch({ effects: parsed.of(null) });
            require(view.state.field(presentation).cache === undefined, label('composition refresh stays uncached'));
            view.dispatch({ effects: composition.of(false) });
            checkFresh(view, source, label('composition end immediate'), result);
            await settle(view, source, label('composition end parsed'), result);
            setLiveMode(view, false);
            await apply('source mode edit', [{ from: source.length, insert: ' source' }]);
            require(!host.querySelector('.cm-live-strong,.cm-live-properties,.cm-live-table-row'), label('source mode DOM'));
            setLiveMode(view, true);
            checkFresh(view, source, label('live mode resumed'), result);
            require(view.contentDOM.textContent.includes('source'), label('visible tail text'));
            return result;
          } finally { view.destroy(); host.remove(); }
        },
        async reuse() {
          const result = totals();
          let source = Array.from({ length: 24 }, (_, index) => '# Stable ' + index + '\n\n**keep ' + index + '** '
            + 'padding '.repeat(24)).join('\n\n') + '\n\n| H | V |\n| --- | --- |\n| plain | b |\n\nTail marker';
          const { view, host } = mount(source, true);
          try {
            await settle(view, source, 'reuse initial', result);
            const before = view.state.field(presentation);
            const from = source.indexOf('Tail marker');
            source = source.slice(0, from) + 'Tail change';
            view.dispatch({ changes: { from, to: from + 11, insert: 'Tail change' } });
            require(syntaxTreeAvailable(view.state), 'reuse tail replacement has a complete parse');
            checkFresh(view, source, 'reuse tail replacement', result);
            const after = view.state.field(presentation);
            require(before.cache && after.cache, 'reuse complete block cache exists');
            require(before.tables.length === 1 && after.tables[0] === before.tables[0], 'tail edit retains unchanged table data');
            require(after.tableLayout === before.tableLayout, 'tail edit retains unchanged table decorations');
            result.shared = after.cache.filter(block => before.cache.includes(block) && block.items.length).length;
            require(result.shared > 0, 'unchanged decorated block objects are actually shared after docChanged');
            const prior = after.cache;
            source = '前😀\n\n' + source;
            view.dispatch({ changes: { from: 0, insert: '前😀\n\n' } });
            require(syntaxTreeAvailable(view.state), 'reuse shifted prefix has a complete parse');
            checkFresh(view, source, 'reuse shifted prefix', result);
            const shiftedValue = view.state.field(presentation);
            require(shiftedValue.tableLayout !== after.tableLayout, 'prefix edit rebuilds shifted table decorations');
            const shifted = shiftedValue.cache;
            require(shifted, 'shifted complete block cache exists');
            result.shifted = shifted.filter(block => block.items.some(item => prior.some(old => old.tree === block.tree
              && old.from !== block.from && old.items.some(previous => previous.range.value === item.range.value)))).length;
            require(result.shifted > 0, 'shifted unchanged blocks retain their decoration values');
            await settle(view, source, 'reuse shifted parse', result);
            return result;
          } finally { view.destroy(); host.remove(); }
        },
        async partial() {
          const result = totals();
          let source = 'Start\n\n' + Array.from({ length: 900 }, (_, index) => 'Paragraph ' + index + ' **bold ' + index + '**').join('\n\n')
            + '\n\n| Last | Value |\n| --- | --- |\n| final | cell |';
          const { view, host } = mount(source);
          try {
            require(!syntaxTreeAvailable(view.state), 'partial fixture starts with incomplete parse');
            require(view.state.field(presentation).cache === undefined, 'partial initial analysis stays uncached');
            checkFresh(view, source, 'partial initial full oracle', result);
            source = 'Prefix\n\n' + source;
            view.dispatch({ changes: { from: 0, insert: 'Prefix\n\n' } });
            checkFresh(view, source, 'partial edit full oracle', result);
            if (!syntaxTreeAvailable(view.state)) {
              require(view.state.field(presentation).cache === undefined, 'partial edit stays uncached');
              result.partial++;
            }
            await settle(view, source, 'partial parser completion', result);
            require(view.state.field(presentation).cache?.length > 0, 'completed parser refresh seeds cache');
            require(view.state.field(presentation).tables.some(table => table.rows[1].cells.length === 2), 'late parsed table exists');
            view.dispatch({ selection: { anchor: source.length }, scrollIntoView: true });
            checkFresh(view, source, 'partial tail selection', result);
            require(view.contentDOM.textContent.includes('final'), 'late table tail is visible in real editor DOM');
            result.partial++;
            return result;
          } finally { view.destroy(); host.remove(); }
        },
        async known() {
          const result = totals();
          let source = '---\ntitle: Known\n---\n# Heading\n\n**Bold**\n\n- [ ] Task\n\n| H | V |\n| --- | --- |\n| short | b |\n\nKnown tail';
          const { view, host } = mount(source);
          try {
            await settle(view, source, 'known initial', result);
            require(host.querySelectorAll('.cm-live-properties').length === 1, 'known compact properties DOM');
            require(host.querySelector('.cm-live-strong')?.textContent === 'Bold', 'known strong text DOM');
            require(host.querySelector('.cm-live-task')?.checked === false, 'known unchecked task DOM');
            require(host.querySelectorAll('.cm-live-table-cell').length === 4, 'known native table cell DOM');
            let from = source.indexOf('short');
            source = source.slice(0, from) + 'a'.repeat(40) + source.slice(from + 5);
            view.dispatch({ changes: { from, to: from + 5, insert: 'a'.repeat(40) } });
            await settle(view, source, 'known table width', result);
            require(view.state.field(presentation).tables[0].columns[0].width === 30, 'known width clamp is 30');
            require(host.querySelector('.cm-live-table-cell[data-table-row="1"][data-table-column="0"]')?.textContent.includes('a'.repeat(40)),
              'known widened cell retains source text in DOM');
            from = source.indexOf('a'.repeat(40));
            source = source.slice(0, from) + '[[wiki]]' + source.slice(from + 40);
            view.dispatch({ changes: { from, to: from + 40, insert: '[[wiki]]' } });
            await settle(view, source, 'known rich fallback', result);
            require(view.state.field(presentation).tables.length === 0 && !host.querySelector('.cm-live-table-row'),
              'known wiki marker rejects native table');
            const body = source.indexOf('Known tail');
            setLiveBlocks(view, [{ from: body, to: source.length, kind: 'paragraph', html: '<p>first response</p>' }]);
            view.dispatch({ selection: { anchor: source.indexOf('# Heading') } });
            checkFresh(view, source, 'known server block', result);
            require(host.querySelector('.cm-live-block')?.textContent.includes('first response'), 'known first server DOM');
            setLiveBlocks(view, [{ from: body, to: source.length, kind: 'paragraph', html: '<p>fresh response</p>' }]);
            checkFresh(view, source, 'known changed server block', result);
            require(host.querySelector('.cm-live-block')?.textContent.includes('fresh response'), 'known server response replaces cached presentation');
            return result;
          } finally { view.destroy(); host.remove(); }
        },
      };`,
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)), loader: 'ts',
  }, bundle: true, write: false, format: 'iife', platform: 'browser', plugins: [{
    name: 'private-presentation-oracle', setup(builder) {
      builder.onLoad({ filter: /[/\\]live-markdown\.ts$/ }, args => ({
        contents: readFileSync(args.path, 'utf8')
          + '\nexport { presentation, syntaxPresentation, nativeTables, tablePresentation, decorations, composition, parsed };',
        loader: 'ts',
      }));
    },
  }] });
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body></body>');
    await page.addStyleTag({ content: '.cm-editor { width: 900px; }' });
    await page.addScriptTag({ content: built.outputFiles[0].text });
    const result = await page.evaluate(async () => {
      const results = [await window.coralPresentationProperties.reuse(), await window.coralPresentationProperties.partial(),
        await window.coralPresentationProperties.known()];
      for (let seed = 0; seed < 26; seed++) results.push(await window.coralPresentationProperties.run(seed));
      return results.reduce((total, value) => {
        for (const key of Object.keys(total) as (keyof PresentationResult)[]) total[key] += value[key];
        return total;
      }, { checks: 0, histories: 0, compositions: 0, shared: 0, shifted: 0, partial: 0 });
    });
    assert.ok(result.checks > 1000);
    assert.equal(result.histories, 26 * 12);
    assert.equal(result.compositions, 26 * 2);
    assert.ok(result.shared > 0);
    assert.ok(result.shifted > 0);
    assert.ok(result.partial > 0);
  } finally { await browser.close(); }
});
