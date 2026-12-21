import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, Text } from '@codemirror/state';
import { EditorSession, type LiveSnapshot, type SessionFrame, type SourceSelection } from '../src/editor-session.js';

const text = (value: string) => Text.of(value.split('\n'));
const caret = (offset: number, block = 0) => ({
  anchor: { path: [block, 0], offset }, focus: { path: [block, 0], offset },
});
const sourceCaret = (offset: number): SourceSelection => ({ anchor: offset, head: offset });
const live = (value: string, offset: number, original = '', display = value): LiveSnapshot => ({
  display: text(display), content: text(value), selection: caret(offset), context: { original, baseline: original },
});

function fixture(raw: string) {
  let time = 0, exports = 0;
  const values = new WeakMap<Text, string>();
  const session = new EditorSession({ raw, selection: sourceCaret(raw.length) }, snapshot => {
    exports++;
    const value = values.get(snapshot.content);
    assert.notEqual(value, undefined, 'Exporter received an unknown content version');
    return value!;
  }, () => time);
  const snapshot = (value: string, original = raw, offset = value.length, display = value) => {
    const result = live(value, offset, original, display);
    values.set(result.content, value);
    return result;
  };
  session.attachLive(snapshot(raw));
  return { session, snapshot, exports: () => exports, setTime: (value: number) => { time = value; } };
}

test('external import contexts remain owned copies even when supplied frozen', () => {
  for (const frozen of [false, true]) {
    let original = 'Original', baseline = 'Baseline', reads = 0;
    const context = { get original() { return original; }, get baseline() { reads++; return baseline; } };
    if (frozen) Object.freeze(context);
    const session = new EditorSession({ raw: original }, value => value.context.original + value.context.baseline);
    session.attachLive({ ...live('Body', 4), context });
    const retained = session.current().live!;
    assert.notEqual(retained.context, context);
    assert.ok(Object.isFrozen(retained.context));
    assert.equal(reads, 1);
    original = 'Changed'; baseline = 'Changed';
    assert.deepEqual(retained.context, { original: 'Original', baseline: 'Baseline' });
    assert.equal(reads, 1);
  }
});

test('live input, selection and dirty checks do not export Markdown and retain exact source checkpoints', () => {
  for (const raw of ['', '\uFEFFplain\r\n', '\uFEFF---\r\ntitle: 中文\r\n---\r\n\r\n**body**\r\n', 'last\rline', 'no ending']) {
    const model = fixture(raw), { session, snapshot } = model;
    const initial = session.current();
    assert.equal(session.materialize(), raw);
    session.commitLive(snapshot(raw + '中'), 'input.type');
    const edited = session.current();
    assert.equal(session.isDirty(), true);
    session.captureLiveSelection({ display: text('expanded display only'), selection: caret(raw.length + 1) });
    assert.equal(session.isDirty(), true);
    assert.equal(model.exports(), 0);
    assert.equal(session.undo(), initial);
    assert.equal(session.materialize(), raw);
    assert.equal(session.isDirty(), false);
    assert.ok(session.redo());
    assert.equal(session.materialize(), raw + '中');
    assert.equal(model.exports(), 1);
    assert.equal(session.materialize(edited), raw + '中');
    assert.equal(model.exports(), 2);
    session.captureLiveSelection({ display: text('another expansion'), selection: caret(raw.length + 1) });
    assert.equal(session.materialize(), raw + '中');
    assert.equal(model.exports(), 2);
  }
});

test('a saved frame acknowledges only its submitted content after later input', () => {
  const { session, snapshot, exports: exported } = fixture('A');
  session.commitLive(snapshot('AB'), 'input.type');
  const submitted = session.current();
  assert.equal(session.materialize(submitted), 'AB');
  session.closeGroup();
  session.commitLive(snapshot('ABC'), 'input.type');
  session.markSaved(submitted);
  assert.equal(session.isDirty(), true);
  assert.equal(session.materialize(submitted), 'AB');
  assert.equal(exported(), 1);
  assert.equal(session.undo(), submitted);
  assert.equal(session.isDirty(), false);
  assert.ok(session.redo());
  assert.equal(session.isDirty(), true);
  session.commitLive(snapshot('AB'), 'input');
  assert.equal(session.isDirty(), false);
  assert.equal(exported(), 1);
});

