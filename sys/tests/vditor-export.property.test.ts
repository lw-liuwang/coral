import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeIRMarkdown } from '../src/vditor-export.js';

test('IR export trims raw boundary whitespace before removing zero-width markers', () => {
  const cases = [
    ['', '\n'],
    [' \t\n', '\n'],
    ['\u200b', '\n'],
    [' \t\n\u200b \t\n', '\n'],
    ['\u200b protected \u200b', ' protected \n'],
    [' \u200b protected \u200b \n', ' protected \n'],
    ['\u200b \t\n\u200b', ' \t\n\n'],
    ['\talpha\n\nbeta \n\t', 'alpha\n\nbeta\n'],
    ['\r\n', '\r\n'],
    ['\u00a0\t\n', '\u00a0\n'],
    ['\uFEFF \n', '\uFEFF\n'],
    ['\u200b中😀\n\u200b', '中😀\n\n'],
    ['\ud83d\u200b\ude00', '😀\n'],
    ['\ud83d', '\ud83d\n'],
    ['\ude00', '\ude00\n'],
  ];
  for (const [source, expected] of cases) assert.equal(finalizeIRMarkdown(source), expected, JSON.stringify(source));
  const protectedSpaces = '\u200b protected \u200b';
  assert.notEqual(finalizeIRMarkdown(protectedSpaces), finalizeIRMarkdown(protectedSpaces.replaceAll('\u200b', '')));
});

test('generated raw contribution edits retain protected spaces, Unicode and nontrim characters', () => {
  const contributions = [
    { raw: '', value: '' },
    { raw: 'a', value: 'a' },
    { raw: '中', value: '中' },
    { raw: '😀', value: '😀' },
    { raw: 'é', value: 'é' },
    { raw: '\ud83d', value: '\ud83d' },
    { raw: '\ude00', value: '\ude00' },
    { raw: '\n', value: '\n' },
    { raw: '\r', value: '\r' },
    { raw: '\t', value: '\t' },
    { raw: ' ', value: ' ' },
    { raw: '\u00a0', value: '\u00a0' },
    { raw: '\uFEFF', value: '\uFEFF' },
    { raw: '\u200b', value: '' },
    { raw: '\u200b \u200b', value: ' ' },
    { raw: '\ud83d\u200b\ude00', value: '😀' },
  ];
  const whitespace = ['', ' ', '\t', '\n', ' \t\n\n'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % bound;
    };
    const parts: typeof contributions = [];
    for (let step = 0; step < 60; step++) {
      const from = next(parts.length + 1);
      const to = from + next(parts.length - from + 1);
      const inserted = Array.from({ length: next(5) }, () => contributions[next(contributions.length)]);
      parts.splice(from, to - from, ...inserted);
      const raw = parts.map(part => part.raw).join('');
      const expected = parts.map(part => part.value).join('');
      const leading = whitespace[next(whitespace.length)];
      const trailing = whitespace[next(whitespace.length)];
      const context = `seed=${seed}, step=${step}`;
      assert.equal(finalizeIRMarkdown(leading + '\u200b' + raw + '\u200b' + trailing), expected + '\n', context);
      assert.equal(finalizeIRMarkdown(leading + 'L' + raw + 'R' + trailing), 'L' + expected + 'R\n', context);
    }
  }
});
