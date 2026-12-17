import { ChangeSet, type Text, type TextIterator } from '@codemirror/state';

function commonTextLength(before: TextIterator, after: TextIterator, reverse = false) {
  let matched = 0;
  let oldOffset = 0;
  let newOffset = 0;
  for (;;) {
    if (oldOffset === before.value.length) {
      if (before.next().done) return matched;
      oldOffset = 0;
    }
    if (newOffset === after.value.length) {
      if (after.next().done) return matched;
      newOffset = 0;
    }
    const length = Math.min(before.value.length - oldOffset, after.value.length - newOffset);
    for (let index = 0; index < length; index++) {
      const oldIndex = reverse ? before.value.length - oldOffset - index - 1 : oldOffset + index;
      const newIndex = reverse ? after.value.length - newOffset - index - 1 : newOffset + index;
      if (before.value.charCodeAt(oldIndex) !== after.value.charCodeAt(newIndex)) return matched + index;
    }
    matched += length;
    oldOffset += length;
    newOffset += length;
  }
}

export function minimalSourceChange(before: Text, after: Text, changes: ChangeSet): ChangeSet {
  if (changes.empty) return changes;
  let from = before.length;
  let endA = 0;
  let endB = 0;
  changes.iterChangedRanges((fromA, toA, _fromB, toB) => {
    from = Math.min(from, fromA);
    endA = toA;
    endB = toB;
  });
  const equalLength = before.length === after.length;
  from += commonTextLength(before.iterRange(from, equalLength ? endA : before.length),
    after.iterRange(from, equalLength ? endB : after.length));
  if (equalLength && from === endA) return ChangeSet.empty(before.length);
  const knownSuffix = Math.min(before.length - endA, before.length - from, after.length - from);
  const toA = before.length - knownSuffix;
  const toB = after.length - knownSuffix;
  const suffix = commonTextLength(before.iterRange(toA, from), after.iterRange(toB, from), true);
  return ChangeSet.of({ from, to: toA - suffix, insert: after.slice(from, toB - suffix) }, before.length, '\n');
}
