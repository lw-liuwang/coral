import test from 'node:test';
import assert from 'node:assert/strict';
import { history, invertedEffects, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { EditorState, StateEffect, Transaction, type TransactionSpec } from '@codemirror/state';
import {
  liveSnapshot,
  liveSnapshotHistory,
  markdownChange,
  setLiveSnapshot,
  type LiveEditorSnapshot,
} from '../src/editor-history.js';

interface RecordedState {
  doc: string;
  snapshot: LiveEditorSnapshot | null;
}

function snapshot(html: string, index: number): LiveEditorSnapshot {
  return {
    html,
    original: `original-${index % 3}`,
    baseline: `baseline-${index % 5}`,
    selection: index % 4 === 0 ? undefined : {
      anchor: { path: [index % 3, 0], offset: index % 7 },
      focus: { path: [(index + 1) % 3, 1], offset: (index + 2) % 7 },
    },
  };
}

function editor(initial: RecordedState) {
  let state = EditorState.create({
    doc: initial.doc,
    extensions: [history(), liveSnapshotHistory, liveSnapshot.init(() => initial.snapshot)],
  });
  return {
    get state() { return state; },
    update(spec: TransactionSpec) { state = state.update(spec).state; },
    undo() { return undo({ state, dispatch: transaction => { state = transaction.state; } }); },
    redo() { return redo({ state, dispatch: transaction => { state = transaction.state; } }); },
    read(): RecordedState { return { doc: state.doc.toString(), snapshot: state.field(liveSnapshot) }; },
  };
}

test('Markdown changes preserve every short Unicode input and leave common outer text intact', () => {
  const units = ['', 'a', '中', '😀', '\n', '\r', '\ud83d', '\ude00'];
  const values = units.flatMap(left => units.map(right => left + right));
  for (const before of values) {
    for (const after of values) {
      const change = markdownChange(before, after);
      const state = EditorState.create({ doc: before, extensions: EditorState.lineSeparator.of('\n') });
      assert.equal(state.update({ changes: change }).newDoc.toString(), after, JSON.stringify({ before, after }));
      assert.equal(before.slice(0, change.from), after.slice(0, change.from));
      assert.ok(after.endsWith(before.slice(change.to)));
    }
  }
});

test('source and live transactions keep one history through generated edits, selections and branches', () => {
  const docs = ['', 'a', '中文😀', '# Heading\n\ntext', '\ud83d\n\ude00', 'one\ntwo\nthree'];
  const html = ['', '<p><br></p>', '<p>中文😀</p>', '<table><tr><td>A</td><td>B</td></tr></table>', '<p>one</p>\n<p>two</p>'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % bound;
    };
    let expected: RecordedState = { doc: docs[next(docs.length)], snapshot: snapshot(html[next(html.length)], seed) };
    const view = editor(expected);
    const done: RecordedState[] = [];
    const undone: RecordedState[] = [];
    const check = (step: number) => {
      assert.deepEqual(view.read(), expected, `seed=${seed}, step=${step}`);
      assert.equal(undoDepth(view.state), done.length);
      assert.equal(redoDepth(view.state), undone.length);
    };
    for (let step = 0; step < 100; step++) {
      const action = next(6);
      if (action === 0) {
        assert.equal(view.undo(), done.length > 0);
        if (done.length) {
          undone.push(expected);
          expected = done.pop()!;
        }
      } else if (action === 1) {
        assert.equal(view.redo(), undone.length > 0);
        if (undone.length) {
          done.push(expected);
          expected = undone.pop()!;
        }
      } else if (action === 2) {
        expected = { ...expected, snapshot: {
          ...(expected.snapshot ?? snapshot('', seed)),
          html: `<p class="expanded-${step}">${expected.doc}</p><span class="preview">preview-${step}</span>`,
          selection: snapshot('', step + seed).selection,
        } };
        view.update({ effects: setLiveSnapshot.of(expected.snapshot), annotations: Transaction.addToHistory.of(false) });
      } else {
        const doc = docs[next(docs.length)];
        const live = action >= 4;
        const updated = live ? snapshot(html[next(html.length)], seed + step) : doc === expected.doc ? expected.snapshot : null;
        if (doc !== expected.doc || updated !== expected.snapshot) {
          done.push(expected);
          undone.length = 0;
        }
        view.update({
          changes: doc === expected.doc ? undefined : { from: 0, to: expected.doc.length, insert: doc },
          effects: live ? setLiveSnapshot.of(updated) : undefined,
          annotations: isolateHistory.of('full'),
        });
        expected = { doc, snapshot: updated };
      }
      check(step);
    }
    while (done.length) {
      undone.push(expected);
      expected = done.pop()!;
      assert.equal(view.undo(), true);
      check(100);
    }
    while (undone.length) {
      done.push(expected);
      expected = undone.pop()!;
      assert.equal(view.redo(), true);
      check(101);
    }
  }
});