test('generated save acknowledgements retain submitted content across edits history and display changes', () => {
  const atoms = ['a', '中', '😀', 'e\u0301', '👩‍💻'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return (random >>> 8) % bound; };
    const original = (seed % 2 ? '\uFEFF' : '') + 'base' + ['\n', '\r\n', '\r'][seed % 3];
    const { session, snapshot } = fixture(original);
    const past: string[] = [], future: string[] = [];
    const retained: { frame: SessionFrame; raw: string }[] = [];
    let raw = original, saved = original;
    let pending: { frame: SessionFrame; raw: string } | undefined;
    const edit = (source: boolean, suffix: string) => {
      past.push(raw);
      future.length = 0;
      raw += suffix;
      session.closeGroup();
      if (source) {
        session.commitSource(raw, sourceCaret(EditorState.create({ doc: raw }).doc.length));
        session.attachLive(snapshot(raw));
      } else session.commitLive(snapshot(raw));
    };
    const submit = () => {
      assert.equal(pending, undefined);
      pending = { frame: session.current(), raw };
      assert.equal(session.materialize(pending.frame), pending.raw);
    };
    const acknowledge = () => {
      assert.ok(pending);
      session.markSaved(pending.frame);
      saved = pending.raw;
      pending = undefined;
    };
    const undo = () => {
      const expected = past.pop();
      assert.equal(Boolean(session.undo()), expected !== undefined);
      if (expected !== undefined) { future.push(raw); raw = expected; }
    };
    const redo = () => {
      const expected = future.pop();
      assert.equal(Boolean(session.redo()), expected !== undefined);
      if (expected !== undefined) { past.push(raw); raw = expected; }
    };
    const check = (step: number) => {
      const context = `seed=${seed}, step=${step}`;
      assert.equal(session.isDirty(), raw !== saved, context);
      assert.equal(session.materialize(), raw, context);
      if (pending) assert.equal(session.materialize(pending.frame), pending.raw, context);
      retained.push({ frame: session.current(), raw });
      for (const entry of retained.filter((_, index) => index % 17 === 0)) {
        assert.equal(session.materialize(entry.frame), entry.raw, context);
      }
    };
    edit(seed % 2 === 0, atoms[next(atoms.length)]);
    submit();
    edit(seed % 2 !== 0, atoms[next(atoms.length)]);
    acknowledge();
    check(-3);
    undo();
    check(-2);
    redo();
    check(-1);
    for (let step = 0; step < 120; step++) {
      const command = next(8);
      if (command < 2) edit(command === 1, atoms[next(atoms.length)]);
      else if (command === 2) undo();
      else if (command === 3) redo();
      else if (command === 4) session.captureLiveSelection({ display: text(`display-${seed}-${step}`), selection: caret(next(raw.length + 1)) });
      else if (command === 5 || command === 6) {
        if (pending) acknowledge();
        else submit();
      } else session.commitLive(snapshot(raw));
      check(step);
    }
    if (pending) { acknowledge(); check(120); }
    for (const entry of retained) assert.equal(session.materialize(entry.frame), entry.raw, `seed=${seed}`);
  }
});

test('source and live mode share history, exact bytes, selections and saved state', () => {
  const original = '\uFEFF---\r\ntitle: First\r\n---\r\n\r\nA\r\n';
  const first = original.replace('A\r\n', 'AB\r\n');
  const source = '\uFEFF---\r\ntitle: Second\r\n---\r\n\r\nAB\r\n';
  const final = source.replace('AB\r\n', 'ABC\r\n');
  const { session, snapshot, exports: exported } = fixture(original);
  session.commitLive(snapshot(first), 'input.type');
  assert.equal(exported(), 0);
  assert.equal(session.materialize(), first);
  session.captureSourceSelection({ anchor: 7, head: 2 });
  const beforeSource = session.current();
  session.commitSource(source, { anchor: 8, head: 3 }, 'input');
  session.attachLive(snapshot(source, source));
  const afterSource = session.current();
  session.commitLive(snapshot(final, source), 'input.type');
  assert.equal(session.undo(), afterSource);
  assert.equal(session.materialize(), source);
  assert.deepEqual(session.current().source?.selection, { anchor: 8, head: 3 });
  assert.equal(session.undo(), beforeSource);
  assert.equal(session.materialize(), first);
  assert.deepEqual(session.current().source?.selection, { anchor: 7, head: 2 });
  assert.ok(session.undo());
  assert.equal(session.materialize(), original);
  assert.equal(session.isDirty(), false);
  for (const expected of [first, source, final]) {
    assert.ok(session.redo());
    assert.equal(session.materialize(), expected);
  }
  assert.equal(session.redo(), undefined);
});

