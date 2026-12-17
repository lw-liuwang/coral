import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, Text } from '@codemirror/state';
import { EditorSession, type LiveSnapshot } from '../src/editor-session.js';

const text = (value: string) => Text.of(value.split('\n'));

function fixture(raw: string) {
  const values = new WeakMap<Text, string>();
  const session = new EditorSession({ raw }, snapshot => {
    const value = values.get(snapshot.content);
    assert.notEqual(value, undefined);
    return value!;
  });
  const capture = (value: string, offset: number, display = value): LiveSnapshot => {
    const snapshot = { display: text(display), content: text(value), context: { original: raw, baseline: raw },
      selection: { anchor: { path: [0, 0], offset }, focus: { path: [0, 0], offset: 0 } } };
    values.set(snapshot.content, value);
    return snapshot;
  };
  session.attachLive(capture(raw, raw.length));
  return { session, capture };
}

test('generated whole-source and live replacements retain Unicode histories and clear redo only on edits', () => {
  const atoms = ['', 'a', '中', '😀', '\ud83d', '\ude00', '\r', '\n', '\r\n', '\u00a0', '\u200b', '**', 'e\u0301'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return (random >>> 8) % bound; };
    const value = () => Array.from({ length: next(6) }, () => atoms[next(atoms.length)]).join('');
    let expected = value();
    const { session, capture } = fixture(expected);
    const past: string[] = [], future: string[] = [];
    const retained: { snapshot: LiveSnapshot; raw: string }[] = [];
    for (let step = 0; step < 100; step++) {
      const action = next(6);
      if (action === 0 || action === 1) {
        const from = action === 0 ? past : future, to = action === 0 ? future : past;
        const previous = from.pop();
        assert.equal(Boolean(action === 0 ? session.undo() : session.redo()), previous !== undefined);
        if (previous !== undefined) { to.push(expected); expected = previous; }
      } else if (action === 2 || action === 3) {
        const updated = value();
        if (updated !== expected) { past.push(expected); future.length = 0; }
        session.closeGroup();
        if (action === 2) {
          const selection = { anchor: EditorState.create({ doc: updated }).doc.length, head: 0 };
          session.commitSource(updated, selection);
          assert.deepEqual(session.current().source?.selection, selection);
        } else {
          if (!session.current().live) session.attachLive(capture(expected, expected.length));
          const snapshot = capture(updated, updated.length);
          session.commitLive(snapshot);
          retained.push({ snapshot, raw: updated });
        }
        expected = updated;
      } else if (session.current().live) {
        session.captureLiveSelection({ display: text(`<p class="expanded-${step}">${expected}</p>\r\n`),
          selection: { anchor: { path: [0, 0], offset: step % 3 }, focus: { path: [0, 0], offset: 0 } } });
      } else session.captureSourceSelection({ anchor: 0, head: EditorState.create({ doc: expected }).doc.length });
      assert.equal(session.materialize(), expected, `seed=${seed}, step=${step}`);
    }
    for (const { snapshot, raw } of retained) {
      const independent = new EditorSession({ raw: 'other' }, candidate => {
        assert.equal(candidate.context.original, snapshot.context.original);
        assert.ok(candidate.content.eq(snapshot.content));
        return raw;
      });
      independent.commitLive(snapshot);
      assert.equal(independent.materialize(), raw);
    }
  }
});

test('multiple source ranges and later live content restore exact documents and selection directions', () => {
  const original = 'abc\n中文\nXYZ';
  const { session, capture } = fixture(original);
  const initial = session.current();
  const source = EditorState.create({ doc: original }).update({
    changes: [{ from: 0, to: 1, insert: '😀' }, { from: 4, to: 6, insert: '改' }, { from: 7, to: 10, insert: '' }],
  }).newDoc.toString();
  assert.equal(source, '😀bc\n改\n');
  session.commitSource(source, { anchor: 6, head: 1 });
  const sourceFrame = session.current();
  assert.deepEqual(sourceFrame.source?.selection, { anchor: 6, head: 1 });
  const live = capture('A\r\nB', 4, '<p>A\r\nB</p>');
  session.commitLive(live);
  const final = session.current();
  assert.equal(session.materialize(), 'A\r\nB');
  assert.deepEqual(final.live?.selection, live.selection);
  assert.equal(session.undo(), sourceFrame);
  assert.equal(session.materialize(), '😀bc\n改\n');
  assert.equal(session.undo(), initial);
  assert.equal(session.materialize(), original);
  assert.equal(session.redo(), sourceFrame);
  assert.equal(session.redo(), final);
  assert.equal(session.materialize(), 'A\r\nB');
  assert.deepEqual(session.current().live?.selection, live.selection);
});

test('display drift at both ends of a long note survives history without changing retained frames', () => {
  const raw = 'body\n'.repeat(1600);
  const { session, capture } = fixture(raw);
  const original = session.current();
  const expanded = text('<p class="expanded">First</p>\n' + '<p>body</p>\n'.repeat(1600) + '<p class="expanded">Last</p>');
  session.captureLiveSelection({ display: expanded, selection: { anchor: { path: [1601, 0], offset: 2 }, focus: { path: [0, 0], offset: 1 } } });
  const beforeEdit = session.current();
  assert.equal(beforeEdit.live?.display, expanded);
  assert.equal(session.undo(), undefined);
  session.commitLive(capture(raw + 'edited', raw.length + 6));
  const edited = session.current();
  assert.equal(session.undo(), beforeEdit);
  assert.equal(session.current().live?.display, expanded);
  assert.equal(session.materialize(), raw);
  session.captureLiveSelection({ display: text('Later display'), selection: undefined });
  assert.equal(session.redo(), edited);
  assert.equal(session.materialize(), raw + 'edited');
  assert.equal(session.materialize(original), raw);
  assert.equal(beforeEdit.live?.display, expanded);
});
