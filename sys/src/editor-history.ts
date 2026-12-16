import { invertedEffects } from '@codemirror/commands';
import { ChangeSet, StateEffect, StateField, Text, Transaction, type ChangeSpec } from '@codemirror/state';
import DiffMatchPatch from 'diff-match-patch';

export interface LiveEditorSnapshot {
  html: string;
  selection?: {
    anchor: { path: number[]; offset: number };
    focus: { path: number[]; offset: number };
  };
  original: string;
  baseline: string;
}

export type LiveSnapshotContext = Omit<LiveEditorSnapshot, 'html'>;

export interface PersistentLiveSnapshot {
  display: Text;
  context: LiveSnapshotContext;
}

export type LiveDisplayEffect =
  | { kind: 'patch'; before: Text; snapshot: PersistentLiveSnapshot; displayChanges: ChangeSet }
  | { kind: 'replace'; snapshot: PersistentLiveSnapshot | null };

interface SnapshotPatch {
  changes: ChangeSet;
  display: ChangeSet;
  context: LiveSnapshotContext | null;
}

interface SnapshotFrame {
  snapshot: LiveEditorSnapshot | null;
  history: Text;
  display: Text;
  drift: ChangeSet;
}

interface SnapshotReduction {
  before: SnapshotFrame;
  after: SnapshotFrame;
  changes: ChangeSet;
  snapshotUpdated: boolean;
}

export const setLiveSnapshot = StateEffect.define<LiveEditorSnapshot | null>();
export const setLiveDisplay = StateEffect.define<LiveDisplayEffect>();
const restoreLiveSnapshot = StateEffect.define<SnapshotPatch>();
const snapshotDisplays = new WeakMap<LiveEditorSnapshot, Text>();
const legacySnapshotDisplays = new WeakMap<LiveEditorSnapshot, { html: string; display: Text }>();
const reductions = new WeakMap<Transaction, SnapshotReduction>();
const htmlDiffer = new DiffMatchPatch();
htmlDiffer.Diff_Timeout = 0;

export function liveSnapshotDisplay(snapshot: LiveEditorSnapshot | null): Text {
  if (!snapshot) return Text.empty;
  const managed = snapshotDisplays.get(snapshot);
  if (managed) return managed;
  const html = snapshot.html;
  const previous = legacySnapshotDisplays.get(snapshot);
  if (previous?.html === html) return previous.display;
  const display = Text.of(html.split('\n'));
  legacySnapshotDisplays.set(snapshot, { html, display });
  return display;
}

function publicSnapshot(snapshot: PersistentLiveSnapshot | null): LiveEditorSnapshot | null {
  if (!snapshot) return null;
  const { context } = snapshot;
  let pendingDisplay = snapshot.display;
  let html: string | undefined;
  const value = {
    ...context,
    get html() { return html ??= pendingDisplay.toString(); },
    set html(value: string) { html = value; pendingDisplay = Text.empty; snapshotDisplays.delete(this); },
  };
  snapshotDisplays.set(value, pendingDisplay);
  return value;
}

export function markdownChange(before: string, after: string) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let to = before.length;
  let end = after.length;
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--;
    end--;
  }
  return { from, to, insert: after.slice(from, end) };
}

function htmlChanges(before: string, after: string) {
  if (before === after) return ChangeSet.empty(before.length);
  const change = markdownChange(before, after);
  if (!/[<>]/.test(before.slice(change.from, change.to) + change.insert)) return ChangeSet.of(change, before.length, '\n');
  const parts: string[] = [];
  const tokens = new Map<string, number>();
  const encode = (source: string) => source.split(/(?=<)|(?<=>)/).map(part => {
    let token = tokens.get(part);
    if (token === undefined) {
      token = parts.length;
      tokens.set(part, token);
      parts.push(part);
    }
    return String.fromCharCode(token);
  }).join('');
  const encodedBefore = encode(before);
  const encodedAfter = encode(after);
  const changes: ChangeSpec[] = [];
  let from = 0;
  if (parts.length > 65536) return ChangeSet.of(markdownChange(before, after), before.length, '\n');
  const removed: string[] = [];
  const inserted: string[] = [];
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, inserted.length); index++) {
      const previous = removed[index] ?? '';
      const change = markdownChange(previous, inserted[index] ?? '');
      changes.push({ from: from + change.from, to: from + change.to, insert: change.insert });
      from += previous.length;
    }
    removed.length = inserted.length = 0;
  };
  for (const [operation, text] of htmlDiffer.diff_main(encodedBefore, encodedAfter, false, Date.now() + 50)) {
    const decoded = text.split('').map(token => parts[token.charCodeAt(0)]);
    if (operation === 0) {
      flush();
      from += decoded.reduce((length, part) => length + part.length, 0);
    } else {
      const target = operation === -1 ? removed : inserted;
      for (const part of decoded) target.push(part);
    }
  }
  flush();
  return ChangeSet.of(changes, before.length, '\n');
}