test('display drift and copied selections do not add history or change old frames', () => {
  const { session, snapshot, exports: exported } = fixture('AB');
  const supplied = snapshot('ABX');
  session.commitLive(supplied, 'input.type');
  const old = session.current();
  const originalPath = supplied.selection!.anchor.path;
  supplied.selection!.anchor.offset = 0;
  originalPath[0] = 7;
  assert.deepEqual(old.live?.selection, caret(3));
  assert.ok(Object.isFrozen(old.live?.selection?.anchor.path));
  assert.equal(session.materialize(old), 'ABX');
  const moved = { anchor: { path: [0, 0], offset: 2 }, focus: { path: [0, 0], offset: 1 } };
  session.captureLiveSelection({ display: text('expanded preview'), selection: moved });
  moved.anchor.path[0] = 99;
  assert.deepEqual(session.current().live?.selection, { anchor: { path: [0, 0], offset: 2 }, focus: { path: [0, 0], offset: 1 } });
  assert.equal(session.materialize(), 'ABX');
  assert.equal(exported(), 1);
  assert.deepEqual(old.live?.selection, caret(3));
  assert.ok(session.undo());
  assert.equal(session.materialize(), 'AB');
  assert.equal(session.undo(), undefined);
});

test('selection capture ignores content and context fields supplied by a full adapter snapshot', () => {
  const { session, snapshot, exports: exported } = fixture('AB');
  const before = session.current();
  session.captureLiveSelection(snapshot('uncommitted content', 'future import context', 1));
  assert.equal(session.current().live?.content, before.live?.content);
  assert.equal(session.current().live?.context.original, 'AB');
  assert.equal(session.materialize(), 'AB');
  assert.equal(exported(), 0);
  assert.equal(session.undo(), undefined);
  session.commitLive(snapshot('uncommitted content', 'future import context', 1));
  assert.ok(session.undo());
  assert.equal(session.materialize(), 'AB');
});

test('source selection-only capture preserves redo and cached live source', () => {
  const { session, snapshot, exports: exported } = fixture('A');
  session.commitLive(snapshot('AB'), 'input.type');
  const first = session.current();
  session.closeGroup();
  session.commitLive(snapshot('ABC'), 'input.type');
  assert.equal(session.undo(), first);
  assert.equal(session.materialize(), 'AB');
  const selection = { anchor: 2, head: 1 };
  session.captureSourceSelection(selection);
  selection.anchor = 0;
  assert.deepEqual(session.current().source, { raw: 'AB', selection: { anchor: 2, head: 1 } });
  assert.equal(session.materialize(), 'AB');
  assert.equal(exported(), 1);
  assert.ok(session.redo());
  assert.equal(session.materialize(), 'ABC');
  assert.equal(session.materialize(first), 'AB');
});

