import { EditorState, EditorSelection, Transaction, Text, type ChangeSet } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting, indentOnInput, syntaxTree } from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { classHighlighter } from '@lezer/highlight';
import { changedCharacterCount } from './editor-count.js';
import type { SourceSelection } from './editor-session.js';

interface SourceEditorOptions {
  markdown: string;
  selection: SourceSelection;
  label: string;
  onChange(raw: string, selection: SourceSelection, userEvent: string | undefined, count: { characters: number; lines: number }): void;
  onSelection(selection: SourceSelection): void;
  onComposition(start: boolean): void;
  history: { undo(): void; redo(): void };
  save(): void;
}

export function mountSourceEditor(host: HTMLElement, options: SourceEditorOptions) {
  let synchronizing = false;
  const markupTypes: Record<string, string> = { bold: 'StrongEmphasis', italic: 'Emphasis', link: 'Link', code: 'FencedCode' };
  function activeMarkup(command: string, from = view.state.selection.main.from, to = view.state.selection.main.to) {
    for (let node = syntaxTree(view.state).resolveInner(from, 1); node; node = node.parent!) {
      if (node.name === markupTypes[command] && node.to >= to) return node;
    }
  }
  let lastWrap: { command: string; doc: EditorState['doc']; restore: ChangeSet;
    selection: { from: number; to: number }; previous: { anchor: number; head: number } } | undefined;
  function wrap(command: string, before: string, after: string, fallback: string) {
    let { from, to } = view.state.selection.main;
    const { anchor, head } = view.state.selection.main;
    const previousSelection = { anchor, head };
    if (lastWrap?.command === command && lastWrap.doc === view.state.doc
      && lastWrap.selection.from === from && lastWrap.selection.to === to) {
      const previous = lastWrap; lastWrap = undefined;
      view.dispatch({ changes: previous.restore,
        selection: EditorSelection.range(previous.previous.anchor, previous.previous.head), scrollIntoView: true,
        userEvent: 'input.format' });
      view.focus(); return;
    }
    let expanded = from !== to;
    while (expanded) {
      expanded = false;
      syntaxTree(view.state).iterate({ from, to, enter(node) {
        if (!['EmphasisMark', 'LinkMark', 'CodeMark'].includes(node.name) || node.from >= to || node.to <= from) return;
        const parent = node.node.parent;
        if (!parent || !Object.values(markupTypes).includes(parent.name) || from <= parent.from && to >= parent.to) return;
        from = Math.min(from, parent.from); to = Math.max(to, parent.to); expanded = true;
      } });
    }
    let removeCodeFence = false;
    if (command === 'code') {
      const doc = view.state.doc;
      const block = activeMarkup(command, from, to);
      const marks = block?.getChildren('CodeMark');
      if (block?.parent?.name === 'Document' && block.from === doc.lineAt(block.from).from && marks?.length === 2) {
        from = doc.lineAt(marks[0].from).to + 1;
        to = Math.max(from, doc.lineAt(marks[1].from).from - 1);
        before = view.state.sliceDoc(block.from, from);
        after = view.state.sliceDoc(to, block.to);
        removeCodeFence = true;
      } else {
        const last = doc.lineAt(to > from && to === doc.lineAt(to).from ? to - 1 : to);
        from = doc.lineAt(from).from;
        to = last.to;
      }
    }
    const selected = view.state.sliceDoc(from, to) || (removeCodeFence ? '' : fallback);
    const marked = activeMarkup(command, from, to);
    if (marked && command !== 'code' && (command !== 'link' || marked.getChild('URL'))) {
      const marks = marked.getChildren(command === 'link' ? 'LinkMark' : 'EmphasisMark');
      if (marks.length >= 2 && (marked.from === from && marked.to === to
        || marks[0].to === from && marks[1].from === to)) {
        before = view.state.sliceDoc(marked.from, marks[0].to);
        after = view.state.sliceDoc(marks[1].from, marked.to);
      }
    }
    const surrounded = from >= before.length && view.state.sliceDoc(from - before.length, from) === before
      && view.state.sliceDoc(to, to + after.length) === after
      && marked?.from === from - before.length && marked.to === to + after.length;
    const contained = marked?.from === from && marked.to === to
      && selected.startsWith(before) && selected.endsWith(after) && selected.length >= before.length + after.length;
    const start = surrounded ? from - before.length : from;
    const end = surrounded ? to + after.length : to;
    const text = contained ? selected.slice(before.length, -after.length) : selected;
    const remove = surrounded || contained;
    if (command === 'code' && !remove) {
      const fence = '`'.repeat((text.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3));
      before = fence + '\n'; after = '\n' + fence;
    }
    const insert = remove ? text : before + text + after;
    const changes = view.state.changes(removeCodeFence
      ? [{ from: start, to: from }, { from: to, to: end }] : { from: start, to: end, insert });
    const restore = changes.invert(view.state.doc);
    view.dispatch({ changes,
      selection: removeCodeFence ? view.state.selection.map(changes)
        : EditorSelection.range(start + (remove ? 0 : before.length), start + (remove ? 0 : before.length) + text.length), scrollIntoView: true,
      userEvent: 'input.format' });
    lastWrap = { command, doc: view.state.doc, restore,
      previous: previousSelection, selection: { from: view.state.selection.main.from, to: view.state.selection.main.to } };
    view.focus();
  }

  function prefix(value: string) {
    const { from, to } = view.state.selection.main;
    const doc = view.state.doc;
    const first = doc.lineAt(from), last = doc.lineAt(to > from && to === doc.lineAt(to).from ? to - 1 : to);
    const pattern = value === '## ' ? /^(#{1,6})(?:[ \t]+|$)/ : value === '> ' ? /^(> )/
      : /^([-+*]|\d{1,9}[.)])(?:[ \t]+(\[[ xX]\])(?:[ \t]+|$)|[ \t]+|$)/;
    const lines = Array.from({ length: last.number - first.number + 1 }, (_, offset) => {
      const line = doc.line(first.number + offset);
      const indent = line.text.match(/^[ \t]*/)![0];
      const marker = line.text.slice(indent.length).match(pattern);
      const active = value === '## ' ? marker?.[1] === '##' : value === '> ' ? Boolean(marker)
        : value === '- [ ] ' ? Boolean(marker?.[2]) : Boolean(marker && marker[1].length === 1 && !marker[2]);
      return { from: line.from + indent.length, marker: marker?.[0] ?? '', active };
    });
    const remove = lines.every(line => line.active);
    const changes = view.state.changes(lines.map(line => ({ from: line.from,
      to: line.from + (value === '> ' && !remove ? 0 : line.marker.length), insert: remove ? '' : value })));
    view.dispatch({ changes, selection: view.state.selection.map(changes, 1), scrollIntoView: true,
      userEvent: 'input.format' });
    view.focus();
  }

  const commands: Record<string, () => void> = {
    undo: () => options.history.undo(), redo: () => options.history.redo(),
    bold: () => wrap('bold', '**', '**', '加粗文字'), italic: () => wrap('italic', '*', '*', '斜体文字'),
    link: () => wrap('link', '[', '](https://)', '链接文字'), code: () => wrap('code', '```\n', '\n```', '代码'),
    search: () => { openSearchPanel(view); },
    heading: () => prefix('## '), list: () => prefix('- '), task: () => prefix('- [ ] '), quote: () => prefix('> '),
  };
  const state = EditorState.create({ doc: options.markdown, extensions: [
    EditorView.cspNonce.of(document.querySelector<HTMLMetaElement>('meta[name="editor-style-nonce"]')!.content),
    lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(),
    yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }),
    syntaxHighlighting(defaultHighlightStyle), syntaxHighlighting(classHighlighter), bracketMatching(), closeBrackets(), indentOnInput(),
    highlightSelectionMatches(), EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': options.label, spellcheck: 'false' }),
    keymap.of([
      { key: 'Mod-s', run: () => { if (!view.compositionStarted) options.save(); return true; } },
      { key: 'Mod-Enter', run: () => { if (!view.compositionStarted) options.save(); return true; } },
      { key: 'Mod-b', run: () => { if (!view.compositionStarted) commands.bold(); return true; } },
      { key: 'Mod-i', run: () => { if (!view.compositionStarted) commands.italic(); return true; } },
      { key: 'Mod-z', run: () => { commands.undo(); return true; }, preventDefault: true },
      { key: 'Mod-Shift-z', run: () => { commands.redo(); return true; }, preventDefault: true },
      { key: 'Mod-y', run: () => { commands.redo(); return true; }, preventDefault: true },
      ...markdownKeymap, ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, indentWithTab,
    ]),
    EditorView.domEventObservers({
      compositionstart() { options.onComposition(true); },
      compositionend() { options.onComposition(false); },
    }),
    EditorView.domEventHandlers({ beforeinput(event) {
      if (!['historyUndo', 'historyRedo'].includes(event.inputType)) return false;
      event.preventDefault();
      if (event.inputType === 'historyUndo') commands.undo();
      else commands.redo();
      return true;
    } }),
    EditorView.updateListener.of(update => {
      if (synchronizing) return;
      if (update.docChanged) {
        const transaction = [...update.transactions].reverse().find(transaction => transaction.docChanged)!;
        characterCount = changedCharacterCount(characterCount, update.changes, update.startState.doc, update.state.doc);
        options.onChange(update.state.sliceDoc(), update.state.selection.main, transaction.annotation(Transaction.userEvent),
          { characters: characterCount, lines: update.state.doc.lines });
      } else if (update.selectionSet) options.onSelection(update.state.selection.main);
    }),
  ] });
  let characterCount = Array.from(state.doc.toString()).length;
  const view = new EditorView({ parent: host,
    state: state.update({ selection: EditorSelection.range(options.selection.anchor, options.selection.head) }).state });
  return {
    element: view.dom,
    get composing() { return view.compositionStarted; },
    get count() { return { characters: characterCount, lines: view.state.doc.lines }; },
    focus() { view.focus(); },
    requestMeasure() { view.requestMeasure(); },
    setMarkdown(raw: string, selection?: SourceSelection) {
      const doc = Text.of(raw.split(/\r\n|\r|\n/));
      characterCount = Array.from(doc.toString()).length;
      synchronizing = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
          ...(selection ? { selection: EditorSelection.range(selection.anchor, selection.head) } : {}) });
      } finally { synchronizing = false; }
    },
    destroy() { view.destroy(); },
    command(command: string) { commands[command]?.(); },
    isActive(command: string) { return Boolean(activeMarkup(command)); },
  };
}