function changesBetweenDisplays(before: Text, after: Text) {
  if (before === after) return ChangeSet.empty(before.length);
  if (!before.length || !after.length) return ChangeSet.of({ from: 0, to: before.length, insert: after }, before.length, '\n');
  return htmlChanges(before.toString(), after.toString());
}

function nextSnapshot(transaction: Transaction): SnapshotReduction {
  const previous = reductions.get(transaction);
  if (previous) return previous;
  const snapshot = transaction.startState.field(liveSnapshot);
  const stored = transaction.startState.field(historyHTML);
  const display = liveSnapshotDisplay(snapshot);
  const before = stored.snapshot === snapshot && stored.display === display ? stored : {
    snapshot,
    history: stored.history,
    display,
    drift: changesBetweenDisplays(stored.history, display),
  };
  let after = before;
  let changes = ChangeSet.empty(before.history.length);
  let updated = false;
  const historical = transaction.annotation(Transaction.addToHistory) !== false;
  for (const effect of transaction.effects) {
    let snapshot: LiveEditorSnapshot | null;
    let display: Text;
    let displayChanges: ChangeSet;
    if (effect.is(setLiveSnapshot)) {
      snapshot = effect.value;
      display = liveSnapshotDisplay(snapshot);
      displayChanges = changesBetweenDisplays(after.display, display);
    } else if (effect.is(setLiveDisplay)) {
      const update = effect.value;
      snapshot = publicSnapshot(update.snapshot);
      display = update.snapshot?.display ?? Text.empty;
      displayChanges = update.kind === 'patch' && update.before === after.display
        ? update.displayChanges : changesBetweenDisplays(after.display, display);
    } else if (effect.is(restoreLiveSnapshot)) {
      const restore = effect.value;
      const history = restore.changes.apply(after.history);
      const display = restore.context ? restore.display.apply(history) : Text.empty;
      changes = changes.compose(restore.changes);
      after = {
        snapshot: publicSnapshot(restore.context && { display, context: restore.context }),
        history,
        display,
        drift: restore.display,
      };
      updated = true;
      continue;
    } else continue;
    const drift = after.drift.compose(displayChanges);
    if (historical) changes = changes.compose(drift);
    after = {
      snapshot,
      history: historical ? display : after.history,
      display,
      drift: historical ? ChangeSet.empty(display.length) : drift,
    };
    updated = true;
  }
  if (transaction.docChanged && !updated) {
    changes = changes.compose(changesBetweenDisplays(after.history, Text.empty));
    after = { snapshot: null, history: Text.empty, display: Text.empty, drift: ChangeSet.empty(0) };
  }
  const result = { before, after, changes, snapshotUpdated: updated || transaction.docChanged };
  reductions.set(transaction, result);
  return result;
}

export const liveSnapshot: StateField<LiveEditorSnapshot | null> = StateField.define<LiveEditorSnapshot | null>({
  create: () => null,
  update: (snapshot, transaction) => {
    const result = nextSnapshot(transaction);
    return result.snapshotUpdated ? result.after.snapshot : snapshot;
  },
});

const historyHTML: StateField<SnapshotFrame> = StateField.define<SnapshotFrame>({
  create: state => {
    const snapshot = state.field(liveSnapshot);
    const display = liveSnapshotDisplay(snapshot);
    return { snapshot, history: display, display, drift: ChangeSet.empty(display.length) };
  },
  update: (_frame, transaction) => nextSnapshot(transaction).after,
});

export const liveSnapshotHistory = [
  liveSnapshot,
  historyHTML,
  invertedEffects.of(transaction => {
    const { before, after, changes } = nextSnapshot(transaction);
    if (before.snapshot === after.snapshot && before.history.eq(after.history)) return [];
    const context = before.snapshot && {
      selection: before.snapshot.selection,
      original: before.snapshot.original,
      baseline: before.snapshot.baseline,
    };
    return [restoreLiveSnapshot.of({
      changes: changes.invert(before.history),
      display: before.drift,
      context,
    })];
  }),
];
