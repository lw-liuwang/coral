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

interface SnapshotPatch {
  changes: ChangeSet;
  display: ChangeSet;
  context: Omit<LiveEditorSnapshot, 'html'> | null;
}

export const setLiveSnapshot = StateEffect.define<LiveEditorSnapshot | null>();
const restoreLiveSnapshot = StateEffect.define<SnapshotPatch>();
const htmlDiffer = new DiffMatchPatch();
htmlDiffer.Diff_Timeout = 0;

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

function nextSnapshot(snapshot: LiveEditorSnapshot | null, transaction: Transaction): { snapshot: LiveEditorSnapshot | null; html: Text } {
  let html = transaction.startState.field(historyHTML);
  let updated = false;
  for (const effect of transaction.effects) {
    if (effect.is(setLiveSnapshot)) {
      snapshot = effect.value;
      if (transaction.annotation(Transaction.addToHistory) !== false) html = Text.of((snapshot?.html ?? '').split('\n'));
      updated = true;
    } else if (effect.is(restoreLiveSnapshot)) {
      const { changes, display, context } = effect.value;
      html = changes.apply(html);
      snapshot = context && {
        ...context,
        html: display.apply(html).toString(),
      };
      updated = true;
    }
  }
  return transaction.docChanged && !updated ? { snapshot: null, html: Text.empty } : { snapshot, html };
}

export const liveSnapshot: StateField<LiveEditorSnapshot | null> = StateField.define<LiveEditorSnapshot | null>({
  create: () => null,
  update: (snapshot, transaction) => nextSnapshot(snapshot, transaction).snapshot,
});

const historyHTML: StateField<Text> = StateField.define<Text>({
  create: state => Text.of((state.field(liveSnapshot)?.html ?? '').split('\n')),
  update: (_html, transaction) => nextSnapshot(transaction.startState.field(liveSnapshot), transaction).html,
});

export const liveSnapshotHistory = [
  liveSnapshot,
  historyHTML,
  invertedEffects.of(transaction => {
    const before = transaction.startState.field(liveSnapshot);
    const after = nextSnapshot(before, transaction);
    const beforeHTML = transaction.startState.field(historyHTML);
    if (before === after.snapshot && beforeHTML.eq(after.html)) return [];
    const html = beforeHTML.toString();
    const updatedHTML = after.html.toString();
    const context = before && {
      selection: before.selection,
      original: before.original,
      baseline: before.baseline,
    };
    return [restoreLiveSnapshot.of({
      changes: htmlChanges(updatedHTML, html),
      display: htmlChanges(html, before?.html ?? ''),
      context,
    })];
  }),
];