test('timeouts, replacement, no-op notifications and explicit boundaries split groups', () => {
  for (const gap of [0, 499, 500, 501, -1]) {
    for (const [kind, value, position] of [['input.type', 'AXYB', 3], ['delete.backward', 'AB', 1], ['delete.forward', 'AX', 2]] as const) {
      const { session, snapshot, setTime } = fixture('AB');
      session.attachLive(snapshot('AB', 'AB', 1));
      session.commitLive(snapshot('AXB', 'AB', 2), 'input.type');
      setTime(400);
      assert.equal(session.commitLive(snapshot('AXB', 'AB', 2), 'input.type'), false);
      setTime(gap);
      session.commitLive(snapshot(value, 'AB', position), kind);
      assert.ok(session.undo());
      assert.equal(session.materialize(), gap >= 0 && gap <= 500 ? 'AB' : 'AXB');
      let time = 0;
      const source = new EditorSession({ raw: 'AB', selection: sourceCaret(1) }, () => { throw new Error('Unexpected export'); }, () => time);
      source.commitSource('AXB', sourceCaret(2), 'input.type');
      time = gap;
      source.commitSource(value, sourceCaret(position), kind);
      assert.ok(source.undo());
      assert.equal(source.materialize(), gap >= 0 && gap <= 500 ? 'AB' : 'AXB');
    }
  }
  for (const boundary of ['selection', 'explicit', 'context', 'replacement']) {
    const { session, snapshot } = fixture('AB');
    session.commitLive(snapshot('ABX'), 'input.type');
    let next = snapshot('ABXY');
    if (boundary === 'selection') session.captureLiveSelection({ display: text('ABX'), selection: caret(0) });
    if (boundary === 'explicit') session.closeGroup();
    if (boundary === 'context') next = snapshot('ABXY', 'changed import context');
    if (boundary === 'replacement') session.captureLiveSelection({ display: text('ABX'), selection: { anchor: caret(1).anchor, focus: caret(2).focus } });
    session.commitLive(next, 'input.type');
    assert.ok(session.undo(), boundary);
    assert.equal(session.materialize(), 'ABX', boundary);
  }
});

test('attaching a live snapshot after source input starts a separate input group', () => {
  const { session, snapshot } = fixture('A');
  session.commitSource('AB', sourceCaret(2), 'input.type');
  session.attachLive(snapshot('AB'));
  session.commitLive(snapshot('ABC'), 'input.type');
  assert.ok(session.undo());
  assert.equal(session.materialize(), 'AB');
  assert.ok(session.undo());
  assert.equal(session.materialize(), 'A');
  assert.equal(session.undo(), undefined);
});

test('generated live and source bursts merge ordinary typing and deletion into one undo', () => {
  const units = ['a', '中', '😀', 'e\u0301'];
  const initialTokens = ['a', '中', '😀', 'e\u0301', 'b'];
  const initialCursor = 3, initial = initialTokens.join('');
  const initialOffset = initialTokens.slice(0, initialCursor).join('').length;
  const firstKinds = ['input.type', 'input.type', 'delete.backward', 'input.type', 'delete.backward', 'delete.forward', 'input.type'] as const;
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    for (const mode of ['live', 'source'] as const) {
      let random = seed;
      const next = (bound: number) => {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        return random % bound;
      };
      const model = mode === 'live' ? fixture(initial) : undefined;
      let time = 0;
      const session = model?.session ?? new EditorSession({ raw: initial, selection: sourceCaret(initialOffset) }, () => {
        throw new Error('Unexpected export');
      }, () => time);
      const expected = [...initialTokens];
      let cursor = initialCursor;
      if (mode === 'live') session.attachLive(model!.snapshot(initial, initial, initialOffset));
      for (let step = 0; step < 30; step++) {
        let kind: typeof firstKinds[number] = step < firstKinds.length ? firstKinds[step] : firstKinds[next(firstKinds.length)];
        if (kind === 'delete.backward' && cursor === 0 || kind === 'delete.forward' && cursor === expected.length) kind = 'input.type';
        if (kind === 'input.type') {
          expected.splice(cursor, 0, units[next(units.length)]);
          cursor++;
        } else if (kind === 'delete.backward') {
          expected.splice(--cursor, 1);
        } else expected.splice(cursor, 1);
        time += 25;
        model?.setTime(time);
        const value = expected.join('');
        const position = expected.slice(0, cursor).join('').length;
        if (mode === 'live') session.commitLive(model!.snapshot(value, initial, position), kind);
        else session.commitSource(value, sourceCaret(position), kind);
        assert.equal(session.materialize(), value, `seed=${seed}, mode=${mode}, step=${step}, kind=${kind}`);
      }
      const final = expected.join('');
      assert.ok(session.undo(), `seed=${seed}, mode=${mode}`);
      assert.equal(session.materialize(), initial, `seed=${seed}, mode=${mode}`);
      if (mode === 'live') assert.deepEqual(session.current().live?.selection, caret(initialOffset));
      else assert.deepEqual(session.current().source?.selection, sourceCaret(initialOffset));
      assert.equal(session.undo(), undefined, `seed=${seed}, mode=${mode}`);
      assert.ok(session.redo(), `seed=${seed}, mode=${mode}`);
      assert.equal(session.materialize(), final, `seed=${seed}, mode=${mode}`);
      assert.ok(session.undo(), `seed=${seed}, mode=${mode}`);
      const branch = initial.slice(0, initialOffset) + 'branch' + initial.slice(initialOffset);
      if (mode === 'live') session.commitLive(model!.snapshot(branch, initial, initialOffset + 6), 'input.type');
      else session.commitSource(branch, sourceCaret(initialOffset + 6), 'input.type');
      assert.equal(session.redo(), undefined, `seed=${seed}, mode=${mode}`);
      assert.equal(session.materialize(), branch, `seed=${seed}, mode=${mode}`);
      assert.ok(session.undo(), `seed=${seed}, mode=${mode}`);
      assert.equal(session.materialize(), initial, `seed=${seed}, mode=${mode}`);
    }
  }
});

