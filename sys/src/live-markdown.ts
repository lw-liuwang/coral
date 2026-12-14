import { EditorSelection, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { renderMath, stopMath } from './math-client.js';
import { renderDiagrams } from './diagrams.js';
import { renderHtmlBlocks, stopHtmlBlocks } from './html.js';

export interface LiveBlock {
  from: number;
  to: number;
  html: string;
  kind: string;
  cells?: { from: number; to: number }[];
}

interface EditorBlock extends LiveBlock {
  pending?: boolean;
}

interface Presentation {
  range: Range<Decoration>;
  reveal?: { from: number; to: number };
}

interface SelectionInterval {
  from: number;
  to: number;
  id: number;
  maxTo: number;
}

const liveMode = StateEffect.define<boolean>();
const composition = StateEffect.define<boolean>();
const parsed = StateEffect.define<null>();
const rendered = StateEffect.define<LiveBlock[]>();

function selected(state: EditorState, from: number, to: number) {
  return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

class DocumentProperties extends WidgetType {
  eq() { return true; }
  toDOM(view: EditorView) {
    const root = document.createElement('div');
    root.className = 'cm-live-properties';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn small';
    edit.textContent = '文档属性';
    edit.setAttribute('aria-label', '编辑文档属性');
    edit.addEventListener('click', () => {
      view.dispatch({ selection: EditorSelection.cursor(view.posAtDOM(root) + 4), scrollIntoView: true });
      view.focus();
    });
    root.append(edit);
    return root;
  }
}

class ListMarker extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: ListMarker) { return this.text === other.text; }
  toDOM() {
    const marker = document.createElement('span');
    marker.className = 'cm-live-list-marker';
    marker.textContent = this.text;
    return marker;
  }
}

class TaskMarker extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  eq(other: TaskMarker) { return this.checked === other.checked; }
  toDOM(view: EditorView) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = this.checked;
    checkbox.className = 'cm-live-task';
    checkbox.setAttribute('aria-label', this.checked ? '标为未完成' : '标为完成');
    checkbox.addEventListener('mousedown', event => event.preventDefault());
    checkbox.addEventListener('change', () => {
      const from = view.posAtDOM(checkbox);
      if (/^\[[ xX]\]$/.test(view.state.sliceDoc(from, from + 3))) {
        view.dispatch({ changes: { from: from + 1, to: from + 2, insert: checkbox.checked ? 'x' : ' ' },
          userEvent: 'input', annotations: isolateHistory.of('full') });
      }
    });
    return checkbox;
  }
}

const blockNames: Record<string, string> = {
  table: '表格', code: '代码块', math: '公式', image: '图片', mermaid: 'Mermaid 图表', html: 'HTML 交互图', paragraph: '内容',
};

class RenderedBlock extends WidgetType {
  constructor(readonly block: LiveBlock, readonly source: string) { super(); }
  eq(other: RenderedBlock) {
    return this.block.kind === other.block.kind && this.block.html === other.block.html && this.source === other.source;
  }
  toDOM(view: EditorView) {
    const root = document.createElement('div');
    root.className = 'cm-live-block';
    root.dataset.liveKind = this.block.kind;
    const content = document.createElement('div');
    content.className = 'md-body';
    content.innerHTML = this.block.html;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'cm-live-edit';
    edit.textContent = '编辑' + (blockNames[this.block.kind] ?? '内容');
    const reveal = (cell?: { from: number; to: number }) => {
      const from = view.posAtDOM(root);
      const selection = cell ? EditorSelection.range(from + cell.from - this.block.from, from + cell.to - this.block.from)
        : EditorSelection.cursor(Math.min(view.state.doc.length, from + 1));
      view.dispatch({ selection, scrollIntoView: true });
      view.focus();
    };
    edit.addEventListener('click', () => reveal());
    content.addEventListener('click', event => {
      const target = event.target as HTMLElement;
      if (target.closest('button,input,summary,iframe')) return;
      event.preventDefault();
      const cell = target.closest('th,td');
      const index = cell ? Array.from(content.querySelectorAll('th,td')).indexOf(cell) : -1;
      reveal(index >= 0 ? this.block.cells?.[index] : undefined);
    });
    root.append(edit, content);
    requestAnimationFrame(() => {
      if (!root.isConnected) return;
      renderMath(content);
      renderDiagrams(content);
      renderHtmlBlocks(content);
      view.requestMeasure();
    });
    return root;
  }
  destroy(dom: HTMLElement) {
    const content = dom.querySelector<HTMLElement>('.md-body');
    if (content) { stopMath(content); stopHtmlBlocks(content); }
  }
}

