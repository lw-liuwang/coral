import { ChangeSet, Text } from '@codemirror/state';

export interface EditorSourceState {
  filtered: Text;
  normalized: Text;
  projection: ChangeSet;
}

export interface EditorSourceUpdate {
  state: EditorSourceState;
  changes: ChangeSet;
}

function trimmedLength(raw: Text, direction: 1 | -1) {
  let length = 0;
  const iterator = raw.iter(direction);
  while (!iterator.next().done) {
    const value = iterator.value;
    for (let offset = 0; offset < value.length; offset++) {
      const character = value[direction === 1 ? offset : value.length - offset - 1];
      if (character !== ' ' && character !== '\t' && character !== '\n') return length;
      length++;
    }
  }
  return length;
}

export function normalizeEditorSource(
  raw: Text,
  filtered: Text,
  filteredChanges: ChangeSet,
  before?: EditorSourceState,
): EditorSourceUpdate {
  const from = trimmedLength(raw, 1);
  const rawTo = Math.max(from, raw.length - trimmedLength(raw, -1));
  const to = filtered.length - (raw.length - rawTo);
  const projection = ChangeSet.of([
    { from: 0, to: from },
    { from: to, to: filtered.length, insert: '\n' },
  ], filtered.length, '\n');
  let changes = before
    ? before.projection.invert(before.filtered).compose(filteredChanges).compose(projection)
    : ChangeSet.of({ from: 0, insert: filtered }, 0, '\n').compose(projection);
  let normalized = changes.apply(before?.normalized ?? Text.empty);
  if (before && normalized.eq(before.normalized)) {
    normalized = before.normalized;
    changes = ChangeSet.empty(normalized.length);
  }
  return { state: { filtered, normalized, projection }, changes };
}