test('generated selected replacements start one group with the following typing in either mode', () => {
  const atoms = ['a', '中', '😀', 'e\u0301', '👩‍💻'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % bound;
    };
    const tokens = Array.from({ length: 3 + next(8) }, () => atoms[next(atoms.length)]);
    const initial = tokens.join(''), before = initial + 'X';
    const start = next(tokens.length), end = start + 1 + next(tokens.length - start);
    const from = tokens.slice(0, start).join('').length, to = tokens.slice(0, end).join('').length;
    const inserted = ['R', ...Array.from({ length: 1 + next(5) }, () => atoms[next(atoms.length)])];
    for (const mode of ['live', 'source'] as const) for (const backward of [false, true]) {
      const { session, snapshot, setTime } = fixture(initial);
      const commit = (raw: string, position: number) => mode === 'live'
        ? session.commitLive(snapshot(raw, initial, position), 'input.type')
        : session.commitSource(raw, sourceCaret(position), 'input.type');
      commit(before, before.length);
      const anchor = backward ? to : from, head = backward ? from : to;
      if (mode === 'live') session.captureLiveSelection({ display: text(before),
        selection: { anchor: caret(anchor).anchor, focus: caret(head).focus } });
      else session.captureSourceSelection({ anchor, head });
      let replacement = '';
      for (const [index, atom] of inserted.entries()) {
        replacement += atom;
        setTime(25 * (index + 1));
        commit(before.slice(0, from) + replacement + before.slice(to), from + replacement.length);
      }
      const final = before.slice(0, from) + replacement + before.slice(to);
      const context = `seed=${seed}, mode=${mode}, backward=${backward}`;
      assert.equal(session.materialize(), final, context);
      assert.ok(session.undo(), context);
      assert.equal(session.materialize(), before, context);
      if (mode === 'live') assert.deepEqual(session.current().live?.selection,
        { anchor: caret(anchor).anchor, focus: caret(head).focus }, context);
      else assert.deepEqual(session.current().source?.selection, { anchor, head }, context);
      assert.ok(session.undo(), context);
      assert.equal(session.materialize(), initial, context);
      assert.equal(session.undo(), undefined, context);
      assert.ok(session.redo(), context);
      assert.equal(session.materialize(), before, context);
      assert.ok(session.redo(), context);
      assert.equal(session.materialize(), final, context);
    }
  }
});

test('source typing and deletion bursts preserve directional selections and clear redo on branches', () => {
  for (const kind of ['input.type', 'delete.backward', 'delete.forward']) {
    const raw = kind === 'input.type' ? 'AB' : 'AXYB';
    const start = kind === 'delete.backward' ? 3 : 1;
    const session = new EditorSession({ raw, selection: sourceCaret(start) }, () => { throw new Error('Unexpected export'); });
    if (kind === 'input.type') {
      session.commitSource('AXB', sourceCaret(2), kind);
      session.commitSource('AXYB', sourceCaret(3), kind);
    } else if (kind === 'delete.backward') {
      session.commitSource('AXB', sourceCaret(2), kind);
      session.commitSource('AB', sourceCaret(1), kind);
    } else {
      session.commitSource('AYB', sourceCaret(1), kind);
      session.commitSource('AB', sourceCaret(1), kind);
    }
    const final = session.current();
    assert.ok(session.undo());
    assert.equal(session.materialize(), raw);
    assert.deepEqual(session.current().source?.selection, sourceCaret(start));
    assert.equal(session.undo(), undefined);
    assert.equal(session.redo(), final);
    assert.ok(session.undo());
    session.commitSource('branch', { anchor: 4, head: 1 });
    assert.equal(session.redo(), undefined);
    assert.ok(session.undo());
    assert.equal(session.materialize(), raw);
  }
});

