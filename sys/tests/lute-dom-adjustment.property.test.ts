import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { patchVditorLute } from '../scripts/build-vditor.mjs';

interface LuteEngine {
  Md2VditorIRDOM(value: string): string;
  VditorIRDOM2Md(value: string): string;
  SpinVditorIRDOM(value: string): string;
  Md2VditorDOM(value: string): string;
  VditorDOM2Md(value: string): string;
  SpinVditorDOM(value: string): string;
  SetAutoSpace(value: boolean): void;
  SetFixTermTypo(value: boolean): void;
  SetFootnotes(value: boolean): void;
  SetSanitize(value: boolean): void;
  SetVditorHTMLBlockPreview(value: boolean): void;
}

const source = await readFile(new URL('../vendor/vditor/resources/js/lute/lute.min.js', import.meta.url), 'utf8');

function engine(code: string): LuteEngine {
  const context = createContext({ console, TextDecoder, TextEncoder, setTimeout, clearTimeout });
  runInContext('self = globalThis', context);
  runInContext(code, context);
  const lute = runInContext('Lute.New()', context) as LuteEngine;
  lute.SetAutoSpace(false);
  lute.SetFixTermTypo(false);
  lute.SetFootnotes(true);
  lute.SetSanitize(true);
  lute.SetVditorHTMLBlockPreview(false);
  return lute;
}

const original = engine(source);
const candidate = engine(patchVditorLute(source));

function compareIR(html: string, label: string, transitions = 1) {
  for (let step = 0; step < transitions; step++) {
    assert.equal(candidate.VditorIRDOM2Md(html), original.VditorIRDOM2Md(html), `${label}, IR markdown, step=${step}`);
    const expected = original.SpinVditorIRDOM(html);
    assert.equal(candidate.SpinVditorIRDOM(html), expected, `${label}, IR spin, step=${step}`);
    html = expected;
  }
}

function compareWysiwyg(html: string, label: string, transitions = 1) {
  for (let step = 0; step < transitions; step++) {
    assert.equal(candidate.VditorDOM2Md(html), original.VditorDOM2Md(html), `${label}, WYSIWYG markdown, step=${step}`);
    const expected = original.SpinVditorDOM(html);
    assert.equal(candidate.SpinVditorDOM(html), expected, `${label}, WYSIWYG spin, step=${step}`);
    html = expected;
  }
}

const markers = [
  '<wbr>',
  '<wbr data-v-caret="one">',
  '<wbr data-v-first="" data-v-second="two">',
  '<wbr data-other="kept">',
  '<span data-v-plain="kept">中文😀</span>',
  'plain &amp; text',
];

test('one Lute marker pass matches the original on every small marker forest at several depths', () => {
  let forests = [''];
  for (let length = 0; length <= 3; length++) {
    for (const [index, html] of forests.entries()) {
      for (const wrapped of [html, `<p>${html}</p>`, `<div><blockquote><p>${html}</p></blockquote></div>`, `<ul><li>${html}</li></ul>`]) {
        compareIR(wrapped, `forest length=${length}, index=${index}, input=${wrapped}`);
        compareWysiwyg(wrapped, `forest length=${length}, index=${index}, input=${wrapped}`);
      }
    }
    forests = forests.flatMap(before => markers.map(marker => before + marker));
  }
});

function randomFor(seed: number) {
  let value = seed;
  return (bound: number) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value % bound;
  };
}

function addMarkers(html: string, next: (bound: number) => number) {
  const changed = html.replace(/<(?:p|li|blockquote|span|div|th|td|strong|em|h[1-6])\b[^>]*>/g, tag =>
    tag + (next(3) === 0 ? markers[next(markers.length)] : ''));
  return markers[next(markers.length)] + changed + markers[next(markers.length)];
}

