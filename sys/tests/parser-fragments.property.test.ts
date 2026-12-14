import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, type ChangeDesc } from '@codemirror/state';
import { DocInput } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { TreeFragment, type PartialParse, type Tree } from '@lezer/common';

const parser = yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }).language.parser;
const kinds = ['plain', 'marks', 'tables'] as const;
const modes = ['string', 'DocInput'] as const;
type Edit = { from: number; to?: number; insert: string };

function fixture(kind: typeof kinds[number], sections: number, seed: number) {
  const body = kind === 'plain' ? 'Plain prose 中文😀 without inline markup. '.repeat(4) + '\n\n'
    : kind === 'marks' ? 'A **formatted** paragraph with *emphasis*, ~~strike~~ and [a link](https://example.org). 中文😀\n\n'
    : '| Name | Value |\n| --- | --- |\n| 中文😀 | cell |\n\n';
  return '---\ntitle: Fixture ' + seed + '\ncustom: keep\n---\n'
    + Array.from({ length: sections }, (_, index) => '## Section ' + index + '\n\n' + body).join('') + '\nEnd.\n';
}

function input(state: EditorState, mode: typeof modes[number]) {
  return mode === 'string' ? state.doc.toString() : new DocInput(state.doc);
}

function shape(tree: Tree) {
  const result: [string, number, number][] = [];
  const cursor = tree.cursor();
  do { result.push([cursor.name, cursor.from, cursor.to]); } while (cursor.next());
  return result;
}

function changeFragments(fragments: readonly TreeFragment[], changes: ChangeDesc) {
  const ranges: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => ranges.push({ fromA, toA, fromB, toB }));
  return TreeFragment.applyChanges(fragments, ranges);
}

function prefixTrees(tree: Tree, end: number) {
  const result = new Map<string, Tree>();
  tree.iterate({ enter(ref) {
    if (ref.name === 'Document' || ref.node.parent?.name !== 'Document') return;
    if (ref.name !== 'Frontmatter' && ref.to <= end && ref.tree) result.set(`${ref.name}:${ref.from}:${ref.to}`, ref.tree);
    return false;
  } });
  return result;
}

function finish(partial: PartialParse, label: string) {
  for (let advances = 0; advances < 100000; advances++) {
    const tree = partial.advance();
    if (tree) return tree;
  }
  assert.fail(label + ': parser did not complete within the operation guard');
}

test('long mixed Markdown retains remote block trees after tail insertion and deletion', { timeout: 30000 }, async t => {
  for (const [seed, kind] of kinds.entries()) for (const mode of modes) for (const text of ['中', '文😀', '\n']) {
    const label = `seed=${seed} kind=${kind} input=${mode} text=${JSON.stringify(text)}`;
    await t.test(label, () => {
      const source = fixture(kind, 1600, seed);
      let state = EditorState.create({ doc: source });
      let tree = parser.parse(input(state, mode));
      const end = source.indexOf('## Section 100\n');
      const before = prefixTrees(tree, end);
      assert.ok(before.size > 0, label + ' action=initial: non-null remote block trees exist');
      const inserted = state.update({ changes: { from: source.length, insert: text } });
      tree = parser.parse(input(inserted.state, mode), changeFragments(TreeFragment.addTree(tree), inserted.changes));
      state = inserted.state;
      assert.equal(state.doc.toString(), source + text, label + ' action=insert: exact source');
      assert.deepEqual(shape(tree), shape(parser.parse(source + text)), label + ' action=insert: independent fresh syntax');
      const afterInsert = prefixTrees(tree, end);
      const deleted = state.update({ changes: { from: source.length, to: source.length + text.length } });
      tree = parser.parse(input(deleted.state, mode), changeFragments(TreeFragment.addTree(tree), deleted.changes));
      assert.equal(deleted.newDoc.toString(), source, label + ' action=delete: exact original source');
      assert.deepEqual(shape(tree), shape(parser.parse(source)), label + ' action=delete: independent fresh syntax');
      const afterDelete = prefixTrees(tree, end);
      assert.ok([...before].some(([span, old]) => afterInsert.get(span) === old), label + ' action=insert: remote tree identity is reused');
      assert.ok([...afterInsert].some(([span, old]) => afterDelete.get(span) === old), label + ' action=delete: remote tree identity is reused');
    });
  }
});

