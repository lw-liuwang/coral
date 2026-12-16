import test from 'node:test';
import assert from 'node:assert/strict';
import { history, invertedEffects, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { ChangeSet, EditorState, StateEffect, Text, Transaction, type TransactionSpec } from '@codemirror/state';
import {
  liveSnapshot,
  liveSnapshotDisplay,
  liveSnapshotHistory,
  markdownChange,
  setLiveSnapshot,
  setLiveDisplay,
  type LiveEditorSnapshot,
  type PersistentLiveSnapshot,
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

function persistentSnapshot(value: LiveEditorSnapshot, display = Text.of(value.html.split('\n'))): PersistentLiveSnapshot {
  return { display, context: { selection: value.selection, original: value.original, baseline: value.baseline } };
}

function persistentEffect(state: EditorState, value: LiveEditorSnapshot, replace = false) {
  const snapshot = persistentSnapshot(value);
  if (replace) return setLiveDisplay.of({ kind: 'replace', snapshot });
  const before = liveSnapshotDisplay(state.field(liveSnapshot));
  const displayChanges = ChangeSet.of({ from: 0, to: before.length, insert: snapshot.display }, before.length, '\n');
  return setLiveDisplay.of({ kind: 'patch', before, snapshot, displayChanges });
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

test('persistent and legacy snapshots keep one history through generated edits and branches', () => {
  const docs = ['', 'a', '中文😀', '# Heading\n\ntext', '\ud83d\n\ude00', 'one\ntwo\nthree'];
  const html = ['', '<p><br></p>', '<p>中文😀</p>', '<p>one\r\ntwo\r😀</p>', '<p>\ud83d\n\ude00</p>'];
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
    for (let step = 0; step < 80; step++) {
      const action = next(8);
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
        expected = { ...expected, snapshot: snapshot(`<p class="expanded-${step}">${expected.doc}</p><span>preview-${step}</span>`, seed + step) };
        view.update({ effects: persistentEffect(view.state, expected.snapshot!, step % 2 === 0),
          annotations: Transaction.addToHistory.of(false) });
      } else {
        const doc = action === 7 ? expected.doc : docs[next(docs.length)];
        const live = action >= 4;
        const updated = live ? snapshot(action === 7 ? expected.snapshot?.html ?? '' : html[next(html.length)], seed + step)
          : doc === expected.doc ? expected.snapshot : null;
        if (doc !== expected.doc || updated !== expected.snapshot) {
          done.push(expected);
          undone.length = 0;
        }
        view.update({
          changes: doc === expected.doc ? undefined : { from: 0, to: expected.doc.length, insert: doc },
          effects: !live ? undefined : action === 5 ? setLiveSnapshot.of(updated) : persistentEffect(view.state, updated!, action === 6),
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
      check(80);
    }
    while (undone.length) {
      done.push(expected);
      expected = undone.pop()!;
      assert.equal(view.redo(), true);
      check(81);
    }
  }
});

test('ordered persistent patches keep supplied Text and public string snapshot behavior', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  const replaced = persistentSnapshot(snapshot('<p>Y</p>', 2));
  const firstChanges = ChangeSet.of({ from: 4, insert: 'Z' }, replaced.display.length, '\n');
  const first = persistentSnapshot(snapshot('<p>YZ</p>', 3), firstChanges.apply(replaced.display));
  const lastChanges = ChangeSet.of({ from: 5, insert: 'Q' }, first.display.length, '\n');
  const final = snapshot('<p>YZQ</p>', 4);
  const last = persistentSnapshot(final, lastChanges.apply(first.display));
  view.update({
    changes: { from: 0, to: 1, insert: 'YZQ' },
    effects: [setLiveSnapshot.of(snapshot('<p>X</p>', 5)), setLiveDisplay.of({ kind: 'replace', snapshot: replaced }),
      setLiveDisplay.of({ kind: 'patch', before: replaced.display, snapshot: first, displayChanges: firstChanges }),
      setLiveDisplay.of({ kind: 'patch', before: first.display, snapshot: last, displayChanges: lastChanges })],
    annotations: isolateHistory.of('full'),
  });
  const captured = view.state.field(liveSnapshot)!;
  assert.strictEqual(liveSnapshotDisplay(captured), last.display);
  assert.ok(Object.keys(captured).includes('html'));
  assert.deepEqual(JSON.parse(JSON.stringify(captured)), JSON.parse(JSON.stringify(final)));
  assert.deepEqual(view.read(), { doc: 'YZQ', snapshot: final });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'YZQ', snapshot: final });
  const callerSnapshot = snapshot('<p>caller-owned</p>', 6);
  view.update({ effects: setLiveSnapshot.of(callerSnapshot), annotations: Transaction.addToHistory.of(false) });
  assert.strictEqual(view.state.field(liveSnapshot), callerSnapshot);
});

test('persistent context-only patches and null snapshots retain distinct history steps', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  const display = liveSnapshotDisplay(view.state.field(liveSnapshot));
  const changed = snapshot('<p>A</p>', 2);
  view.update({ effects: setLiveDisplay.of({ kind: 'patch', before: display, snapshot: persistentSnapshot(changed, display),
    displayChanges: ChangeSet.empty(display.length) }), annotations: isolateHistory.of('full') });
  assert.equal(undoDepth(view.state), 1);
  assert.deepEqual(view.read(), { doc: 'A', snapshot: changed });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'A', snapshot: changed });
  view.update({ effects: setLiveDisplay.of({ kind: 'replace', snapshot: null }), annotations: Transaction.addToHistory.of(false) });
  const final = snapshot('<p>Q</p>', 3);
  const after = persistentSnapshot(final);
  view.update({ changes: { from: 0, to: 1, insert: 'Q' },
    effects: setLiveDisplay.of({ kind: 'patch', before: Text.empty, snapshot: after,
      displayChanges: ChangeSet.of({ from: 0, insert: after.display }, 0, '\n') }), annotations: isolateHistory.of('full') });
  assert.deepEqual(view.read(), { doc: 'Q', snapshot: final });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), { doc: 'A', snapshot: null });
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'Q', snapshot: final });
});

