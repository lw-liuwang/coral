import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, EditorSelection, Text, type ChangeSpec } from '@codemirror/state';
import { markdownChange } from '../src/editor-history.js';
import { minimalSourceChange } from '../src/editor-source-change.js';

const text = (value: string) => Text.of(value.split('\n'));

function checkedChange(before: Text, after: Text, changes: ChangeSet) {
  const oldValue = before.toString();
  const newValue = after.toString();
  const expected = ChangeSet.of(markdownChange(oldValue, newValue), before.length, '\n');
  const toString = Text.prototype.toString;
  let result: ChangeSet;
  Text.prototype.toString = () => { throw new Error('Complete Text assembly is not allowed'); };
  try { result = minimalSourceChange(before, after, changes); }
  finally { Text.prototype.toString = toString; }
  assert.deepEqual(result.toJSON(), expected.toJSON(), JSON.stringify({ oldValue, newValue, changes: changes.toJSON() }));
  assert.ok(result.apply(before).eq(after));
  assert.ok(result.invert(before).apply(after).eq(before));
  return result;
}

test('minimal source changes match the global string diff for every short Unicode replacement and inverse', () => {
  const units = ['', 'a', '中', '😀', '\n', '\r', '\ud83d', '\ude00'];
  const values = units.flatMap(left => units.map(right => left + right));
  for (const oldValue of values) {
    const before = text(oldValue);
    for (let from = 0; from <= before.length; from++) {
      for (let to = from; to <= before.length; to++) {
        for (const insert of values) {
          const changes = ChangeSet.of({ from, to, insert: text(insert) }, before.length, '\n');
          const after = changes.apply(before);
          checkedChange(before, after, changes);
          checkedChange(after, before, changes.invert(before));
        }
      }
    }
  }
});

test('generated multiple source changes preserve the global replacement through Unicode histories', () => {
  const values = ['', 'a', 'aa', 'A\n\nB\n', '中文😀', '\ud83d\n\ude00', '\r\n', '\u200b', ' '];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % bound;
    };
    let before = text(values[next(values.length)]);
    for (let step = 0; step < 80; step++) {
      const specs: ChangeSpec[] = [];
      let position = 0;
      for (let index = 0; index < 4 && position <= before.length; index++) {
        const from = position + next(before.length - position + 1);
        const to = from + next(Math.min(5, before.length - from) + 1);
        specs.push({ from, to, insert: text(values[next(values.length)]) });
        position = to + 1;
      }
      const changes = ChangeSet.of(specs, before.length, '\n');
      const after = changes.apply(before);
      checkedChange(before, after, changes);
      checkedChange(after, before, changes.invert(before));
      before = after;
    }
  }
});

test('repeated source text keeps the same hidden caret mapping as the global replacement', () => {
  const before = text('A\n\nB\n');
  const changes = ChangeSet.of({ from: 3, insert: 'B\n\n' }, before.length, '\n');
  const after = changes.apply(before);
  const actual = checkedChange(before, after, changes);
  const ranges: unknown[] = [];
  actual.iterChanges((from, to, _fromB, _toB, insert) => ranges.push({ from, to, insert: insert.toString() }));
  assert.deepEqual(ranges, [{ from: 5, to: 5, insert: '\nB\n' }]);
  assert.equal(EditorSelection.cursor(4).map(changes).head, 7);
  assert.equal(EditorSelection.cursor(4).map(actual).head, 4);
  checkedChange(after, before, changes.invert(before));
});

test('repeated paragraphs can move the global replacement beyond the known changed ranges', () => {
  for (const value of ['same paragraph', '中😀\ud83d', '']) {
    const before = Text.of(Array.from({ length: 1600 }, () => value));
    for (const from of [0, before.line(800).from, before.length]) {
      const changes = ChangeSet.of({ from, insert: text(value + '\n') }, before.length, '\n');
      const after = changes.apply(before);
      checkedChange(before, after, changes);
      checkedChange(after, before, changes.invert(before));
    }
  }
});

test('semantic no-op patches remain empty and unchanged source keeps its exact change set', () => {
  for (const value of ['', 'same\nsame\n', '中文😀', '\ud83d\n\ude00']) {
    const before = text(value);
    const unchanged = ChangeSet.empty(before.length);
    assert.strictEqual(checkedChange(before, before, unchanged), unchanged);
    const replacement = ChangeSet.of({ from: 0, to: before.length, insert: before }, before.length, '\n');
    assert.equal(checkedChange(before, replacement.apply(before), replacement).empty, true);
  }
  const before = text('a\na\na\na');
  const identity = ChangeSet.of([{ from: 0, to: 1, insert: 'a' }, { from: 4, to: 5, insert: 'a' }], before.length, '\n');
  assert.equal(checkedChange(before, identity.apply(before), identity).empty, true);
});

test('several source replacements retain the same selection directions and association at every position', () => {
  const before = text('one\nrepeat\nrepeat\n😀tail');
  const changes = ChangeSet.of([{ from: 1, to: 2, insert: 'N' }, { from: 4, insert: 'repeat\n' },
    { from: before.length - 4, to: before.length, insert: 'last' }], before.length, '\n');
  const after = changes.apply(before);
  const actual = checkedChange(before, after, changes);
  const expected = ChangeSet.of(markdownChange(before.toString(), after.toString()), before.length, '\n');
  for (let anchor = 0; anchor <= before.length; anchor++) {
    for (let head = 0; head <= before.length; head++) {
      for (const association of [-1, 0, 1]) {
        assert.deepEqual(EditorSelection.range(anchor, head).map(actual, association),
          EditorSelection.range(anchor, head).map(expected, association));
      }
    }
  }
});

test('fixed local edits read the same number of text blocks as the document gains lines', context => {
  const observations: { action: string; lines: number; reads: number; units: number }[] = [];
  for (const action of ['replace', 'insert', 'delete', 'identity']) {
    for (const lines of [16, 160, 1600, 16000]) {
      const before = Text.of(Array.from({ length: lines }, () => 'same paragraph with stable text'));
      const from = before.line(Math.floor(lines / 2)).from + 10;
      const changes = ChangeSet.of({ from, to: from + (action === 'insert' ? 0 : 1),
        insert: action === 'identity' ? before.slice(from, from + 1) : action === 'delete' ? '' : 'X' }, before.length, '\n');
      const after = changes.apply(before);
      const iterRange = Text.prototype.iterRange;
      const toString = Text.prototype.toString;
      let reads = 0;
      let units = 0;
      Text.prototype.iterRange = function(start, end) {
        const iterator = iterRange.call(this, start, end);
        const next = iterator.next;
        iterator.next = function(skip) {
          const result = next.call(this, skip);
          reads++;
          units += result.value.length;
          return result;
        };
        return iterator;
      };
      Text.prototype.toString = () => { throw new Error('Complete Text assembly is not allowed'); };
      let actual: ChangeSet;
      try { actual = minimalSourceChange(before, after, changes); }
      finally { Text.prototype.iterRange = iterRange; Text.prototype.toString = toString; }
      assert.ok(actual.apply(before).eq(after));
      observations.push({ action, lines, reads, units });
    }
    const reference = observations.find(observation => observation.action === action)!;
    assert.ok(reference.reads > 0);
    for (const observation of observations.filter(observation => observation.action === action)) {
      assert.equal(observation.reads, reference.reads, JSON.stringify(observations));
      assert.equal(observation.units, reference.units, JSON.stringify(observations));
    }
  }
  context.diagnostic(JSON.stringify(observations));
});
