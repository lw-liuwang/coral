import type { ChangeSet, Text } from '@codemirror/state';

function surrogatePairs(text: string) {
  let pairs = 0;
  for (let index = 0; index < text.length - 1; index++) {
    const first = text.charCodeAt(index), second = text.charCodeAt(index + 1);
    if (first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff) pairs++;
  }
  return pairs;
}

export function changedCharacterCount(count: number, changes: ChangeSet, before: Text, after: Text) {
  changes.iterChanges((fromA, toA, fromB, toB) => {
    const removed = before.sliceString(Math.max(0, fromA - 1), Math.min(before.length, toA + 1));
    const inserted = after.sliceString(Math.max(0, fromB - 1), Math.min(after.length, toB + 1));
    count += toB - fromB - (toA - fromA) + surrogatePairs(removed) - surrogatePairs(inserted);
  });
  return count;
}
