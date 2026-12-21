import { ChangeSet, Text, type ChangeSpec } from '@codemirror/state';
import type { ImportContext, LiveSnapshot } from './editor-session.js';
import { isIRTrailingFiller } from './vditor-filler.js';

type Point = NonNullable<LiveSnapshot['selection']>['anchor'];
type Capture = Pick<LiveSnapshot, 'display' | 'content' | 'selection'>;

interface Unit {
  node: Element;
  display: string;
  content: string;
}

function pathTo(root: Node, node: Node) {
  const path: number[] = [];
  while (node !== root) {
    const parent = node.parentNode!;
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
    node = parent;
  }
  return path;
}

function cleanContent(root: Element) {
  const elements = [root];
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index];
    if (element.hasAttribute('data-coral-wiki')) {
      element.classList.remove('vditor-ir__node');
      element.querySelectorAll(':scope > .vditor-ir__preview').forEach(preview => preview.remove());
    }
    if (element.classList.contains('vditor-ir__preview')) {
      element.replaceChildren();
      for (const attribute of Array.from(element.attributes)) element.removeAttribute(attribute.name);
      element.className = 'vditor-ir__preview';
    }
    if (element.getAttribute('data-type') === 'toc-block') element.replaceChildren();
    element.classList.remove('vditor-ir__node--expand', 'vditor-ir__node--hidden', 'paragraph-indent');
    if (element.classList.contains('vditor-image') && element.hasAttribute('data-image-caption')) {
      element.classList.remove('vditor-image');
      element.removeAttribute('data-image-caption');
    }
    if (element.getAttribute('class') === '') element.removeAttribute('class');
    if (element.tagName === 'IMG' && element.parentElement?.getAttribute('data-type') === 'img'
      && element.parentElement.querySelector('.vditor-ir__marker--link')) element.removeAttribute('src');
    elements.push(...Array.from(element.children));
  }
}