test('reused legacy snapshots read current mutable HTML and preserve undo redo display', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  const reused = snapshot('<p>B</p>', 2);
  view.update({ changes: { from: 0, to: 1, insert: 'B' }, effects: setLiveSnapshot.of(reused), annotations: isolateHistory.of('full') });
  const firstDisplay = liveSnapshotDisplay(reused);
  assert.strictEqual(liveSnapshotDisplay(reused), firstDisplay);
  reused.html = '<p>C</p>';
  reused.original = 'mutated-original';
  reused.baseline = 'mutated-baseline';
  const current = { ...reused };
  const changedDisplay = liveSnapshotDisplay(reused);
  assert.notStrictEqual(changedDisplay, firstDisplay);
  assert.equal(changedDisplay.toString(), '<p>C</p>');
  view.update({ changes: { from: 0, to: 1, insert: 'C' }, effects: setLiveSnapshot.of(reused), annotations: isolateHistory.of('full') });
  assert.strictEqual(view.state.field(liveSnapshot), reused);
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), { doc: 'B', snapshot: current });
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), initial);
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'B', snapshot: current });
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'C', snapshot: current });
  }
});

test('managed public snapshots keep mutable HTML through capture and undo restore', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  const first = snapshot('<p>AB</p>', 2);
  view.update({ changes: { from: 1, insert: 'B' }, effects: persistentEffect(view.state, first),
    annotations: isolateHistory.of('full') });
  for (let repeat = 0; repeat < 2; repeat++) {
    const managed = view.state.field(liveSnapshot)!;
    const before = liveSnapshotDisplay(managed);
    managed.html = '<p class="expanded">AB</p>';
    const updated = { ...managed };
    assert.equal(liveSnapshotDisplay(managed).toString(), updated.html);
    assert.notStrictEqual(liveSnapshotDisplay(managed), before);
    view.update({ effects: setLiveSnapshot.of(managed), annotations: Transaction.addToHistory.of(false) });
    assert.strictEqual(view.state.field(liveSnapshot), managed);
    const final = snapshot('<p>ABC</p>', repeat + 3);
    view.update({ changes: { from: 2, insert: 'C' }, effects: persistentEffect(view.state, final),
      annotations: isolateHistory.of('full') });
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: updated });
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'ABC', snapshot: final });
    assert.equal(view.undo(), true);
  }
});

