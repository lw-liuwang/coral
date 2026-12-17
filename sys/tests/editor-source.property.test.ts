import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, Text, type ChangeSpec } from '@codemirror/state';
import { normalizeEditorSource, type EditorSourceState } from '../src/editor-source.js';
import { finalizeIRMarkdown } from '../src/vditor-export.js';

const text = (value: string) => Text.of(value.split('\n'));
const filtered = (value: string) => value.replaceAll('\u200b', '');

function initial(source: string) {
  const raw = text(source);
  const value = text(filtered(source));
  const update = normalizeEditorSource(raw, value, ChangeSet.of({ from: 0, insert: value }, 0, '\n'));
  assert.equal(update.state.normalized.toString(), finalizeIRMarkdown(source), JSON.stringify(source));
  assert.equal(update.changes.apply(Text.empty).toString(), finalizeIRMarkdown(source), JSON.stringify(source));
  return { raw, state: update.state };
}

function checkUpdate(before: EditorSourceState, raw: Text, value: Text, changes: ChangeSet, source: string, context: string) {
  const update = normalizeEditorSource(raw, value, changes, before);
  const expected = finalizeIRMarkdown(source);
  assert.equal(update.state.normalized.toString(), expected, context);
  assert.equal(update.changes.apply(before.normalized).toString(), expected, context);
  assert.ok(update.state.projection.apply(value).eq(update.state.normalized), context);
  const inverse = update.changes.invert(before.normalized);
  assert.ok(inverse.apply(update.state.normalized).eq(before.normalized), context);
  assert.ok(inverse.invert(update.state.normalized).apply(before.normalized).eq(update.state.normalized), context);
  if (update.changes.empty) assert.equal(update.state.normalized, before.normalized, context);
  return update.state;
}

test('persistent source normalization keeps trim before zero-width filtering', () => {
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
    ['\u200b中😀\n\u200b', '中😀\n\n'],
    ['\ud83d\u200b\ude00', '😀\n'],
  ];
  for (const [source, expected] of cases) assert.equal(initial(source).state.normalized.toString(), expected, JSON.stringify(source));
  const protectedSpaces = '\u200b protected \u200b';
  assert.notEqual(finalizeIRMarkdown(protectedSpaces), finalizeIRMarkdown(filtered(protectedSpaces)));
});

test('source patches preserve multi-region changes and normalization boundaries', () => {
  const before = ' \tfirst\u200b\n\nlast\u200b \n';
  const { state } = initial(before);
  const after = '\u200b kept \u200b\n\nLAST \n';
  const value = text(filtered(after));
  const changes = ChangeSet.of([
    { from: 0, to: 2, insert: ' kept \n\n' },
    { from: 2, to: 9 },
    { from: 9, to: 13, insert: 'LAST' },
  ], state.filtered.length, '\n');
  assert.equal(changes.apply(state.filtered).toString(), filtered(after));
  checkUpdate(state, text(after), value, changes, after, 'multi-region replacement');
});

test('zero-width edits and protected spaces across units keep normalized identity', () => {
  const units = [' \u200b', ' protected ', '\u200b\n\t '];
  const raw = units.reduce((value, unit) => value.append(text(unit)), Text.empty);
  const value = units.reduce((value, unit) => value.append(text(filtered(unit))), Text.empty);
  const before = normalizeEditorSource(raw, value, ChangeSet.of({ from: 0, insert: value }, 0, '\n')).state;
  assert.equal(before.normalized.toString(), ' protected \n');
  const after = units[0] + '\u200b' + units.slice(1).join('');
  const update = normalizeEditorSource(text(after), value, ChangeSet.empty(value.length), before);
  assert.equal(update.state.normalized, before.normalized);
  assert.equal(update.changes.empty, true);
  const removed = '  protected \n\t ';
  const changed = normalizeEditorSource(text(removed), value, ChangeSet.empty(value.length), update.state);
  assert.equal(changed.state.normalized.toString(), 'protected\n');
  assert.equal(changed.changes.empty, false);
});

test('normalization reads rope boundaries without complete text conversion', () => {
  const source = ' \t\n\u200b protected \u200b\n' + 'body\n'.repeat(1600) + '\u200b tail \u200b\n\t ';
  const raw = text(source);
  const value = text(filtered(source));
  const offset = source.indexOf('body') + 2;
  const filteredOffset = filtered(source.slice(0, offset)).length;
  const rawChanges = ChangeSet.of({ from: offset, to: offset + 1, insert: 'X' }, raw.length, '\n');
  const filteredChanges = ChangeSet.of({ from: filteredOffset, to: filteredOffset + 1, insert: 'X' }, value.length, '\n');
  const toString = Text.prototype.toString;
  Text.prototype.toString = () => { throw new Error('complete text conversion'); };
  let state: EditorSourceState;
  try {
    const before = normalizeEditorSource(raw, value, ChangeSet.of({ from: 0, insert: value }, 0, '\n')).state;
    state = normalizeEditorSource(rawChanges.apply(raw), filteredChanges.apply(value), filteredChanges, before).state;
  } finally {
    Text.prototype.toString = toString;
  }
  assert.equal(state.normalized.toString(), finalizeIRMarkdown(source.slice(0, offset) + 'X' + source.slice(offset + 1)));
});

test('generated raw edits preserve exact normalized source and reversible patches', () => {
  const units = ['', 'a', 'Z', '中', '😀', '\n', '\n\n', '\r', '\t', ' ', '\u200b', '\u200b ', ' \u200b', '\u00a0', '\ud83d', '\ude00', '**'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % bound;
    };
    const insertion = () => Array.from({ length: next(5) }, () => units[next(units.length)]).join('');
    let source = insertion();
    let { raw, state } = initial(source);
    for (let step = 0; step < 60; step++) {
      const count = 1 + next(3);
      const boundaries = Array.from({ length: count * 2 }, () => next(source.length + 1)).sort((left, right) => left - right);
      const rawEdits: ChangeSpec[] = [];
      const filteredEdits: ChangeSpec[] = [];
      const parts: string[] = [];
      let consumed = 0;
      for (let index = 0; index < boundaries.length; index += 2) {
        const from = boundaries[index];
        const to = boundaries[index + 1];
        const insert = insertion();
        rawEdits.push({ from, to, insert });
        filteredEdits.push({ from: filtered(source.slice(0, from)).length, to: filtered(source.slice(0, to)).length, insert: filtered(insert) });
        parts.push(source.slice(consumed, from), insert);
        consumed = to;
      }
      parts.push(source.slice(consumed));
      source = parts.join('');
      raw = ChangeSet.of(rawEdits, raw.length, '\n').apply(raw);
      const changes = ChangeSet.of(filteredEdits, state.filtered.length, '\n');
      const value = changes.apply(state.filtered);
      const context = `seed=${seed}, step=${step}`;
      assert.equal(raw.toString(), source, context);
      assert.equal(value.toString(), filtered(source), context);
      state = checkUpdate(state, raw, value, changes, source, context);
    }
  }
});