function syntaxPresentation(state: EditorState) {
  const items: Presentation[] = [];
  const mark = (from: number, to: number, name: string) => {
    if (from < to) items.push({ range: Decoration.mark({ class: 'cm-live-' + name }).range(from, to) });
  };
  const hide = (from: number, to: number, reveal: { from: number; to: number }, widget?: WidgetType) => {
    if (from < to) items.push({ range: Decoration.replace({ widget }).range(from, to), reveal });
  };
  const line = (from: number, name: string) => items.push({ range: Decoration.line({ class: 'cm-live-' + name }).range(state.doc.lineAt(from).from) });
  syntaxTree(state).iterate({ enter(node) {
    const { from, to, name } = node;
    const reveal = { from, to };
    if (name === 'Frontmatter') {
      if (node.node.lastChild?.name === 'DashLine' && to < state.doc.length) items.push({ range: Decoration.replace({ block: true, inclusive: false, widget: new DocumentProperties() }).range(from, to),
        reveal: { from, to: to - 1 } });
      return false;
    }
    if (['HTMLBlock', 'HTMLTag', 'CommentBlock', 'LinkReference'].includes(name)) return false;
    if (name === 'FencedCode' || name === 'CodeBlock') {
      for (let position = state.doc.lineAt(from).from; position <= to;) {
        line(position, 'code-line');
        const current = state.doc.lineAt(position);
        if (current.to >= state.doc.length) break;
        position = current.to + 1;
      }
      return false;
    }
    if (/^(ATX|Setext)Heading[1-6]$/.test(name)) {
      line(from, 'heading cm-live-h' + name.slice(-1));
      for (let child = node.node.firstChild; child; child = child.nextSibling) {
        if (child.name !== 'HeaderMark') continue;
        const end = child.to < to && state.sliceDoc(child.to, child.to + 1) === ' ' ? child.to + 1 : child.to;
        hide(child.from, end, reveal);
      }
    }
    if (['StrongEmphasis', 'Emphasis', 'Strikethrough', 'InlineCode'].includes(name)) {
      mark(from, to, { StrongEmphasis: 'strong', Emphasis: 'emphasis', Strikethrough: 'strike', InlineCode: 'code' }[name]!);
      for (let child = node.node.firstChild; child; child = child.nextSibling) {
        if (['EmphasisMark', 'StrikethroughMark', 'CodeMark'].includes(child.name)) hide(child.from, child.to, reveal);
      }
      if (name === 'InlineCode') return false;
    }
    if (name === 'Link' && state.sliceDoc(from, from + 1) === '[' && state.sliceDoc(from - Math.min(from, 1), from) !== '[') {
      const children = [];
      for (let child = node.node.firstChild; child; child = child.nextSibling) children.push(child);
      const close = children.find(child => child.name === 'LinkMark' && state.sliceDoc(child.from, child.to) === ']');
      if (close && children.some(child => child.name === 'URL')) {
        mark(from + 1, close.from, 'link');
        hide(from, from + 1, reveal);
        hide(close.from, to, reveal);
      }
    }
    if (name === 'Image') return false;
    if (name === 'ListMark') {
      const current = state.doc.lineAt(from);
      const marker = state.sliceDoc(from, to);
      const task = /^\s+\[[ xX]\]/.test(state.sliceDoc(to, current.to));
      hide(from, to, { from: current.from, to: current.to }, new ListMarker(task ? '' : /^\d/.test(marker) ? marker : '•'));
    }
    if (name === 'TaskMarker') {
      const current = state.doc.lineAt(from);
      hide(from, to, { from: current.from, to: current.to }, new TaskMarker(state.sliceDoc(from + 1, from + 2).toLowerCase() === 'x'));
    }
    if (name === 'QuoteMark') {
      const current = state.doc.lineAt(from);
      line(from, 'quote');
      hide(from, to + Number(state.sliceDoc(to, to + 1) === ' '), { from: current.from, to: current.to });
    }
  } });
  return items.sort((a, b) => a.range.from - b.range.from);
}

function decorations(state: EditorState, items: Presentation[], blocks: EditorBlock[], enabled: boolean): DecorationSet {
  if (!enabled) return Decoration.none;
  const visible = blocks.filter(block => !block.pending && !selected(state, block.from, block.to));
  const ranges: Range<Decoration>[] = [];
  let index = 0;
  for (const item of items) {
    while (index < blocks.length && blocks[index].to <= item.range.from) index++;
    if (index < blocks.length && blocks[index].from <= item.range.from) continue;
    if (!item.reveal || !selected(state, item.reveal.from, item.reveal.to)) ranges.push(item.range);
  }
  for (const block of visible) {
    ranges.push(Decoration.replace({ block: true, widget: new RenderedBlock(block, state.sliceDoc(block.from, block.to)) }).range(block.from, block.to));
  }
  return Decoration.set(ranges, true);
}

function selectionIndex(items: Presentation[], blocks: LiveBlock[]) {
  const intervals: SelectionInterval[] = [];
  for (let index = 0; index < items.length; index++) {
    const reveal = items[index].reveal;
    if (reveal) intervals.push({ ...reveal, id: index, maxTo: reveal.to });
  }
  for (let index = 0; index < blocks.length; index++) {
    const { from, to } = blocks[index];
    intervals.push({ from, to, id: items.length + index, maxTo: to });
  }
  intervals.sort((a, b) => a.from - b.from);
  const build = (from: number, to: number): number => {
    if (from >= to) return -1;
    const middle = Math.floor((from + to) / 2);
    const interval = intervals[middle];
    interval.maxTo = Math.max(interval.to, build(from, middle), build(middle + 1, to));
    return interval.maxTo;
  };
  build(0, intervals.length);
  return intervals;
}