test('persistent render drift survives undo redo and later historical edits', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  view.update({ changes: { from: 1, insert: 'B' }, effects: persistentEffect(view.state, snapshot('<p>AB</p>', 2)),
    annotations: isolateHistory.of('full') });
  const expanded = snapshot('<p class="expanded">AB</p><span>late preview😀</span>', 3);
  view.update({ effects: persistentEffect(view.state, expanded), annotations: Transaction.addToHistory.of(false) });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: expanded });
  const collapsed = snapshot('<p class="collapsed">AB</p><span>new preview</span>', 4);
  view.update({ effects: persistentEffect(view.state, collapsed), annotations: Transaction.addToHistory.of(false) });
  const final = snapshot('<p>ABC</p>', 5);
  view.update({ changes: { from: 2, insert: 'C' }, effects: persistentEffect(view.state, final), annotations: isolateHistory.of('full') });
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: collapsed });
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), initial);
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: collapsed });
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'ABC', snapshot: final });
  }
});

test('persistent capture after source changes preserves earlier inverses', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  view.update({ changes: { from: 1, insert: 'B' }, annotations: isolateHistory.of('full') });
  const captured = snapshot('<p class="expanded">AB</p><span>preview</span>', 2);
  view.update({ effects: persistentEffect(view.state, captured, true), annotations: Transaction.addToHistory.of(false) });
  view.update({ annotations: isolateHistory.of('full') });
  const final = snapshot('<p class="expanded">ABC</p><span>new preview</span>', 3);
  view.update({ changes: { from: 2, insert: 'C' }, effects: persistentEffect(view.state, final), annotations: isolateHistory.of('full') });
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: captured });
    assert.equal(view.undo(), true);
    assert.deepEqual(view.read(), initial);
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'AB', snapshot: captured });
    assert.equal(view.redo(), true);
    assert.deepEqual(view.read(), { doc: 'ABC', snapshot: final });
  }
});

test('runtime initializers and inverses before state access retain persistent snapshots', () => {
  const initial = snapshot('<p>A\r\n😀\ud83d</p>', 1);
  const reinitialized = snapshot('<p class="expanded">A\r\n😀\ud83d</p><span>preview</span>', 2);
  const final = snapshot('<p>AB\rline\ude00</p>', 3);
  for (const historyFirst of [true, false]) {
    const extensions = historyFirst ? [history(), liveSnapshotHistory] : [liveSnapshotHistory, history()];
    let state = EditorState.create({ doc: 'A', extensions: [...extensions, liveSnapshot.init(() => initial)] });
    state = state.update({ effects: StateEffect.reconfigure.of([...extensions, liveSnapshot.init(() => reinitialized)]) }).state;
    assert.strictEqual(state.field(liveSnapshot), reinitialized);
    assert.equal(undoDepth(state), 0);
    const before = liveSnapshotDisplay(state.field(liveSnapshot));
    const after = persistentSnapshot(final);
    const transaction = state.update({ changes: { from: 1, insert: 'B' },
      effects: setLiveDisplay.of({ kind: 'patch', before, snapshot: after,
        displayChanges: ChangeSet.of({ from: 0, to: before.length, insert: after.display }, before.length, '\n') }),
      annotations: isolateHistory.of('full') });
    const inverses = state.facet(invertedEffects).flatMap(invert => invert(transaction));
    const repeated = state.facet(invertedEffects).flatMap(invert => invert(transaction));
    for (const effects of [inverses, repeated]) {
      const restored = transaction.state.update({ changes: transaction.changes.invert(transaction.startState.doc), effects,
        annotations: Transaction.addToHistory.of(false) }).state;
      assert.equal(restored.doc.toString(), 'A');
      assert.deepEqual(restored.field(liveSnapshot), reinitialized);
    }
    state = transaction.state;
    assert.strictEqual(liveSnapshotDisplay(state.field(liveSnapshot)), after.display);
    assert.equal(undoDepth(state), 1);
    assert.equal(undo({ state, dispatch: transaction => { state = transaction.state; } }), true);
    assert.equal(state.doc.toString(), 'A');
    assert.deepEqual(state.field(liveSnapshot), reinitialized);
    assert.equal(redo({ state, dispatch: transaction => { state = transaction.state; } }), true);
    assert.equal(state.doc.toString(), 'AB');
    assert.deepEqual(state.field(liveSnapshot), final);
  }
});

