import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, type ChangeSpec } from '@codemirror/state';
import { changedCharacterCount } from '../src/editor-count.js';

const units = ['a', '中', '\n', '\ud83d', '\ude00'];

function strings(length: number): string[] {
  if (!length) return [''];
  return ['', ...strings(length - 1).flatMap(prefix => units.map(unit => prefix + unit))];
}

test('incremental character counts match Unicode iteration for every short edit and its inverse', () => {
  const insertions = strings(2);
  for (const source of strings(3)) {
    const state = EditorState.create({ doc: source });
    const initial = Array.from(source).length;
    for (let from = 0; from <= source.length; from++) {
      for (let to = from; to <= source.length; to++) {
        for (const insert of insertions) {
          const transaction = state.update({ changes: { from, to, insert } });
          const actual = changedCharacterCount(initial, transaction.changes, state.doc, transaction.newDoc);
          const expected = Array.from(source.slice(0, from) + insert + source.slice(to)).length;
          assert.equal(actual, expected, JSON.stringify({ source, from, to, insert }));
          const inverse = transaction.changes.invert(state.doc);
          assert.equal(changedCharacterCount(actual, inverse, transaction.newDoc, state.doc), initial);
        }
      }
    }
  }
});

test('generated edit sequences keep character and line counts through multiple selections and undo', () => {
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % bound;
    };
    let state = EditorState.create({ doc: 'a😀\n中文\n\ud83d\ude00\ud83d' });
    let count = Array.from(state.doc.toString()).length;
    for (let step = 0; step < 100; step++) {
      const changes: ChangeSpec[] = [];
      let position = 0;
      for (let index = 0; index < 4 && position <= state.doc.length; index++) {
        const from = position + next(state.doc.length - position + 1);
        const to = from + next(Math.min(4, state.doc.length - from) + 1);
        const insert = Array.from({ length: next(5) }, () => units[next(units.length)]).join('');
        changes.push({ from, to, insert });
        position = to + 1;
      }
      const transaction = state.update({ changes });
      const updated = changedCharacterCount(count, transaction.changes, state.doc, transaction.newDoc);
      const content = transaction.newDoc.toString();
      assert.equal(updated, Array.from(content).length, `seed=${seed}, step=${step}`);
      assert.equal(transaction.newDoc.lines, content.split('\n').length);
      assert.equal(changedCharacterCount(updated, transaction.changes.invert(state.doc), transaction.newDoc, state.doc), count);
      state = transaction.state;
      count = updated;
    }
  }
});
