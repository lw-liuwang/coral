import { ChangeSet, Text, type ChangeSpec } from '@codemirror/state';
import { finalizeIRMarkdown, projectIRTable, projectIRTextBlock } from './vditor-export.js';
import { normalizeEditorSource, type EditorSourceState } from './editor-source.js';

interface Point {
  path: number[];
  offset: number;
}

export interface IRDocumentState {
  rawSource: Text;
  source: EditorSourceState;
  display: Text;
  selection?: { anchor: Point; focus: Point };
}

export interface IRDocumentUpdate {
  before?: IRDocumentState;
  state: IRDocumentState;
  sourceChanges: ChangeSet;
  markdownChanges: ChangeSet;
  displayChanges: ChangeSet;
}

interface Unit {
  node: Node;
  body: string;
  source: string;
  filteredSource: string;
  display: string;
}

const text = (value: string) => Text.of(value.split('\n'));

function pathTo(root: Node, node: Node) {
  const path: number[] = [];
  while (node !== root) {
    const parent = node.parentNode!;
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
    node = parent;
  }
  return path;
}

function sourceUnit(node: Node, body: string, first: boolean, last: boolean) {
  if (node.nodeName === 'TABLE') return (first ? '\n\n' : '\n') + body + (last ? '' : '\n');
  const endsWithNewline = body ? body.endsWith('\n') : !first;
  return body + (endsWithNewline ? '\n' : '\n\n');
}

function unitChanges(before: Unit[], after: Unit[], fields: readonly ('source' | 'filteredSource' | 'display')[], indices: ReadonlyMap<Node, number> | undefined) {
  const changes = fields.map(() => [] as ChangeSpec[]);
  let oldIndex = 0;
  let newIndex = 0;
  const starts = fields.map(() => 0);
  for (let index = 0; index <= after.length; index++) {
    const previous = index === after.length ? before.length : indices?.get(after[index].node);
    const anchor = previous !== undefined && (index === after.length || fields.every(field => before[previous][field] === after[index][field])) ? previous : undefined;
    if (anchor === undefined || anchor < oldIndex) continue;
    if (oldIndex !== anchor || newIndex !== index) {
      const removed = fields.map(() => [] as string[]);
      const inserted = fields.map(() => [] as string[]);
      for (const unit of before.slice(oldIndex, anchor)) fields.forEach((field, fieldIndex) => removed[fieldIndex].push(unit[field]));
      for (const unit of after.slice(newIndex, index)) fields.forEach((field, fieldIndex) => inserted[fieldIndex].push(unit[field]));
      for (const fieldIndex of fields.keys()) {
        const oldText = removed[fieldIndex].join('');
        const newText = inserted[fieldIndex].join('');
        const to = starts[fieldIndex] + oldText.length;
        if (oldText !== newText) changes[fieldIndex].push({ from: starts[fieldIndex], to, insert: text(newText) });
        starts[fieldIndex] = to;
      }
    }
    for (const [fieldIndex, field] of fields.entries()) starts[fieldIndex] += before[anchor]?.[field].length ?? 0;
    oldIndex = anchor + 1;
    newIndex = index + 1;
  }
  return fields.map((_, index) => ChangeSet.of(changes[index], starts[index], '\n'));
}

export function irDocumentMarkdown(state: IRDocumentState) {
  return finalizeIRMarkdown(state.rawSource.toString());
}

export class IRDocument {
  private readonly observer: MutationObserver;
  private pending: MutationRecord[] = [];
  private accepted?: { units: Unit[]; indices: Map<Node, number>; state: IRDocumentState };
  private destroyed = false;

  constructor(private readonly root: HTMLElement) {
    this.observer = new MutationObserver(records => this.pending.push(...records));
    this.observer.observe(root, { childList: true, attributes: true, characterData: true, subtree: true });
  }