test('multiple source changes and ordered live effects restore exact documents and selection directions', () => {
  const initial = { doc: 'abc\n中文\nXYZ', snapshot: snapshot('<p>abc</p>\n<p>中文</p>\n<p>XYZ</p>', 1) };
  const view = editor(initial);
  view.update({
    changes: [{ from: 0, to: 1, insert: '😀' }, { from: 4, to: 6, insert: '改' }, { from: 7, to: 10, insert: '' }],
    annotations: isolateHistory.of('full'),
  });
  const source = { doc: '😀bc\n改\n', snapshot: null };
  assert.deepEqual(view.read(), source);
  const final = snapshot('<p>A<br>B</p>', 2);
  view.update({ effects: [setLiveSnapshot.of(snapshot('<p>intermediate</p>', 3)), setLiveSnapshot.of(final)] });
  assert.deepEqual(view.read(), { ...source, snapshot: final });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), source);
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), source);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { ...source, snapshot: final });
});

test('runtime snapshot initialization survives reconfiguration and later undo and redo', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const reinitialized = snapshot('<p class="expanded">A</p><span>preview</span>', 2);
  const view = editor(initial);
  view.update({
    effects: StateEffect.reconfigure.of([history(), liveSnapshotHistory, liveSnapshot.init(() => reinitialized)]),
  });
  assert.deepEqual(view.read(), { doc: 'A', snapshot: reinitialized });
  assert.equal(undoDepth(view.state), 0);
  const updated = { doc: 'AB', snapshot: snapshot('<p>AB</p>', 3) };
  view.update({
    changes: { from: 1, insert: 'B' },
    effects: setLiveSnapshot.of(updated.snapshot),
    annotations: isolateHistory.of('full'),
  });
  assert.deepEqual(view.read(), updated);
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), { doc: 'A', snapshot: reinitialized });
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), updated);
});

test('snapshot inverses read before the transaction state preserve initialization and repeated restoration', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A\r\n😀</p>', 1) };
  const updated = snapshot('<p>AB</p><span>中文</span>', 2);
  for (const historyFirst of [true, false]) {
    let state = EditorState.create({
      doc: initial.doc,
      extensions: [
        ...(historyFirst ? [history(), liveSnapshotHistory] : [liveSnapshotHistory, history()]),
        liveSnapshot.init(() => initial.snapshot),
      ],
    });
    const transaction = state.update({
      changes: { from: 1, insert: 'B' },
      effects: [setLiveSnapshot.of(snapshot('<p>intermediate</p>', 3)), setLiveSnapshot.of(updated)],
      annotations: isolateHistory.of('full'),
    });
    const inverses = state.facet(invertedEffects).flatMap(invert => invert(transaction));
    const repeated = state.facet(invertedEffects).flatMap(invert => invert(transaction));
    for (const effects of [inverses, repeated]) {
      const restored = transaction.state.update({
        changes: transaction.changes.invert(transaction.startState.doc),
        effects,
        annotations: Transaction.addToHistory.of(false),
      }).state;
      assert.equal(restored.doc.toString(), initial.doc);
      assert.deepEqual(restored.field(liveSnapshot), initial.snapshot);
    }
    state = transaction.state;
    assert.equal(state.doc.toString(), 'AB');
    assert.deepEqual(state.field(liveSnapshot), updated);
    assert.equal(undoDepth(state), 1);
    assert.equal(undo({ state, dispatch: transaction => { state = transaction.state; } }), true);
    assert.equal(state.doc.toString(), initial.doc);
    assert.deepEqual(state.field(liveSnapshot), initial.snapshot);
    assert.equal(redo({ state, dispatch: transaction => { state = transaction.state; } }), true);
    assert.equal(state.doc.toString(), 'AB');
    assert.deepEqual(state.field(liveSnapshot), updated);
  }
});

test('grouped keystrokes retain HTML differences and undo and redo the complete live snapshot', () => {
  const unchanged = 'UNMODIFIED-HTML-'.repeat(12000);
  const initial = { doc: '', snapshot: snapshot(`<p>${unchanged}</p>`, 1) };
  const view = editor(initial);
  let expected = initial;
  for (let index = 0; index < 60; index++) {
    const character = index % 2 ? '中' : '😀';
    const updated = snapshot(`<p>${unchanged}${expected.doc + character}</p>`, index + 2);
    const transaction = view.state.update({
      changes: { from: expected.doc.length, insert: character },
      effects: setLiveSnapshot.of(updated),
      annotations: [Transaction.userEvent.of('input.type'), Transaction.time.of(index + 1)],
    });
    for (const invert of transaction.startState.facet(invertedEffects)) {
      const serialized = JSON.stringify(invert(transaction).map(effect => effect.value));
      assert.ok(serialized.length < 2000, `keystroke ${index} stores unchanged HTML`);
    }
    view.update({
      changes: transaction.changes,
      effects: transaction.effects,
      annotations: [Transaction.userEvent.of('input.type'), Transaction.time.of(index + 1)],
    });
    expected = { doc: expected.doc + character, snapshot: updated };
    assert.deepEqual(view.read(), expected);
  }
  assert.equal(undoDepth(view.state), 1);
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), expected);
});