test('source bursts after CRLF or CR prefixes use CodeMirror selection coordinates and undo once', () => {
  for (const separator of ['\r\n', '\r', '\n']) {
    const raw = ['---', 'title: 中文', '---', '', 'A'].join(separator);
    let source = EditorState.create({ doc: raw });
    source = source.update({ selection: { anchor: source.doc.length } }).state;
    const selection = source.selection.main;
    const session = new EditorSession({ raw, selection }, () => { throw new Error('Unexpected export'); });
    for (const insert of ['中', '😀', 'e\u0301']) {
      const anchor = source.selection.main.head;
      source = source.update({ changes: { from: anchor, insert }, selection: { anchor: anchor + insert.length } }).state;
      session.commitSource(source.sliceDoc(), source.selection.main, 'input.type');
    }
    const edited = raw.replace(/\r\n?/g, '\n') + '中😀e\u0301';
    assert.equal(session.materialize(), edited);
    assert.ok(session.undo());
    assert.equal(session.materialize(), raw, JSON.stringify(separator));
    assert.deepEqual(session.current().source?.selection, { anchor: selection.anchor, head: selection.head });
    assert.equal(session.undo(), undefined);
    assert.ok(session.redo());
    assert.equal(session.materialize(), edited);
  }
});

test('source compositions stay atomic across slow updates and selection changes and separate later input', () => {
  for (const raw of ['Before\nTail', '\uFEFFBefore\r\nTail', '']) {
    for (const gap of [0, 501, 60000, -1]) {
      let time = 0;
      const session = new EditorSession({ raw, selection: sourceCaret(raw.length) }, () => { throw new Error('Unexpected export'); }, () => time);
      session.beginSourceComposition();
      session.commitSource(raw + '中', sourceCaret(raw.length + 1), 'input.type.compose.start');
      session.captureSourceSelection({ anchor: raw.length, head: raw.length + 1 });
      time = gap;
      session.commitSource(raw + '中文', sourceCaret(raw.length + 2), 'input.type.compose');
      session.endSourceComposition();
      assert.ok(session.undo());
      assert.equal(session.materialize(), raw);
      assert.equal(session.undo(), undefined);
      assert.ok(session.redo());
      assert.equal(session.materialize(), raw + '中文');
      session.beginSourceComposition();
      session.commitSource(raw + '中文第', sourceCaret(raw.length + 3), 'input.type.compose.start');
      time += gap;
      session.commitSource(raw + '中文第二次', sourceCaret(raw.length + 5), 'input.type.compose');
      session.endSourceComposition();
      session.commitSource(raw + '中文第二次x', sourceCaret(raw.length + 6), 'input.type');
      assert.ok(session.undo());
      assert.equal(session.materialize(), raw + '中文第二次');
      assert.ok(session.undo());
      assert.equal(session.materialize(), raw + '中文');
      assert.ok(session.undo());
      assert.equal(session.materialize(), raw);
      assert.ok(session.redo());
      assert.equal(session.materialize(), raw + '中文');
      assert.ok(session.redo());
      assert.equal(session.materialize(), raw + '中文第二次');
      assert.ok(session.redo());
      assert.equal(session.materialize(), raw + '中文第二次x');
    }
  }
});