test('generated mixed-parser edits match fresh parsing through metadata and body changes', { timeout: 30000 }, () => {
  for (let seed = 0; seed < 24; seed++) for (const mode of modes) {
    let source = fixture(kinds[seed % kinds.length], 24 + seed % 7, seed);
    let state = EditorState.create({ doc: source });
    let tree = parser.parse(input(state, mode));
    const apply = (action: string, edits: Edit[]) => {
      const label = `seed=${seed} input=${mode} action=${action}`;
      const transaction = state.update({ changes: edits });
      for (const edit of [...edits].sort((left, right) => right.from - left.from)) {
        source = source.slice(0, edit.from) + edit.insert + source.slice(edit.to ?? edit.from);
      }
      const previous = tree;
      const previousShape = shape(previous);
      tree = parser.parse(input(transaction.state, mode), changeFragments(TreeFragment.addTree(previous), transaction.changes));
      assert.equal(transaction.newDoc.toString(), source, label + ': exact source');
      assert.deepEqual(shape(tree), shape(parser.parse(source)), label + ': independent fresh syntax');
      assert.deepEqual(shape(previous), previousShape, label + ': old tree is unchanged');
      state = transaction.state;
    };
    const tail = ['中', '😀', '\n\n', '**tail**', 'e\u0301'][seed % 5];
    apply('insert tail', [{ from: source.length, insert: tail }]);
    apply('delete tail', [{ from: source.length - tail.length, to: source.length, insert: '' }]);
    apply('shift body prefix', [{ from: source.indexOf('## Section 0\n'), insert: 'Prefix 中😀\n\n' }]);
    const emoji = source.indexOf('😀');
    apply('delete existing Unicode', [{ from: emoji, to: emoji + 2, insert: '' }]);
    const newline = source.indexOf('\n\n');
    apply('delete existing newline', [{ from: newline, to: newline + 1, insert: '' }]);
    const title = source.indexOf('Fixture ' + seed);
    apply('change metadata length', [{ from: title, to: title + ('Fixture ' + seed).length, insert: 'Changed 中文😀 ' + seed }]);
    let close = source.indexOf('\n---\n') + 1;
    apply('shorten closing metadata delimiter', [{ from: close, to: close + 3, insert: '--' }]);
    close = source.indexOf('\n--\n') + 1;
    apply('restore closing metadata delimiter', [{ from: close, to: close + 2, insert: '---' }]);
    apply('remove opening metadata delimiter', [{ from: 0, to: 3, insert: '' }]);
    apply('restore opening metadata delimiter', [{ from: 0, insert: '---' }]);
    const metadataEnd = source.indexOf('\n---\n') + 5;
    apply('remove metadata', [{ from: 0, to: metadataEnd, insert: '' }]);
    apply('add empty metadata', [{ from: 0, insert: '---\n---\n' }]);
    apply('open empty metadata', [{ from: 4, to: 7, insert: '' }]);
    apply('close empty metadata', [{ from: 4, insert: '---' }]);
    const body = source.indexOf('## Section ' + seed % 20 + '\n');
    apply('multiple disjoint changes', [{ from: body + 3, insert: 'Changed😀 ' }, { from: source.length, insert: '\n\nTail **' + seed + '**' }]);
    apply('shift whole document', [{ from: 0, insert: '前😀\n\n' }]);
    apply('restore document prefix', [{ from: 0, to: '前😀\n\n'.length, insert: '' }]);
  }
});

test('stopped mixed parses keep missing suffixes open through continuation and edits', { timeout: 30000 }, () => {
  for (const [seed, kind] of kinds.entries()) for (const mode of modes) {
    const source = fixture(kind, 160, seed);
    const state = EditorState.create({ doc: source });
    const label = `seed=${seed} kind=${kind} input=${mode}`;
    const stop = source.indexOf('## Section 20\n');
    const partial = parser.startParse(input(state, mode));
    partial.stopAt(stop);
    const stopped = finish(partial, label + ' action=stop');
    assert.equal(partial.stoppedAt, stop, label + ' action=stop: public stop position');
    const fragments = TreeFragment.addTree(stopped, [], true);
    assert.ok(fragments.length > 0 && fragments.every(fragment => fragment.openEnd), label + ' action=stop: partial fragments stay open');
    const lastHeading = source.indexOf('## Section 159\n');
    assert.ok(!shape(stopped).some(([name, from]) => name === 'ATXHeading2' && from === lastHeading), label + ' action=stop: final heading is not parsed');
    const resumed = finish(parser.startParse(input(state, mode), fragments), label + ' action=continue');
    const expected = shape(parser.parse(source));
    assert.ok(expected.some(([name, from]) => name === 'ATXHeading2' && from === lastHeading), label + ' action=continue: known final heading exists');
    assert.deepEqual(shape(resumed), expected, label + ' action=continue: missing suffix is parsed');
    const title = source.indexOf('Fixture ' + seed);
    const body = source.indexOf('## Section 10\n');
    const edits = [{ from: title, to: title + ('Fixture ' + seed).length, insert: 'Shifted 中😀' },
      { from: body, insert: 'Changed **prefix**\n\n' }, { from: source.length, insert: '\n## Added tail\n\n**last**' }];
    const transaction = state.update({ changes: edits });
    let changed = source;
    for (const edit of [...edits].reverse()) changed = changed.slice(0, edit.from) + edit.insert + changed.slice(edit.to ?? edit.from);
    const updated = finish(parser.startParse(input(transaction.state, mode), changeFragments(fragments, transaction.changes)), label + ' action=edit');
    assert.equal(transaction.newDoc.toString(), changed, label + ' action=edit: exact source');
    assert.deepEqual(shape(updated), shape(parser.parse(changed)), label + ' action=edit: shifted partial fragments do not replace missing suffix');
  }
});