test('stale equal length display patches replace from the supplied after Text', () => {
  const initial = { doc: 'AB', snapshot: snapshot('<p>AB</p>', 1) };
  const view = editor(initial);
  const stale = Text.of(['<p>XY</p>']);
  const final = snapshot('<p>XZ</p>', 2);
  const after = persistentSnapshot(final);
  view.update({ changes: { from: 0, to: 2, insert: 'XZ' },
    effects: setLiveDisplay.of({ kind: 'patch', before: stale, snapshot: after,
      displayChanges: ChangeSet.of({ from: 4, to: 5, insert: 'Z' }, stale.length, '\n') }), annotations: isolateHistory.of('full') });
  assert.strictEqual(liveSnapshotDisplay(view.state.field(liveSnapshot)), after.display);
  assert.deepEqual(view.read(), { doc: 'XZ', snapshot: final });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'XZ', snapshot: final });
});

test('persistent display patches use UTF-16 offsets and retain carriage returns', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>😀e\r\n</p>', 1) };
  const view = editor(initial);
  const before = liveSnapshotDisplay(view.state.field(liveSnapshot));
  const displayChanges = ChangeSet.of({ from: 4, to: 5, insert: 'X' }, before.length, '\n');
  const final = snapshot('<p>\ud83dXe\r\n</p>', 2);
  view.update({ changes: { from: 1, insert: 'B' },
    effects: setLiveDisplay.of({ kind: 'patch', before, snapshot: persistentSnapshot(final, displayChanges.apply(before)), displayChanges }),
    annotations: isolateHistory.of('full') });
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: final });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), initial);
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: final });
});

test('restore effects remain ordered before later persistent replacements and patches', () => {
  const initial = { doc: 'A', snapshot: snapshot('<p>A</p>', 1) };
  const view = editor(initial);
  const first = snapshot('<p>AB</p>', 2);
  const transaction = view.state.update({ changes: { from: 1, insert: 'B' },
    effects: persistentEffect(view.state, first), annotations: isolateHistory.of('full') });
  const inverses = transaction.startState.facet(invertedEffects).flatMap(invert => invert(transaction));
  view.update({ changes: transaction.changes, effects: transaction.effects, annotations: isolateHistory.of('full') });
  const replaced = persistentSnapshot(snapshot('<p>A</p>', 3));
  const displayChanges = ChangeSet.of({ from: 4, insert: 'C' }, replaced.display.length, '\n');
  const final = snapshot('<p>AC</p>', 4);
  const after = persistentSnapshot(final, displayChanges.apply(replaced.display));
  view.update({ changes: { from: 1, to: 2, insert: 'C' }, effects: [...inverses,
    setLiveDisplay.of({ kind: 'replace', snapshot: replaced }),
    setLiveDisplay.of({ kind: 'patch', before: replaced.display, snapshot: after, displayChanges })], annotations: isolateHistory.of('full') });
  assert.deepEqual(view.read(), { doc: 'AC', snapshot: final });
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), { doc: 'AB', snapshot: first });
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), { doc: 'AC', snapshot: final });
});