test('source composition includes the initial selected-line deletion and delayed first flush but excludes ordinary changes', () => {
  for (const raw of ['Before\nTail', '\uFEFFBefore\r\nTail', 'Before\rTail']) {
    for (const gap of [0, 501, 60000]) {
      let time = 0;
      const session = new EditorSession({ raw, selection: { anchor: 0, head: raw.length } }, () => { throw new Error('Unexpected export'); }, () => time);
      session.beginSourceComposition();
      session.commitSource('', sourceCaret(0), 'input');
      session.endSourceComposition();
      time = gap;
      session.commitSource('中文', sourceCaret(2), 'input.type.compose.start');
      assert.ok(session.undo());
      assert.equal(session.materialize(), raw);
      assert.equal(session.undo(), undefined);
      assert.ok(session.redo());
      session.commitSource('中文x', sourceCaret(3), 'input.type');
      session.beginSourceComposition();
      session.endSourceComposition();
      session.commitSource('中文x第', sourceCaret(4), 'input.type.compose.start');
      assert.ok(session.undo());
      assert.equal(session.materialize(), '中文x');
      assert.ok(session.undo());
      assert.equal(session.materialize(), '中文');
      assert.ok(session.undo());
      assert.equal(session.materialize(), raw);
    }
  }
});

test('CodeMirror composition starts separate groups when the input context sends no DOM start event', () => {
  const session = new EditorSession({ raw: 'Before', selection: sourceCaret(6) }, () => { throw new Error('Unexpected export'); });
  session.commitSource('Before中', sourceCaret(7), 'input.type.compose.start');
  session.commitSource('Before中文', sourceCaret(8), 'input.type.compose');
  session.commitSource('Before中文第', sourceCaret(9), 'input.type.compose.start');
  session.commitSource('Before中文第二', sourceCaret(10), 'input.type.compose');
  assert.ok(session.undo());
  assert.equal(session.materialize(), 'Before中文');
  assert.ok(session.undo());
  assert.equal(session.materialize(), 'Before');
});

test('generated alternating source and live bursts retain every checkpoint through undo redo and branches', () => {
  const units = ['a', '中', '😀', 'e\u0301', '\ud83d'];
  for (let seed = 1; seed <= Number(process.env.CORAL_PROPERTY_CASES ?? 100); seed++) {
    let random = seed;
    const next = (bound: number) => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random % bound; };
    const original = (seed % 2 ? '\uFEFF' : '') + (seed % 3 ? 'base\r\n' : 'base\n');
    const { session, snapshot, setTime, exports: exported } = fixture(original);
    let raw = original, time = 0;
    const past: string[] = [], future: string[] = [];
    const retained: { frame: SessionFrame; raw: string }[] = [{ frame: session.current(), raw }];
    for (let step = 0; step < 48; step++) {
      const context = `seed=${seed}, step=${step}`;
      const command = next(6);
      if (command === 0 && past.length) {
        future.push(raw); raw = past.pop()!;
        assert.ok(session.undo(), context);
      } else if (command === 1 && future.length) {
        past.push(raw); raw = future.pop()!;
        assert.ok(session.redo(), context);
      } else {
        session.closeGroup();
        past.push(raw); future.length = 0;
        const mode = next(2), count = 1 + next(4);
        if (mode === 0) session.attachLive(snapshot(raw, raw));
        else session.captureSourceSelection(sourceCaret(EditorState.create({ doc: raw }).doc.length));
        const baseline = raw, beforeExports = exported();
        for (let index = 0; index < count; index++) {
          raw += units[next(units.length)];
          setTime(time += 25);
          if (mode === 0) session.commitLive(snapshot(raw, baseline), 'input.type');
          else session.commitSource(raw, sourceCaret(EditorState.create({ doc: raw }).doc.length), 'input.type');
        }
        assert.equal(exported(), beforeExports, context);
      }
      assert.equal(session.materialize(), raw, context);
      retained.push({ frame: session.current(), raw });
      for (const entry of retained.filter((_, index) => index % 11 === 0)) assert.equal(session.materialize(entry.frame), entry.raw, context);
    }
    while (past.length) {
      future.push(raw); raw = past.pop()!;
      assert.ok(session.undo(), `seed=${seed}`);
      assert.equal(session.materialize(), raw, `seed=${seed}`);
    }
    assert.equal(session.undo(), undefined);
    while (future.length) {
      raw = future.pop()!;
      assert.ok(session.redo(), `seed=${seed}`);
      assert.equal(session.materialize(), raw, `seed=${seed}`);
    }
    assert.equal(session.redo(), undefined);
  }
});