function captureNode(root: HTMLElement, node: Element, inner = false) {
  const clone = node.cloneNode(true) as Element;
  const selection = root.ownerDocument.getSelection()!;
  const inside = selection.rangeCount > 0 && root.contains(selection.anchorNode) && root.contains(selection.focusNode);
  const endpoint = (target: Node | null, offset: number) => {
    if (!inside || !target || !node.contains(target)) return undefined;
    const range = root.ownerDocument.createRange();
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
  const point = (range: Range | undefined): Point | undefined => range && {
    path: pathTo(clone, range.startContainer), offset: range.startOffset,
  };
  const points = { anchor: point(anchor), focus: point(focus) };
  let display: string | undefined;
  let content: string | undefined;
  const readDisplay = () => display ??= inner ? clone.innerHTML : clone.outerHTML;
  return { ...points,
    get display() { return readDisplay(); },
    get content() {
      if (content === undefined) {
        readDisplay();
        const filler = !inner && isIRTrailingFiller(clone);
        if (inner) for (const child of Array.from(clone.children)) if (isIRTrailingFiller(child)) child.remove();
        cleanContent(clone);
        content = filler ? '' : inner ? clone.innerHTML : clone.outerHTML;
      }
      return content;
    },
  };
}

function unitChanges(before: Unit[], after: Unit[], field: 'display' | 'content', indices?: ReadonlyMap<Node, number>) {
  const changes: ChangeSpec[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  let start = 0;
  for (let index = 0; index <= after.length; index++) {
    const previous = index === after.length ? before.length : indices?.get(after[index].node);
    const anchor = previous !== undefined && (index === after.length || before[previous][field] === after[index][field]) ? previous : undefined;
    if (anchor === undefined || anchor < oldIndex) continue;
    if (oldIndex !== anchor || newIndex !== index) {
      const removed = before.slice(oldIndex, anchor).map(unit => unit[field]).join('');
      const inserted = after.slice(newIndex, index).map(unit => unit[field]).join('');
      const to = start + removed.length;
      if (removed !== inserted) changes.push({ from: start, to, insert: Text.of(inserted.split('\n')) });
      start = to;
    }
    start += before[anchor]?.[field].length ?? 0;
    oldIndex = anchor + 1;
    newIndex = index + 1;
  }
  return ChangeSet.of(changes, start, '\n');
}

export class IRStructureCapture {
  private readonly observer: MutationObserver;
  private pending: MutationRecord[] = [];
  private accepted?: { units: Unit[]; indices: Map<Node, number>; capture: Capture };

  constructor(private readonly root: HTMLElement) {
    this.observer = new MutationObserver(records => this.pending.push(...records));
    this.observer.observe(root, { childList: true, attributes: true, characterData: true, subtree: true });
  }

  read(context: ImportContext): LiveSnapshot {
    const records = this.pending.splice(0);
    records.push(...this.observer.takeRecords());
    const accepted = this.accepted;
    const captures = new Map<Node, ReturnType<typeof captureNode>>();
    const capture = (node: Element) => {
      let value = captures.get(node);
      if (!value) captures.set(node, value = captureNode(this.root, node));
      return value;
    };
    const selectionPoints = (indices: ReadonlyMap<Node, number>): LiveSnapshot['selection'] => {
      const selection = this.root.ownerDocument.getSelection()!;
      if (!selection.rangeCount || !this.root.contains(selection.anchorNode) || !this.root.contains(selection.focusNode)) return undefined;
      const point = (node: Node, offset: number, endpoint: 'anchor' | 'focus'): Point => {
        if (node === this.root) return { path: [], offset };
        let block = node;
        while (block.parentNode !== this.root) block = block.parentNode!;
        const captured = capture(block as Element)[endpoint]!;
        return { path: [indices.get(block)!, ...captured.path], offset: captured.offset };
      };
      return { anchor: point(selection.anchorNode!, selection.anchorOffset, 'anchor'), focus: point(selection.focusNode!, selection.focusOffset, 'focus') };
    };
    if (accepted && records.length === 0) return { ...accepted.capture, selection: selectionPoints(accepted.indices), context };
    let nodes: Node[];
    const dirty = new Set<Node>();
    if (!accepted) {
      nodes = Array.from(this.root.childNodes);
      for (const node of nodes) dirty.add(node);
    } else {
      nodes = accepted.units.map(unit => unit.node);
      for (const record of records) {
        if (record.type === 'childList' && record.target === this.root) {
          const from = record.previousSibling ? nodes.indexOf(record.previousSibling) + 1 : 0;
          const removed = Array.from(record.removedNodes);
          if (record.previousSibling && from === 0 || removed.some((node, index) => nodes[from + index] !== node)
            || nodes[from + removed.length] !== (record.nextSibling ?? undefined)) {
            this.accepted = undefined;
            return this.read(context);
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
    if (nodes.some(node => !(node instanceof Element))) {
      const snapshot = captureNode(this.root, this.root, true);
      const display = Text.of(snapshot.display.split('\n'));
      const content = Text.of(snapshot.content.split('\n'));
      this.accepted = undefined;
      return { display, content, selection: snapshot.anchor && snapshot.focus ? { anchor: snapshot.anchor, focus: snapshot.focus } : undefined, context };
    }
    const units: Unit[] = [];
    const indices = new Map<Node, number>();
    for (const [index, node] of (nodes as Element[]).entries()) {
      const oldIndex = accepted?.indices.get(node);
      let unit = oldIndex === undefined ? undefined : accepted!.units[oldIndex];
      if (!unit || dirty.has(node)) {
        const value = capture(node);
        if (!unit || unit.display !== value.display || unit.content !== value.content) unit = { node, display: value.display, content: value.content };
      }
      units.push(unit!);
      indices.set(node, index);
    }
    const previous = accepted?.units ?? [];
    const display = unitChanges(previous, units, 'display', accepted?.indices).apply(accepted?.capture.display ?? Text.empty);
    const content = unitChanges(previous, units, 'content', accepted?.indices).apply(accepted?.capture.content ?? Text.empty);
    const value = { display, content, selection: selectionPoints(indices) };
    this.accepted = { units, indices, capture: value };
    return { ...value, context };
  }

  destroy() {
    this.observer.disconnect();
    this.pending.length = 0;
    this.accepted = undefined;
  }
}