test('real Lute keeps Markdown and repeated spins equal for generated nested notes with markers', () => {
  const blocks = [
    '# Heading 中文😀',
    'Plain text with **bold**, *emphasis*, ~~strike~~ and `literal <wbr data-v-code="keep">`.',
    '> Quote\n>\n> - Outer\n>   - Inner **mark**\n>\n> End.',
    '- First\n  - Nested\n    1. Numbered\n    2. Second\n- Last',
    '- [ ] Open task\n- [x] Done task',
    '| Name | Value |\n| --- | --- |\n| 中文😀 | **bold** |\n| [ref][link] | `code` |',
    'Reference [link][link] and ![picture][picture].',
    'Footnote[^foot] and a second footnote[^second].',
    '```ts title="中文"\nconst text = "<wbr data-v-code=keep>";\n```',
    '$$\nx + y = z\n$$',
    '<section>\n<p>HTML with <wbr data-v-source="keep"> marker source.</p>\n</section>',
  ];
  const definitions = '\n\n[link]: https://example.org/a?q=中文 "A title"\n[picture]: image.png "Picture title"\n[^foot]: Footnote content.\n\n    - Nested footnote item\n[^second]: Second content.\n';
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    const next = randomFor(seed);
    const markdown = Array.from({ length: 3 + next(10) }, () => blocks[next(blocks.length)]).join('\n\n') + definitions;
    const ir = original.Md2VditorIRDOM(markdown);
    assert.equal(candidate.Md2VditorIRDOM(markdown), ir, `seed=${seed}, initial IR`);
    compareIR(addMarkers(ir, next), `seed=${seed}`, 3);
    const wysiwyg = original.Md2VditorDOM(markdown);
    assert.equal(candidate.Md2VditorDOM(markdown), wysiwyg, `seed=${seed}, initial WYSIWYG`);
    compareWysiwyg(addMarkers(wysiwyg, next), `seed=${seed}`, 3);
  }
});

test('a removable first sibling does not hide later markers or nested table and reference content', () => {
  const markdown = '# First\n\n> - Outer\n>   - Inner\n\n| A | B |\n| --- | --- |\n| one | two |\n\n[ref]: https://example.org "Title"\n\nLast [link][ref].';
  for (const first of [markers[1], markers[2], markers[0]]) {
    const ir = first + original.Md2VditorIRDOM(markdown).replace(/<\/p>/g, markers[1] + '</p>') + markers[2];
    compareIR(ir, `first=${first}`, 3);
    const wysiwyg = first + original.Md2VditorDOM(markdown).replace(/<\/p>/g, markers[1] + '</p>') + markers[2];
    compareWysiwyg(wysiwyg, `first=${first}`, 3);
  }
});

test('list adjustment matches the original through table cells, wrappers and HTML parser repairs', () => {
  const items = [
    '',
    '<li>中文😀 &amp; text<wbr data-v-caret="one"></li>',
    '<li><p>First <strong>bold</strong></p><p>Second<br>line</p></li>',
    '<li>Outer<ul><li>Inner<ol><li>Deep</li></ol></li></ul></li>',
    '<li>One</li><li>Two <code>code</code></li>',
  ];
  for (const tag of ['ul', 'ol', 'UL', 'oL']) {
    for (const item of items) {
      const list = `<${tag}>${item}</${tag}>`;
      for (const depth of [0, 1, 8, 32]) {
        const wrapped = '<div>'.repeat(depth) + list + '</div>'.repeat(depth);
        const inputs = [
          wrapped,
          `<blockquote>${wrapped}</blockquote>`,
          `<table><tr><td>${wrapped}</td><th>${wrapped}</th></tr></table>`,
          `<TABLE><TR><TH>${wrapped}</TH></TR><TR><TD>${wrapped}</TD></TR></TABLE>`,
          `<table><tbody><tr><td>${wrapped}${list}</td></tr></tbody></table>${list}`,
          `<ul><li><table><tr><td>${wrapped}</td></tr></table></li></ul>`,
          `<table><tr><td>${wrapped}<td>${list}`,
          `<p>Before<table><tr><td><!-- cell -->${wrapped}</table>After</p>`,
          `<table><tr><td><noscript>${wrapped}</noscript></td></tr></table>`,
        ];
        for (const [index, html] of inputs.entries()) {
          const label = `tag=${tag}, item=${item}, depth=${depth}, repair=${index}, input=${html}`;
          compareIR(html, label, 2);
          compareWysiwyg(html, label, 2);
        }
      }
    }
  }
});
