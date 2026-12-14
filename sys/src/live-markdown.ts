import { EditorSelection, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap } from '@codemirror/view';
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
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

interface TableCell {
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
}

interface TableRow {
  from: number;
  to: number;
  cells: TableCell[];
  pipes: { from: number; to: number }[];
}

interface NativeTable {
  from: number;
  to: number;
  rows: TableRow[];
  separator: { from: number; to: number };
  columns: { width: number; align: string }[];
}

interface Presentation {
  range: Range<Decoration>;
  reveal?: { from: number; to: number };
}

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

interface BlockPresentation {
  tree: ReturnType<typeof syntaxTree> | null;
  from: number;
  to: number;
  contextFrom: number;
  contextTo: number;
  items: Presentation[];
  tables: NativeTable[];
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

class EmptyTableCell extends WidgetType {
  constructor(readonly row: number, readonly column: number, readonly style: string) { super(); }
  eq(other: EmptyTableCell) { return this.row === other.row && this.column === other.column && this.style === other.style; }
  toDOM() {
    const cell = document.createElement('span');
    cell.className = 'cm-live-table-cell cm-live-table-empty';
    cell.dataset.tableRow = String(this.row);
    cell.dataset.tableColumn = String(this.column);
    cell.style.cssText = this.style;
    return cell;
  }
  ignoreEvent() { return false; }
}

function nativeTables(state: EditorState, root = syntaxTree(state).topNode) {
  const tables: NativeTable[] = [];
  root.cursor().iterate(node => {
    if (node.name !== 'Table') return;
    if (node.node.parent?.name !== 'Document') return false;
    let supported = true;
    let checkedFrom = node.from;
    node.node.cursor().iterate(child => {
      if (!supported) return false;
      if (['Image', 'HTMLTag', 'Comment', 'ProcessingInstruction', 'Autolink', 'Entity', 'Escape'].includes(child.name)
        || child.name === 'Link' && !child.node.getChild('URL')) {
        supported = false;
        return false;
      }
      if (child.name === 'InlineCode' || child.name === 'EmphasisMark' || child.name === 'LinkTitle' || child.name === 'URL' && child.node.parent?.name === 'Link') {
        supported = !/\[\[|\$|\*/.test(state.sliceDoc(checkedFrom, child.from))
          && (child.name !== 'InlineCode' || !/\\\|/.test(state.sliceDoc(child.from, child.to)));
        checkedFrom = child.to;
        return false;
      }
    });
    if (!supported || /\[\[|\$|\*/.test(state.sliceDoc(checkedFrom, node.to))) return false;
    const rows: TableRow[] = [];
    let separator: NativeTable['separator'] | undefined;
    for (let child = node.node.firstChild; child; child = child.nextSibling) {
      const line = state.doc.lineAt(child.from);
      if (child.name === 'TableDelimiter') { separator = { from: line.from, to: line.to }; continue; }
      if (child.name !== 'TableHeader' && child.name !== 'TableRow') continue;
      const pipes = child.getChildren('TableDelimiter').map(pipe => ({ from: pipe.from, to: pipe.to }));
      const cells: TableCell[] = [];
      const add = (from: number, to: number) => {
        const source = state.sliceDoc(from, to);
        const contentFrom = from + source.match(/^[ \t]*/)![0].length;
        const contentTo = Math.max(contentFrom, to - source.match(/[ \t]*$/)![0].length);
        cells.push({ from, to, contentFrom, contentTo });
      };
      let from = line.from;
      for (let column = 0; column < pipes.length; column++) {
        const pipe = pipes[column];
        if (column > 0 || state.sliceDoc(from, pipe.from).trim()) add(from, pipe.from);
        from = pipe.to;
      }
      if (!pipes.length || state.sliceDoc(from, line.to).trim()) add(from, line.to);
      rows.push({ from: line.from, to: line.to, cells, pipes });
    }
    if (!separator || !rows.length || !rows[0].cells.length || rows.some(row => row.cells.length !== rows[0].cells.length)) return false;
    const delimiters = state.sliceDoc(separator.from, separator.to).trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(value => value.trim());
    if (delimiters.length !== rows[0].cells.length) return false;
    const columns = delimiters.map((delimiter, column) => ({
      width: rows.reduce((width, row) => Math.min(30, Math.max(width, row.cells[column].contentTo - row.cells[column].contentFrom + 3)), 12),
      align: delimiter.endsWith(':') ? delimiter.startsWith(':') ? 'center' : 'right' : 'left',
    }));
    tables.push({ from: node.from, to: node.to, rows, separator, columns });
    return false;
  });
  return tables;
}

function tablePresentation(tables: NativeTable[]) {
  const cells: Range<Decoration>[] = [];
  const structure: Range<Decoration>[] = [];
  for (const table of tables) {
    structure.push(Decoration.replace({ inclusive: false }).range(table.separator.from - 1, table.separator.to));
    for (let row = 0; row < table.rows.length; row++) {
      const current = table.rows[row];
      structure.push(Decoration.line({ class: 'cm-live-table-row' + (row === 0 ? ' cm-live-table-header' : '')
        + (row === table.rows.length - 1 ? ' cm-live-table-last' : '') }).range(current.from));
      for (let index = 0; index < current.pipes.length; index++) {
        const pipe = current.pipes[index];
        const from = index === 0 && pipe.to === current.cells[0].from ? current.from : pipe.from;
        const to = index === current.pipes.length - 1 && pipe.from === current.cells[current.cells.length - 1].to ? current.to : pipe.to;
        structure.push(Decoration.replace({}).range(from, to));
      }
      for (let column = 0; column < current.cells.length; column++) {
        const cell = current.cells[column];
        const style = `width:calc(${table.columns[column].width} * 0.6em);text-align:${table.columns[column].align}`;
        if (cell.from === cell.to) {
          structure.push(Decoration.widget({ widget: new EmptyTableCell(row, column, style), side: 1 }).range(cell.from));
        } else {
          cells.push(Decoration.mark({ class: 'cm-live-table-cell', attributes: {
            'data-table-row': String(row), 'data-table-column': String(column), style,
          } }).range(cell.from, cell.to));
        }
      }
    }
  }
  return { cells: Decoration.set(cells, true), structure: Decoration.set(structure, true) };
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

function syntaxPresentation(state: EditorState, root = syntaxTree(state).topNode) {
  const items: Presentation[] = [];
  const mark = (from: number, to: number, name: string) => {
    if (from < to) items.push({ range: Decoration.mark({ class: 'cm-live-' + name }).range(from, to) });
  };
  const hide = (from: number, to: number, reveal: { from: number; to: number }, widget?: WidgetType) => {
    if (from < to) items.push({ range: Decoration.replace({ widget }).range(from, to), reveal });
  };
  const line = (from: number, name: string) => items.push({ range: Decoration.line({ class: 'cm-live-' + name }).range(state.doc.lineAt(from).from) });
  root.cursor().iterate(node => {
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
  });
  return items.sort((a, b) => a.range.from - b.range.from);
}

function blockPresentation(state: EditorState, node: SyntaxNode) {
  return { tree: node.tree, from: node.from, to: node.to,
    contextFrom: Math.max(0, state.doc.lineAt(node.from).from - 1),
    contextTo: Math.min(state.doc.length, state.doc.lineAt(node.to).to + 1),
    items: syntaxPresentation(state, node), tables: nativeTables(state, node) };
}

function shiftBlock(block: BlockPresentation, offset: number): BlockPresentation {
  if (!offset) return block;
  const shift = (range: { from: number; to: number }) => ({ from: range.from + offset, to: range.to + offset });
  return { ...block, ...shift(block), contextFrom: block.contextFrom + offset, contextTo: block.contextTo + offset,
    items: block.items.map(item => ({ range: item.range.value.range(item.range.from + offset, item.range.to + offset),
      reveal: item.reveal && shift(item.reveal) })),
    tables: block.tables.map(table => ({ ...table, ...shift(table), separator: shift(table.separator),
      rows: table.rows.map(row => ({ ...shift(row), pipes: row.pipes.map(shift),
        cells: row.cells.map(cell => ({ ...shift(cell), contentFrom: cell.contentFrom + offset, contentTo: cell.contentTo + offset })) })) })),
  };
}

function analyzePresentation(state: EditorState, changes = state.changes(), previous?: BlockPresentation[]) {
  if (!syntaxTreeAvailable(state)) return { items: syntaxPresentation(state), tables: nativeTables(state), cache: undefined };
  const cache: BlockPresentation[] = [];
  const byTree = new Map<BlockPresentation['tree'], BlockPresentation[]>();
  for (const block of previous ?? []) {
    if (!block.tree) continue;
    const occurrences = byTree.get(block.tree);
    if (occurrences) occurrences.push(block);
    else byTree.set(block.tree, [block]);
  }
  const gaps: { fromA: number; fromB: number; toB: number }[] = [];
  changes.iterGaps((fromA, fromB, length) => gaps.push({ fromA, fromB, toB: fromB + length }));
  let gapIndex = 0;
  syntaxTree(state).iterate({ enter(ref) {
    if (ref.name === 'Document' || ref.node.parent?.name !== 'Document') return;
    const contextFrom = Math.max(0, state.doc.lineAt(ref.from).from - 1);
    const contextTo = Math.min(state.doc.length, state.doc.lineAt(ref.to).to + 1);
    while (gapIndex + 1 < gaps.length && gaps[gapIndex + 1].fromB <= contextFrom) gapIndex++;
    const gap = gaps[gapIndex];
    const offset = gap ? gap.fromB - gap.fromA : 0;
    const reusable = ref.name !== 'Frontmatter' && gap && gap.fromB <= contextFrom && contextTo <= gap.toB
      ? byTree.get(ref.tree)?.find(block => block.from + offset === ref.from && block.to + offset === ref.to
        && block.contextFrom + offset === contextFrom && block.contextTo + offset === contextTo) : undefined;
    cache.push(reusable ? shiftBlock(reusable, offset) : blockPresentation(state, ref.node));
    return false;
  } });
  const items: Presentation[] = [], tables: NativeTable[] = [];
  for (const block of cache) {
    for (const item of block.items) items.push(item);
    for (const table of block.tables) tables.push(table);
  }
  items.sort((a, b) => a.range.from - b.range.from);
  return { items, tables, cache };
}

function decorations(state: EditorState, items: Presentation[], blocks: EditorBlock[], tables: NativeTable[], enabled: boolean, layout = tablePresentation(tables)) {
  if (!enabled) return { decorations: Decoration.none, tableCells: Decoration.none, tableStructure: Decoration.none };
  let tableIndex = 0;
  blocks = blocks.filter(block => {
    if (block.kind !== 'table') return true;
    while (tableIndex < tables.length && tables[tableIndex].from < block.from) tableIndex++;
    return tableIndex === tables.length || tables[tableIndex].to > block.to;
  });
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
  return { decorations: Decoration.set(ranges, true), tableCells: layout.cells, tableStructure: layout.structure };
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
    const { items, tables, cache } = analyzePresentation(state);
    const tableLayout = tablePresentation(tables);
    const index = selectionIndex(items, []);
    return { items, tables, cache, tableLayout, blocks: [] as EditorBlock[], enabled: true, composing: false, tree: syntaxTree(state),
      index, signature: selectionSignature(state, index), ...decorations(state, items, [], tables, true, tableLayout) };
  },
  update(value, transaction) {
    let { items, tables, cache, tableLayout, blocks, enabled, composing, tree, index } = value;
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
    if (composing) return { ...value, blocks, enabled, composing, cache: undefined,
      decorations: value.decorations.map(transaction.changes), tableCells: value.tableCells.map(transaction.changes),
      tableStructure: value.tableStructure.map(transaction.changes) };
    if (transaction.docChanged || refresh) {
      ({ items, tables, cache } = analyzePresentation(transaction.state, transaction.changes, cache));
      if (!tables.length || tables.length !== value.tables.length || tables.some((table, index) => table !== value.tables[index])) tableLayout = tablePresentation(tables);
      tree = syntaxTree(transaction.state);
    }
    if (!transaction.docChanged && !transaction.selection && !transaction.effects.length) return value;
    if (items !== value.items || blocks !== value.blocks) index = selectionIndex(items, blocks);
    const signature = selectionSignature(transaction.state, index);
    if (!transaction.docChanged && !transaction.effects.length && signature === value.signature) return value;
    return { items, tables, cache, tableLayout, blocks, enabled, composing, tree, index, signature,
      ...decorations(transaction.state, items, blocks, tables, enabled, tableLayout) };
  },
  provide: field => [EditorView.decorations.from(field, value => value.decorations),
    EditorView.decorations.from(field, value => value.tableStructure),
    EditorView.outerDecorations.from(field, value => value.tableCells)],
});

function selectedTableCell(view: EditorView) {
  const { enabled, composing, tables } = view.state.field(presentation);
  if (!enabled || composing || view.state.selection.ranges.length !== 1) return;
  const selection = view.state.selection.main;
  for (const table of tables) {
    if (selection.from < table.from || selection.to > table.to) continue;
    for (let row = 0; row < table.rows.length; row++) {
      for (let column = 0; column < table.rows[row].cells.length; column++) {
        const cell = table.rows[row].cells[column];
        if (selection.from >= cell.from && selection.to <= cell.to) return { table, row, column, cell };
      }
    }
  }
}

function moveTableCell(view: EditorView, direction: number) {
  const current = selectedTableCell(view);
  if (!current) return false;
  const { table, row, column } = current;
  const index = row * table.columns.length + column + direction;
  if (index < 0) return false;
  if (index === table.rows.length * table.columns.length) {
    if (view.state.readOnly) return false;
    view.dispatch({ changes: { from: table.to, insert: view.state.lineBreak + '|' + '  |'.repeat(table.columns.length) },
      selection: EditorSelection.cursor(table.to + 4), scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full') });
  } else {
    const cell = table.rows[Math.floor(index / table.columns.length)].cells[index % table.columns.length];
    view.dispatch({ selection: EditorSelection.cursor(cell.contentFrom), scrollIntoView: true });
  }
  return true;
}

function tableCellEdge(view: EditorView, end: boolean, extend = false) {
  const current = selectedTableCell(view);
  if (!current) return false;
  const position = end ? current.cell.contentTo : current.cell.contentFrom;
  view.dispatch({ selection: extend ? EditorSelection.range(view.state.selection.main.anchor, position) : EditorSelection.cursor(position), scrollIntoView: true });
  return true;
}

function protectTableEdge(view: EditorView, end: boolean) {
  const current = selectedTableCell(view);
  return !!current && view.state.selection.main.empty && view.state.selection.main.head === (end ? current.cell.to : current.cell.from);
}

export const liveMarkdown: Extension = [presentation, keymap.of([
  { key: 'Tab', run: view => moveTableCell(view, 1) },
  { key: 'Shift-Tab', run: view => moveTableCell(view, -1) },
  { key: 'Home', run: view => tableCellEdge(view, false), shift: view => tableCellEdge(view, false, true) },
  { key: 'End', run: view => tableCellEdge(view, true), shift: view => tableCellEdge(view, true, true) },
  { key: 'Backspace', run: view => protectTableEdge(view, false) },
  { key: 'Delete', run: view => protectTableEdge(view, true) },
]), ViewPlugin.fromClass(class {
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