test('one merged group can cross source and live snapshots and preserve carriage returns in HTML', () => {
  const initial = { doc: '', snapshot: snapshot('<p>first\r\nline</p>', 1) };
  const view = editor(initial);
  const final = snapshot('<p>last\rline😀</p>', 2);
  for (let index = 0; index < 4; index++) {
    view.update({
      changes: { from: index, insert: String(index) },
      effects: index % 2 ? setLiveSnapshot.of(index === 3 ? final : snapshot('<p>middle</p>', 3)) : undefined,
      annotations: [Transaction.userEvent.of('input.type'), Transaction.time.of(index + 1)],
    });
  }
  assert.deepEqual(view.read(), { doc: '0123', snapshot: final });
  assert.equal(undoDepth(view.state), 1);
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: '0123', snapshot: final });
});

test('nonhistorical render changes retain their exact snapshot when an edit is undone and redone', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  view.update({
    changes: { from: 1, insert: 'B' },
    effects: setLiveSnapshot.of(snapshot('<p>AB</p>', 2)),
    annotations: isolateHistory.of('full'),
  });
  const rendered = snapshot('<p class="expanded">AB</p><span class="preview">late preview😀</span>', 3);
  view.update({ effects: setLiveSnapshot.of(rendered), annotations: Transaction.addToHistory.of(false) });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: rendered });
  const renderedAgain = snapshot('<p class="collapsed">AB</p><span class="preview">updated preview</span>', 4);
  view.update({ effects: setLiveSnapshot.of(renderedAgain), annotations: Transaction.addToHistory.of(false) });
  view.update({
    changes: { from: 2, insert: 'C' },
    effects: setLiveSnapshot.of(snapshot('<p>ABC</p>', 5)),
    annotations: isolateHistory.of('full'),
  });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: renderedAgain });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: renderedAgain });
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'ABC', snapshot: snapshot('<p>ABC</p>', 5) });
});

test('source to live capture can replace a null snapshot without breaking an earlier inverse', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  view.update({ changes: { from: 1, insert: 'B' }, annotations: isolateHistory.of('full') });
  const captured = snapshot('<p class="expanded">AB</p><span>preview</span>', 2);
  view.update({ effects: setLiveSnapshot.of(captured), annotations: Transaction.addToHistory.of(false) });
  view.update({ annotations: isolateHistory.of('full') });
  const typed = snapshot('<p class="expanded">ABC</p><span>new preview</span>', 3);
  view.update({
    changes: { from: 2, insert: 'C' }, effects: setLiveSnapshot.of(typed), annotations: isolateHistory.of('full'),
  });
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: captured });
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), initial);
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: captured });
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'ABC', snapshot: typed });
  }
});

test('repeated render drift at both ends of a long note stores only the changed HTML', () => {
  const unchanged = 'UNCHANGED-MIDDLE-'.repeat(12000);
  const initial = { doc: '', snapshot: snapshot(`<p>${unchanged}</p>`, 1) };
  const view = editor(initial);
  let expected = initial;
  let firstRendered = initial.snapshot;
  for (let index = 0; index < 60; index++) {
    const rendered = snapshot(`<p class="expand-${index}">${unchanged}${expected.doc}</p><span class="preview">before-${index}</span>`, index + 2);
    if (!index) firstRendered = rendered;
    view.update({ effects: setLiveSnapshot.of(rendered), annotations: Transaction.addToHistory.of(false) });
    const character = index % 2 ? '中' : '😀';
    const updated = snapshot(`<p class="collapse-${index}">${unchanged}${expected.doc + character}</p><span class="preview">after-${index}</span>`, index + 3);
    const spec = {
      changes: { from: expected.doc.length, insert: character },
      effects: setLiveSnapshot.of(updated),
      annotations: [Transaction.userEvent.of('input.type'), Transaction.time.of(index + 1)],
    };
    const transaction = view.state.update(spec);
    for (const invert of transaction.startState.facet(invertedEffects)) {
      const serialized = JSON.stringify(invert(transaction).map(effect => effect.value));
      assert.ok(serialized.length < 4000, `keystroke ${index} stores unchanged HTML across render drift`);
    }
    view.update(spec);
    expected = { doc: expected.doc + character, snapshot: updated };
  }
  assert.equal(undoDepth(view.state), 1);
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), { doc: '', snapshot: firstRendered });
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), expected);
});