  read(): IRDocumentUpdate | undefined {
    if (this.destroyed) return undefined;
    const records = this.pending.splice(0);
    records.push(...this.observer.takeRecords());
    const captures = new Map<Node, { clone: Element; anchor?: Range; focus?: Range }>();
    const selection = this.root.ownerDocument.getSelection()!;
    const inside = selection.rangeCount > 0 && this.root.contains(selection.anchorNode) && this.root.contains(selection.focusNode);
    const capture = (node: Node) => {
      const captured = captures.get(node);
      if (captured) return captured;
      const clone = node.cloneNode(true) as Element;
      const endpoint = (target: Node | null, offset: number) => {
        if (!inside || !target || !node.contains(target)) return undefined;
        const range = this.root.ownerDocument.createRange();
        const point = pathTo(node, target).reduce((point, index) => point.childNodes[index], clone as Node);
        range.setStart(point, offset);
        range.collapse(true);
        return range;
      };
      const anchor = endpoint(selection.anchorNode, selection.anchorOffset);
      const focus = endpoint(selection.focusNode, selection.focusOffset);
      if (clone.getAttribute('style') === '') clone.removeAttribute('style');
      clone.querySelectorAll('[style=""]').forEach(element => element.removeAttribute('style'));
      clone.querySelectorAll('.coral-editor-preview style').forEach(element => element.remove());
      clone.normalize();
      const value = { clone, anchor, focus };
      captures.set(node, value);
      return value;
    };
    const selectionPoints = (indices: Map<Node, number>): IRDocumentState['selection'] => {
      if (!inside) return undefined;
      const point = (node: Node, offset: number, endpoint: 'anchor' | 'focus'): Point => {
        if (node === this.root) return { path: [], offset };
        let block = node;
        while (block.parentNode !== this.root) block = block.parentNode!;
        const index = indices.get(block)!;
        const captured = capture(block);
        const range = captured[endpoint]!;
        return { path: [index, ...pathTo(captured.clone, range.startContainer)], offset: range.startOffset };
      };
      return {
        anchor: point(selection.anchorNode!, selection.anchorOffset, 'anchor'),
        focus: point(selection.focusNode!, selection.focusOffset, 'focus'),
      };
    };
    const accepted = this.accepted;
    const before = accepted?.state;
    if (accepted && records.length === 0) {
      const state = { ...accepted.state, selection: selectionPoints(accepted.indices) };
      this.accepted = { ...accepted, state };
      return { before, state, sourceChanges: ChangeSet.empty(state.rawSource.length),
        markdownChanges: ChangeSet.empty(state.source.normalized.length), displayChanges: ChangeSet.empty(state.display.length) };
    }
    const previous = accepted?.units;
    let nodes: Node[];
    const dirty = new Set<Node>();
    if (!previous) {
      nodes = Array.from(this.root.childNodes);
      for (const node of nodes) dirty.add(node);
    } else {
      nodes = previous.map(unit => unit.node);
      for (const record of records) {
        if (record.type === 'childList' && record.target === this.root) {
          const from = record.previousSibling ? nodes.indexOf(record.previousSibling) + 1 : 0;
          const removed = Array.from(record.removedNodes);
          if (record.previousSibling && from === 0 || removed.some((node, index) => nodes[from + index] !== node)
            || nodes[from + removed.length] !== (record.nextSibling ?? undefined)) {
            this.accepted = undefined;
            return this.read();
          }
          const added = Array.from(record.addedNodes);
          nodes.splice(from, removed.length, ...added);
          for (const node of added) dirty.add(node);
        } else {
          let node = record.target;
          while (node.parentNode && node.parentNode !== this.root) node = node.parentNode;
          if (node.parentNode === this.root) dirty.add(node);
        }
      }
    }
    const units: Unit[] = [];
    const indices = new Map<Node, number>();
    for (const [index, node] of nodes.entries()) {
      const oldIndex = accepted?.indices.get(node);
      let unit = oldIndex === undefined ? undefined : accepted!.units[oldIndex];
      if (!unit || dirty.has(node)) {
        const body = node instanceof Element
          ? node.tagName === 'TABLE' ? projectIRTable(node) : projectIRTextBlock(node)
          : undefined;
        if (body === undefined) {
          this.accepted = undefined;
          return undefined;
        }
        const display = capture(node).clone.outerHTML;
        if (!unit || unit.body !== body || unit.display !== display) {
          const source = sourceUnit(node, body, index === 0, index === nodes.length - 1);
          unit = { node, body, source, filteredSource: source.replaceAll('\u200b', ''), display };
        }
      }
      const source = sourceUnit(node, unit.body, index === 0, index === nodes.length - 1);
      units.push(unit.source === source ? unit : { ...unit, source, filteredSource: source.replaceAll('\u200b', '') });
      indices.set(node, index);
    }
    const points = selectionPoints(indices);
    const [sourceChanges, filteredChanges] = unitChanges(previous ?? [], units, ['source', 'filteredSource'], accepted?.indices);
    const [displayChanges] = unitChanges(previous ?? [], units, ['display'], accepted?.indices);
    const rawSource = sourceChanges.apply(before?.rawSource ?? Text.empty);
    const filtered = filteredChanges.apply(before?.source.filtered ?? Text.empty);
    const source = normalizeEditorSource(rawSource, filtered, filteredChanges, before?.source);
    const state = {
      rawSource,
      source: source.state,
      display: displayChanges.apply(before?.display ?? Text.empty),
      selection: points,
    };
    this.accepted = { units, indices, state };
    return { before, state, sourceChanges, markdownChanges: source.changes, displayChanges };
  }

  destroy() {
    this.destroyed = true;
    this.observer.disconnect();
    this.pending.length = 0;
    this.accepted = undefined;
  }
}