test('persistent grouped input and two-ended drift keep HTML lazy and inverse storage compact', () => {
  const unchanged = 'UNCHANGED-PERSISTENT-MIDDLE-'.repeat(12000);
  let prefix = '<p class="plain">';
  let suffix = '</p><span>initial</span>';
  const initial = { doc: '', snapshot: snapshot(prefix + unchanged + suffix, 1) };
  const firstRendered = snapshot('<p class="expand-0">' + unchanged + '</p><span>before-0</span>', 2);
  const view = editor(initial);
  view.update({ effects: setLiveDisplay.of({ kind: 'replace', snapshot: persistentSnapshot(initial.snapshot) }),
    annotations: Transaction.addToHistory.of(false) });
  let display = liveSnapshotDisplay(view.state.field(liveSnapshot));
  let doc = '';
  let finalContext = snapshot('', 1);
  let fullStringReads = 0;
  let fullTextBuilds = 0;
  const toString = Text.prototype.toString;
  const textOf = Text.of;
  Text.prototype.toString = function() {
    if (this.length >= unchanged.length) fullStringReads++;
    return toString.call(this);
  };
  Text.of = lines => {
    if (lines.reduce((length, line) => length + line.length, 0) + lines.length - 1 >= unchanged.length) fullTextBuilds++;
    return textOf(lines);
  };
  try {
    for (let index = 0; index < 60; index++) {
      const expandedPrefix = `<p class="expand-${index}">`;
      const expandedSuffix = `</p><span>before-${index}</span>`;
      const drift = ChangeSet.of([{ from: 0, to: prefix.length, insert: expandedPrefix },
        { from: prefix.length + unchanged.length + doc.length, to: display.length, insert: expandedSuffix }], display.length, '\n');
      const expanded = drift.apply(display);
      view.update({ effects: setLiveDisplay.of({ kind: 'patch', before: display,
        snapshot: persistentSnapshot(snapshot('', index + 2), expanded), displayChanges: drift }), annotations: Transaction.addToHistory.of(false) });
      assert.strictEqual(liveSnapshotDisplay(view.state.field(liveSnapshot)), expanded);
      const character = index % 2 ? '中' : '😀';
      prefix = `<p class="collapse-${index}">`;
      suffix = `</p><span>after-${index}</span>`;
      const input = ChangeSet.of([{ from: 0, to: expandedPrefix.length, insert: prefix },
        { from: expandedPrefix.length + unchanged.length + doc.length, to: expanded.length, insert: character + suffix }], expanded.length, '\n');
      const after = input.apply(expanded);
      finalContext = snapshot('', index + 3);
      const spec = { changes: { from: doc.length, insert: character },
        effects: setLiveDisplay.of({ kind: 'patch', before: expanded, snapshot: persistentSnapshot(finalContext, after), displayChanges: input }),
        annotations: [Transaction.userEvent.of('input.type'), Transaction.time.of(index + 1)] };
      const transaction = view.state.update(spec);
      for (const invert of transaction.startState.facet(invertedEffects)) {
        const serialized = JSON.stringify(invert(transaction).map(effect => effect.value));
        assert.ok(serialized.length < 4000, `keystroke ${index} stores unchanged persistent HTML`);
      }
      view.update(spec);
      assert.strictEqual(liveSnapshotDisplay(view.state.field(liveSnapshot)), after);
      doc += character;
      display = after;
    }
    assert.equal(undoDepth(view.state), 1);
    assert.equal(view.undo(), true);
    assert.equal(view.redo(), true);
  } finally {
    Text.prototype.toString = toString;
    Text.of = textOf;
  }
  assert.equal(fullStringReads, 0);
  assert.equal(fullTextBuilds, 0);
  const expected = { doc, snapshot: { ...finalContext, html: prefix + unchanged + doc + suffix } };
  assert.deepEqual(view.read(), expected);
  assert.equal(view.undo(), true);
  assert.deepEqual(view.read(), { doc: '', snapshot: firstRendered });
  assert.equal(view.redo(), true);
  assert.deepEqual(view.read(), expected);
});