function selectionSignature(state: EditorState, intervals: SelectionInterval[]) {
  const active = new Set<number>();
  const visit = (start: number, end: number, from: number, to: number) => {
    if (start >= end) return;
    const middle = Math.floor((start + end) / 2);
    const interval = intervals[middle];
    if (interval.maxTo < from) return;
    visit(start, middle, from, to);
    if (interval.from > to) return;
    if (interval.to >= from) active.add(interval.id);
    visit(middle + 1, end, from, to);
  };
  for (const range of state.selection.ranges) visit(0, intervals.length, range.from, range.to);
  return [...active].sort((a, b) => a - b).join(',');
}

const presentation = StateField.define({
  create(state) {
    const items = syntaxPresentation(state);
    const index = selectionIndex(items, []);
    return { items, blocks: [] as EditorBlock[], enabled: true, composing: false, tree: syntaxTree(state),
      index, signature: selectionSignature(state, index), decorations: decorations(state, items, [], true) };
  },
  update(value, transaction) {
    let { items, blocks, enabled, composing, tree, index } = value;
    let refresh = false;
    for (const effect of transaction.effects) {
      if (effect.is(liveMode)) enabled = effect.value;
      if (effect.is(composition)) { composing = effect.value; refresh ||= !composing; }
      if (effect.is(rendered)) blocks = effect.value;
      if (effect.is(parsed)) refresh = true;
    }
    if (transaction.docChanged) {
      const touched = new Set<LiveBlock>();
      transaction.changes.iterChangedRanges((from, to) => {
        for (const block of blocks) if (from <= block.to && to >= block.from) touched.add(block);
      });
      blocks = blocks.map(block => {
        const pending = block.pending || touched.has(block);
        return { ...block, pending,
          from: transaction.changes.mapPos(block.from, pending ? -1 : 1), to: transaction.changes.mapPos(block.to, pending ? 1 : -1),
          cells: pending ? undefined : block.cells?.map(cell => ({ from: transaction.changes.mapPos(cell.from, 1), to: transaction.changes.mapPos(cell.to, -1) })) };
      }).filter(block => block.from < block.to);
    }
    if (composing) return { ...value, blocks, enabled, composing, decorations: value.decorations.map(transaction.changes) };
    if (transaction.docChanged || refresh) { items = syntaxPresentation(transaction.state); tree = syntaxTree(transaction.state); }
    if (!transaction.docChanged && !transaction.selection && !transaction.effects.length) return value;
    if (items !== value.items || blocks !== value.blocks) index = selectionIndex(items, blocks);
    const signature = selectionSignature(transaction.state, index);
    if (!transaction.docChanged && !transaction.effects.length && signature === value.signature) return value;
    return { items, blocks, enabled, composing, tree, index, signature, decorations: decorations(transaction.state, items, blocks, enabled) };
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations),
});

export const liveMarkdown: Extension = [presentation, ViewPlugin.fromClass(class {
  pending = false;
  destroyed = false;
  compositionTimer?: ReturnType<typeof setTimeout>;
  constructor(readonly view: EditorView) {}
  finishComposition() {
    if (this.destroyed) return;
    if (this.view.compositionStarted) this.compositionTimer = setTimeout(() => this.finishComposition(), 20);
    else this.view.dispatch({ effects: composition.of(false) });
  }
  update() {
    const current = this.view.state.field(presentation);
    if (current.composing || current.tree === syntaxTree(this.view.state) || this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      if (!this.destroyed) this.view.dispatch({ effects: parsed.of(null) });
    });
  }
  destroy() { this.destroyed = true; clearTimeout(this.compositionTimer); }
}, { eventHandlers: {
  compositionstart(_event, view) {
    clearTimeout(this.compositionTimer);
    view.dispatch({ effects: composition.of(true) });
  },
  compositionend() { this.compositionTimer = setTimeout(() => this.finishComposition(), 30); },
} })];

export function setLiveMode(view: EditorView, enabled: boolean) {
  view.dispatch({ effects: liveMode.of(enabled) });
}

export function setLiveBlocks(view: EditorView, blocks: unknown[]) {
  const length = view.state.doc.length;
  let previous = 0;
  const valid: LiveBlock[] = [];
  for (const value of blocks) {
    if (!value || typeof value !== 'object') continue;
    const block = value as Partial<LiveBlock>;
    if (typeof block.from !== 'number' || typeof block.to !== 'number' || !Number.isInteger(block.from)
      || !Number.isInteger(block.to) || block.from < previous || block.from >= block.to || block.to > length
      || typeof block.html !== 'string' || typeof block.kind !== 'string') continue;
    previous = block.to;
    const cells = Array.isArray(block.cells) ? block.cells.filter(cell => cell && Number.isInteger(cell.from)
      && Number.isInteger(cell.to) && cell.from >= block.from! && cell.to <= block.to! && cell.from <= cell.to) : undefined;
    valid.push({ from: block.from, to: block.to, html: block.html, kind: block.kind, cells });
  }
  view.dispatch({ effects: rendered.of(valid) });
}
