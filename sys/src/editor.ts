import { EditorState, EditorSelection, Transaction, Text, type ChangeSet } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, undo, redo } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting, indentOnInput, syntaxTree } from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { renderDiagrams } from './diagrams.js';
import { renderHtmlBlocks, stopHtmlBlocks } from './html.js';
import { renderMath, stopMath } from './math-client.js';
import { classHighlighter } from '@lezer/highlight';
import { reveal, show, setBusy } from './motion.js';
import { DraftStore, draftId, draftFingerprint, draftResolved, readDraft, listDrafts, recoveryDrafts, type Draft, type DraftRecord } from './drafts.js';
import { changedCharacterCount } from './editor-count.js';
import { mountVditorEditor, type LiveInputCapture } from './vditor-editor.js';
import { liveSnapshot, liveSnapshotDisplay, liveSnapshotHistory, markdownChange, setLiveDisplay } from './editor-history.js';
import { minimalSourceChange } from './editor-source-change.js';

export function mountEditor(preserveSelection = false) {
  const fallbackTextarea = document.querySelector<HTMLTextAreaElement>('#editor');
  const host = document.querySelector<HTMLElement>('#markdown-editor');
  const surface = document.querySelector<HTMLElement>('.writing-surface');
  const preview = document.querySelector<HTMLElement>('#preview');
  if (!fallbackTextarea || !host || !surface || !preview || !fallbackTextarea.form) return;
  const form = fallbackTextarea.form;
  const title = form.querySelector<HTMLInputElement>('[name="title"]');
  const directory = form.querySelector<HTMLInputElement | HTMLSelectElement>('[name="directory"]');
  const version = form.querySelector<HTMLInputElement>('[name="version"]');
  const language = form.querySelector<HTMLInputElement | HTMLSelectElement>('[name="language"]');
  const sourceLanguage = form.querySelector<HTMLInputElement | HTMLSelectElement>('[name="source_language"]');
  const vault = document.querySelector<HTMLInputElement>('#preview-vault')!.value;
  const uri = document.querySelector<HTMLInputElement>('#preview-uri')?.value;
  const previewContextUri = document.querySelector<HTMLInputElement>('#preview-context-uri')?.value;
  const draftUrl = new URL(location.href);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(draftUrl.searchParams.get('draft') ?? '')) {
    draftUrl.searchParams.set('draft', draftId());
    window.history.replaceState(window.history.state, '', draftUrl);
  }
  const status = document.querySelector<HTMLElement>('#save-status')!;
  const count = document.querySelector<HTMLElement>('#word-count')!;
  const errorBox = document.querySelector<HTMLElement>('#save-error')!;
  const conflictActions = document.querySelector<HTMLElement>('#conflict-actions');
  const downloadDraft = document.querySelector<HTMLButtonElement>('[data-download-draft]');
  if (downloadDraft) downloadDraft.hidden = false;
  const notice = surface.querySelector<HTMLElement>('.draft-notice')!;
  const saveButton = document.querySelector<HTMLButtonElement>(`button[form="${form.id}"]`)!;
  let saving = false;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let draftTimer: ReturnType<typeof setTimeout>;
  let controller: AbortController | undefined;
  let previewHtml: string | undefined;
  let previewError: string | undefined;
  let paintedHtml: string | undefined;
  let liveEditor: Awaited<ReturnType<typeof mountVditorEditor>> | undefined;
  let receivingLiveInput = false;
  let sourceTouched = preserveSelection;
  let livePreviewLanguage = language?.value;
  const snapshot = (): Draft => ({ content: view.state.doc.toString(), title: title?.value ?? '', directory: directory?.value ?? '', version: version?.value ?? '', updated: Date.now(), language: language?.value, sourceLanguage: sourceLanguage?.value });
  const fingerprint = draftFingerprint;
  const defaultLanguage = (field: HTMLInputElement | HTMLSelectElement | null) => field instanceof HTMLSelectElement
    ? Array.from(field.options).find(option => option.defaultSelected)?.value ?? field.options[0]?.value
    : field?.defaultValue;
  const initial: Draft = { content: fallbackTextarea.defaultValue, version: version?.value ?? '', updated: Date.now(),
    title: title?.defaultValue ?? '', directory: defaultLanguage(directory) ?? '',
    language: defaultLanguage(language), sourceLanguage: defaultLanguage(sourceLanguage) };
  const baseline = fingerprint(initial);
  let savedBaseline = initial;
  let characterCount = Array.from(fallbackTextarea.value).length;
  const dirty = () => !view.state.doc.eq(savedDocument) || (title?.value ?? '') !== savedBaseline.title
    || (directory?.value ?? '') !== savedBaseline.directory || (language?.value ?? '') !== (savedBaseline.language ?? '')
    || (sourceLanguage?.value ?? '') !== (savedBaseline.sourceLanguage ?? '');
  let store: DraftStore | undefined;
  let pending: DraftRecord[] = [];
  let consumed = new Set<string>();
  let undoDiscard: DraftRecord | undefined;
  let recovered = false;
  const noticeMessage = notice.querySelector<HTMLElement>('[data-draft-message]')!;
  const restoreButton = notice.querySelector<HTMLButtonElement>('[data-restore-draft]')!;
  const discardButton = notice.querySelector<HTMLButtonElement>('[data-discard-draft]')!;
  const choices = document.createElement('select');
  choices.setAttribute('aria-label', '选择本地草稿');
  noticeMessage.after(choices);
  const undoDiscardButton = document.createElement('button');
  undoDiscardButton.type = 'button'; undoDiscardButton.className = 'btn small';
  undoDiscardButton.textContent = '撤销丢弃';
  discardButton.after(undoDiscardButton);
  function updateNotice() {
    choices.replaceChildren();
    for (const record of pending) {
      const option = document.createElement('option');
      option.value = record.id;
      option.textContent = (record.title || record.content.slice(0, 45) || '未命名草稿') + ' · ' + new Date(record.updated).toLocaleString();
      choices.append(option);
    }
    choices.hidden = pending.length < 2;
    restoreButton.hidden = !pending.length;
    discardButton.hidden = !pending.length && !recovered;
    undoDiscardButton.hidden = !undoDiscard;
    noticeMessage.textContent = pending.length ? '有未恢复的本地草稿' : undoDiscard ? '草稿已丢弃' : '已恢复本地草稿';
    show(notice, Boolean(pending.length || recovered || undoDiscard));
  }
  function pointTo(record: DraftRecord) {
    const url = new URL(location.href);
    url.searchParams.set('draft', record.editor);
    window.history.replaceState(window.history.state, '', url);
  }
  try {
    const operation = new URL(form.action).pathname;
    const editor = draftUrl.searchParams.get('draft')!;
    const explicit = readDraft(localStorage, draftUrl.searchParams.get('recover') ?? '');
    const inherited = listDrafts(localStorage).find(record => record.editor === editor
      && (!uri || record.resource === uri) && new URL(record.url, location.origin).pathname === operation);
    const inheritedMatches = inherited?.vault === vault && (!uri || inherited.resource === uri)
      && new URL(inherited.url, location.origin).pathname === operation;
    const source = new URL(uri || previewContextUri || 'coral://vault/' + vault + '/');
    const folder = source.pathname.split('/').slice(2, -1).map(decodeURIComponent).join('/');
    const cleanUrl = new URL(location.href); cleanUrl.searchParams.delete('draft'); cleanUrl.searchParams.delete('recover');
    const resource = uri || (inheritedMatches ? inherited!.resource : `${operation}:${vault}:${draftUrl.searchParams.get('draft')}`);
    store = new DraftStore(localStorage, { editor, resource, vault, folder, url: cleanUrl.pathname + cleanUrl.search });
    store.migrate(`coral:draft:${uri ?? `new:${vault}:${draftUrl.searchParams.get('draft')}`}`);
    if (!uri && !previewContextUri) store.migrate(`coral:draft:new:${vault}`);
    if (inheritedMatches && inherited?.undo) undoDiscard = readDraft(localStorage, inherited.undo);
    if (inheritedMatches && inherited?.state === 'discarded') undoDiscard = inherited;
    if (inheritedMatches && inherited?.state === 'active') consumed = new Set(inherited.consumed);
    const hidden = new Set([...consumed, ...(undoDiscard?.consumed ?? [])]);
    const seen = new Set<string>();
    pending = recoveryDrafts(store.list()).filter(record => {
      const requested = explicit?.resource === resource && record.id === explicit.id;
      if (!requested && (hidden.has(record.id) || fingerprint(record) === baseline || draftResolved(localStorage, record.id))) return false;
      const identity = fingerprint(record) + ':' + record.version;
      if (seen.has(identity)) return false;
      seen.add(identity); return true;
    });
    if (inheritedMatches && inherited?.state === 'active') {
      pending.sort((a, b) => Number(b.id === explicit?.id || b.id === inherited.id) - Number(a.id === explicit?.id || a.id === inherited.id));
    }
  } catch { /* Storage can be disabled by the browser. */ }
  updateNotice();

  const previewVisible = () => ['split', 'preview'].includes(surface!.dataset.mode ?? '');

  function paintPreview() {
    if (!previewVisible()) {
      stopMath(preview!); stopHtmlBlocks(preview!);
      preview!.replaceChildren();
      paintedHtml = undefined;
      return;
    }
    if (previewError) {
      stopMath(preview!); stopHtmlBlocks(preview!);
      preview!.textContent = previewError;
      paintedHtml = undefined;
    } else if (previewHtml !== undefined && previewHtml !== paintedHtml) {
      stopMath(preview!); stopHtmlBlocks(preview!);
      preview!.innerHTML = previewHtml;
      paintedHtml = previewHtml;
      renderMath(preview!);
      renderDiagrams(preview!);
      renderHtmlBlocks(preview!);
    }
  }

  async function render() {
    controller?.abort();
    if (!previewVisible()) return;
    const request = new AbortController();
    controller = request;
    const sourceDocument = view.state.doc;
    const previewLanguage = language?.value;
    try {
      const response = await fetch('/api/preview', { method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: sourceDocument.toString(), vault, uri, context_uri: previewContextUri, language: previewLanguage }) });
      const data = await response.json();
      if (request.signal.aborted || view.state.doc !== sourceDocument || language?.value !== previewLanguage) return;
      if (response.ok) {
        previewHtml = data.html;
        previewError = undefined;
      }
      else { previewError = data.error ?? '预览暂不可用'; }
      paintPreview();
    } catch {
      if (!request.signal.aborted) { previewError = '预览暂不可用'; paintPreview(); }
    }
  }

  function persist() {
    clearTimeout(draftTimer);
    if (!dirty()) { status.textContent = '未修改'; return; }
    try {
      if (!store) throw new Error('Local drafts unavailable');
      pointTo(store.write(snapshot(), [...consumed], undoDiscard?.id));
      status.textContent = saving ? '正在保存…' : '草稿已存于本机';
    } catch { status.textContent = '未保存 · 本地草稿不可用'; }
  }

  function changed() {
    if (form.querySelector('[name="derive_language"]') && language && sourceLanguage) {
      language.value = sourceLanguage.value === 'en' ? 'zh' : 'en';
      const target = form.querySelector<HTMLElement>('[data-target-language]');
      if (target) target.textContent = language.value === 'en' ? '新增英文版' : '新增中文版';
    }
    const saveLocation = form.querySelector<HTMLElement>('[data-save-location]');
    if (saveLocation) saveLocation.textContent = directory?.value || '知识库根目录';
    if (livePreviewLanguage !== language?.value) {
      livePreviewLanguage = language?.value;
      liveEditor?.render();
    }
    count.textContent = `${characterCount.toLocaleString()} 字符 · ${view.state.doc.lines} 行`;
    clearTimeout(previewTimer);
    // Abort immediately so an older response cannot replace the latest preview.
    controller?.abort();
    if (previewVisible()) previewTimer = setTimeout(() => void render(), 250);
    clearTimeout(draftTimer);
    const modified = dirty();
    status.textContent = saving ? '正在保存…' : modified ? '未保存' : '未修改';
    if (modified) {
      draftTimer = setTimeout(persist, 400);
    } else {
      try { store?.clearOwn(); } catch { /* Optional storage. */ }
    }
  }

  const markupTypes: Record<string, string> = { bold: 'StrongEmphasis', italic: 'Emphasis', link: 'Link', code: 'FencedCode' };
  function activeMarkup(command: string, from = view.state.selection.main.from, to = view.state.selection.main.to) {
    for (let node = syntaxTree(view.state).resolveInner(from, 1); node; node = node.parent!) {
      if (node.name === markupTypes[command] && node.to >= to) return node;
    }
  }
  function updateFormatState() {
    const metadata = syntaxTree(view.state).topNode.firstChild;
    documentProperties.hidden = surface!.dataset.mode !== 'live' || metadata?.name !== 'Frontmatter' || metadata.lastChild?.name !== 'DashLine';
    surface!.querySelectorAll<HTMLButtonElement>('[data-editor-command]').forEach(button => {
      const command = button.dataset.editorCommand!;
      if (markupTypes[command]) button.setAttribute('aria-pressed', String(surface!.dataset.mode === 'live' && liveEditor
        ? liveEditor.isActive(command) : Boolean(activeMarkup(command))));
    });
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
        annotations: isolateHistory.of('full'), userEvent: 'input.format' });
      view.focus(); return;
    }
    // A selection cutting through Markdown delimiters expands to the complete construct.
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
      annotations: isolateHistory.of('full'), userEvent: 'input.format' });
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
      annotations: isolateHistory.of('full'), userEvent: 'input.format' });
    view.focus();
  }

  const commands: Record<string, () => void> = {
    undo: () => { undo(view); focusEditor(); }, redo: () => { redo(view); focusEditor(); },
    bold: () => wrap('bold', '**', '**', '加粗文字'), italic: () => wrap('italic', '*', '*', '斜体文字'),
    link: () => wrap('link', '[', '](https://)', '链接文字'), code: () => wrap('code', '```\n', '\n```', '代码'),
    heading: () => prefix('## '), list: () => prefix('- '), task: () => prefix('- [ ] '), quote: () => prefix('> '),
  };
  const state = EditorState.create({ doc: fallbackTextarea.value, extensions: [
    EditorView.cspNonce.of(document.querySelector<HTMLMetaElement>('meta[name="editor-style-nonce"]')!.content),
    lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), history(),
    yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }), liveSnapshotHistory,
    syntaxHighlighting(defaultHighlightStyle), syntaxHighlighting(classHighlighter), bracketMatching(), closeBrackets(), indentOnInput(),
    highlightSelectionMatches(), EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': fallbackTextarea.getAttribute('aria-label') ?? 'Markdown 正文', spellcheck: 'false' }),
    keymap.of([
      { key: 'Mod-s', run: () => { if (!view.compositionStarted) form.requestSubmit(); return true; } },
      { key: 'Mod-Enter', run: () => { if (!view.compositionStarted) form.requestSubmit(); return true; } },
      { key: 'Mod-b', run: () => { if (!view.compositionStarted) commands.bold(); return true; } },
      { key: 'Mod-i', run: () => { if (!view.compositionStarted) commands.italic(); return true; } },
      ...markdownKeymap, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab,
    ]),
    EditorView.updateListener.of(update => {
      if (update.docChanged) {
        characterCount = changedCharacterCount(characterCount, update.changes, update.startState.doc, update.state.doc);
        changed();
        if (liveEditor && !receivingLiveInput && surface.dataset.mode === 'live') synchronizeLiveEditor();
      }
      if (update.docChanged || update.selectionSet) updateFormatState();
    }),
  ] });
  let savedDocument = initial.content === fallbackTextarea.value ? state.doc : Text.of(initial.content.split('\n'));
  const frontmatter = syntaxTree(state).topNode.firstChild;
  const bodyStart = frontmatter?.name === 'Frontmatter' && frontmatter.lastChild?.name === 'DashLine'
    && frontmatter.to < state.doc.length ? frontmatter.to : 0;
  const focused = document.activeElement === fallbackTextarea;
  const { selectionStart, selectionEnd, selectionDirection } = fallbackTextarea;
  const selection = preserveSelection || focused || selectionStart !== 0 || selectionEnd !== 0 || fallbackTextarea.value !== fallbackTextarea.defaultValue
    ? EditorSelection.range(selectionDirection === 'backward' ? selectionEnd : selectionStart,
      selectionDirection === 'backward' ? selectionStart : selectionEnd)
    : EditorSelection.cursor(bodyStart);
  const view = new EditorView({ parent: host, state: state.update({ selection }).state });
  const liveHost = document.createElement('div');
  liveHost.id = 'live-markdown-editor';
  liveHost.hidden = true;
  host.append(liveHost);
  const documentProperties = document.createElement('button');
  documentProperties.type = 'button';
  documentProperties.className = 'btn small';
  documentProperties.textContent = '文档属性';
  documentProperties.setAttribute('aria-label', '编辑文档属性');
  surface.querySelector('.writing-toolbar')!.prepend(documentProperties);
  view.contentDOM.addEventListener('focus', () => { if (!liveEditor) sourceTouched = true; });
  fallbackTextarea.remove();
  form.addEventListener('formdata', event => { event.formData.set('content', view.state.doc.toString()); });
  document.body.classList.add('writing-page');
  title?.addEventListener('input', changed);
  directory?.addEventListener('input', changed);
  directory?.addEventListener('change', changed);
  language?.addEventListener('change', changed);
  sourceLanguage?.addEventListener('change', changed);
  surface.querySelectorAll<HTMLButtonElement>('[data-editor-command]').forEach(button => {
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      const command = button.dataset.editorCommand!;
      if (surface.dataset.mode === 'live' && liveEditor && !['undo', 'redo'].includes(command)) liveEditor.command(command);
      else commands[command]?.();
      updateFormatState();
    });
  });
  function focusEditor() {
    if (surface!.dataset.mode === 'live' && liveEditor) liveEditor.focus();
    else view.focus();
  }
  function synchronizeLiveEditor() {
    if (!liveEditor) return;
    const snapshot = view.state.field(liveSnapshot);
    if (snapshot) liveEditor.restore(snapshot, surface!.dataset.mode === 'live');
    else liveEditor.setMarkdown(view.state.doc.toString());
  }
  function rememberLiveSelection() {
    if (!liveEditor) return;
    commitLiveSelection(liveEditor.captureDisplay());
  }
  function commitLiveSelection(capture: Pick<LiveInputCapture, 'selection' | 'effect'>) {
    const previous = view.state.field(liveSnapshot);
    const moved = JSON.stringify(capture.selection) !== JSON.stringify(previous?.selection);
    if (previous && !moved && capture.effect.is(setLiveDisplay)) {
      const update = capture.effect.value;
      if (update.kind === 'patch' && update.displayChanges.empty && update.snapshot.display === liveSnapshotDisplay(previous)
        && update.snapshot.context.original === previous.original && update.snapshot.context.baseline === previous.baseline) return;
    }
    view.dispatch({ effects: capture.effect, annotations: [Transaction.addToHistory.of(false),
      ...(moved ? [isolateHistory.of('before')] : [])] });
  }
  let equalLiveSource: { version: object; document: EditorState['doc']; source?: Text } | undefined;
  function receiveLiveInput(capture: LiveInputCapture, userEvent: string) {
    if (!liveEditor || surface!.dataset.mode !== 'live') return;
    const document = view.state.doc;
    if (capture.sourceVersion && equalLiveSource?.version === capture.sourceVersion && equalLiveSource.document === document) {
      commitLiveSelection(capture);
      return;
    }
    const source = capture.source;
    const knownChanges = source && (source.before === equalLiveSource?.source && equalLiveSource?.document === document
      ? source.changes : view.state.changes({ from: 0, to: document.length, insert: source.document }));
    equalLiveSource = undefined;
    const changes = source && knownChanges ? minimalSourceChange(document, source.document, knownChanges)
      : view.state.changes(markdownChange(document.toString(), capture.markdown));
    if (changes.empty) {
      commitLiveSelection(capture);
      if (capture.sourceVersion && view.state.doc === document) equalLiveSource = { version: capture.sourceVersion, document, source: source?.document };
      return;
    }
    receivingLiveInput = true;
    try {
      const transaction = view.state.update({ changes, effects: capture.effect,
        ...(userEvent === 'input.format' ? { annotations: isolateHistory.of('full') } : {}), userEvent });
      view.dispatch(transaction);
      if (capture.sourceVersion && source && transaction.changes === changes && view.state.doc === transaction.newDoc) {
        equalLiveSource = { version: capture.sourceVersion, document: view.state.doc, source: source.document };
      }
    } finally { receivingLiveInput = false; }
  }
  function flushLiveInput() {
    if (surface!.dataset.mode === 'live' && liveEditor && !liveEditor.composing) receiveLiveInput(liveEditor.captureInput(), 'input');
  }
  const setMode = (mode: string) => {
    if (liveEditor?.composing || view.compositionStarted) return;
    flushLiveInput();
    const modeChanged = surface.dataset.mode !== mode;
    if (modeChanged) view.dispatch({ annotations: [isolateHistory.of('full'), Transaction.addToHistory.of(false)] });
    surface.dataset.mode = mode;
    if (mode === 'live' && modeChanged) synchronizeLiveEditor();
    liveEditor?.setActive(mode === 'live');
    liveHost.hidden = mode !== 'live' || !liveEditor;
    view.dom.hidden = mode === 'live' && Boolean(liveEditor);
    if (modeChanged) {
      clearTimeout(previewTimer);
      controller?.abort();
      if (previewVisible()) void render();
      else { previewHtml = undefined; previewError = undefined; }
    }
    paintPreview();
    surface.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
    if (mode !== 'preview' && mode !== 'live') view.requestMeasure();
    updateFormatState();
  };
  setMode(surface.dataset.mode || 'live');
  documentProperties.addEventListener('click', () => {
    setMode('write');
    view.dispatch({ selection: EditorSelection.cursor(Math.min(4, view.state.doc.length)), scrollIntoView: true });
    view.focus();
  });
  surface.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach(button => button.addEventListener('click', () => {
    setMode(button.dataset.mode!);
    if (button.dataset.mode !== 'preview') focusEditor();
  }));
  const focusButton = surface.querySelector<HTMLButtonElement>('[data-focus-editor]')!;
  const setFocus = (active: boolean) => {
    document.body.classList.toggle('editor-focused', active);
    focusButton.setAttribute('aria-pressed', String(active));
    view.requestMeasure();
  };
  focusButton.addEventListener('click', () => setFocus(!document.body.classList.contains('editor-focused')));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') setFocus(false);
    if (!event.defaultPrevented && !event.isComposing && !view.compositionStarted && !liveEditor?.composing && (event.ctrlKey || event.metaKey) && ['s', 'enter'].includes(event.key.toLowerCase())) {
      event.preventDefault(); form.requestSubmit();
    }
  });
  function applyDraft(draft: Draft) {
    if (title) title.value = draft.title;
    if (directory) {
      if (directory instanceof HTMLSelectElement && !Array.from(directory.options).some(option => option.value === draft.directory)) {
        const option = document.createElement('option'); option.value = draft.directory;
        option.textContent = draft.directory + '（目录不可用）'; directory.append(option);
      }
      directory.value = draft.directory;
    }
    if (language && (draft.language === 'zh' || draft.language === 'en')) language.value = draft.language;
    if (sourceLanguage && (draft.sourceLanguage === 'zh' || draft.sourceLanguage === 'en')) sourceLanguage.value = draft.sourceLanguage;
    // Keep the original version so restoring an old draft never overwrites external edits.
    if (version) version.value = draft.version;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: draft.content } });
    changed();
  }
  function restoreDraft(record: DraftRecord, focus: boolean) {
    // Preserve work typed before choosing a different recovery candidate.
    if (dirty() && fingerprint(snapshot()) !== fingerprint(record)) {
      try {
        if (!store) throw new Error('Local drafts unavailable');
        pending.unshift(store.write(snapshot(), [...consumed], undoDiscard?.id, 'active', false));
      } catch {
        status.textContent = '未保存 · 本地草稿不可用';
        return;
      }
    }
    consumed = new Set([...consumed, record.id, ...record.consumed]);
    pending = pending.filter(candidate => candidate.id !== record.id && !consumed.has(candidate.id));
    recovered = true;
    applyDraft(record); persist(); updateNotice();
    if (focus) focusEditor();
  }
  restoreButton.addEventListener('click', () => {
    const record = pending.find(candidate => candidate.id === choices.value) ?? pending[0];
    if (record) restoreDraft(record, true);
  });
  discardButton.addEventListener('click', () => {
    const record = pending.find(candidate => candidate.id === choices.value) ?? pending[0];
    try {
      if (!store) throw new Error('Local drafts unavailable');
      const discarded = store.write(record ?? snapshot(), record ? [record.id, ...record.consumed] : [...consumed], undefined, 'discarded');
      store.remove(discarded.consumed);
      undoDiscard = discarded;
      if (record) pending = pending.filter(candidate => !discarded.consumed.includes(candidate.id));
      else {
        store.clearOwn(); consumed.clear(); recovered = false; applyDraft(savedBaseline);
      }
      pointTo(discarded);
      if (dirty()) persist();
      updateNotice();
    } catch { status.textContent = '未保存 · 本地草稿不可用'; }
  });
  undoDiscardButton.addEventListener('click', () => {
    if (!undoDiscard) return;
    try {
      if (!store) throw new Error('Local drafts unavailable');
      const discarded = undoDiscard;
      // Restoring the recovery option never replaces text typed since the discard.
      const restored = store.write(discarded, discarded.consumed, undefined, 'active', false);
      store.remove([discarded.id]);
      pending.unshift(restored); undoDiscard = undefined;
      pointTo(restored);
      if (dirty()) persist();
      updateNotice();
    } catch { status.textContent = '未保存 · 本地草稿不可用'; }
  });
  downloadDraft?.addEventListener('click', () => {
    const blob = new Blob([view.state.doc.toString()], { type: 'text/markdown;charset=utf-8' });
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = (title?.value || 'coral-draft').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-') + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  });
  window.addEventListener('beforeunload', event => {
    flushLiveInput();
    if (dirty()) { persist(); event.preventDefault(); event.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    flushLiveInput();
    if (dirty()) persist();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    flushLiveInput();
    saving = true; saveButton.disabled = true;
    setBusy(form, true); setBusy(saveButton, true);
    if (!uri) form.inert = true;
    show(errorBox, false);
    show(conflictActions, false);
    status.textContent = '正在保存…';
    clearTimeout(draftTimer);
    const submittedDocument = view.state.doc;
    const submittedSnapshot = snapshot();
    try {
      const payload = new URLSearchParams();
      new FormData(form).forEach((value, key) => { if (typeof value === 'string') payload.set(key, value); });
      const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: payload });
      const data = await response.json();
      if (response.status === 409) show(conflictActions, true);
      if (!response.ok) throw new Error(data.error ?? '保存失败，请重试');
      saving = false;
      savedBaseline = { ...submittedSnapshot, version: data.version };
      savedDocument = submittedDocument;
      if (version) version.value = data.version;
      try { store?.markSaved(submittedSnapshot); } catch { /* Preserved snapshots remain recoverable if marking fails. */ }
      if (dirty()) persist();
      else {
        try {
          store?.clearOwn(); store?.remove(consumed);
          if (undoDiscard) store?.remove([undoDiscard.id]);
          consumed.clear(); undoDiscard = undefined; recovered = false;
          const url = new URL(location.href); url.searchParams.delete('draft'); url.searchParams.delete('recover');
          window.history.replaceState(window.history.state, '', url);
          updateNotice();
        } catch { /* The saved file remains authoritative if local cleanup is unavailable. */ }
        status.textContent = '已保存';
        reveal(status, 'content');
      }
      if (!uri) location.assign(data.url);
    } catch (error) {
      persist();
      status.textContent = '保存失败';
      errorBox.textContent = error instanceof Error ? error.message : '保存失败，请重试';
      show(errorBox, true);
    } finally { saving = false; saveButton.disabled = false; form.inert = false; setBusy(form, false); setBusy(saveButton, false); }
  });
  surface.querySelectorAll<HTMLButtonElement>('.writing-toolbar button[disabled]').forEach(button => { button.disabled = false; });
  const liveButton = surface.querySelector<HTMLButtonElement>('button[data-mode="live"]')!;
  liveButton.disabled = true;
  updateFormatState();
  changed();
  if (pending.length === 1 && pending[0].version === (version?.value ?? '') && !dirty()) restoreDraft(pending[0], false);
  // Initial rendering is immediate; a second render would reset interactive embeds.
  clearTimeout(previewTimer);
  void render();
  if (focused) view.focus();
  void mountVditorEditor(liveHost, { markdown: view.state.doc.toString(), label: fallbackTextarea.getAttribute('aria-label') ?? 'Markdown 正文', beforeChange: rememberLiveSelection,
    renderContext: { vault, uri, contextUri: previewContextUri, language: () => language?.value },
    onTransaction: receiveLiveInput, history: { undo: commands.undo, redo: commands.redo } }).then(async editor => {
    while (view.compositionStarted) {
      await new Promise<void>(resolve => view.contentDOM.addEventListener('compositionend', () => setTimeout(resolve, 0), { once: true }));
    }
    liveEditor = editor;
    const markdown = view.state.doc.toString();
    if (liveEditor.getMarkdown() !== markdown) liveEditor.setMarkdown(markdown);
    rememberLiveSelection();
    liveButton.disabled = false;
    setMode(sourceTouched && surface.dataset.mode === 'live' ? 'write' : surface.dataset.mode || 'live');
    document.addEventListener('selectionchange', updateFormatState);
  }).catch(() => {
    liveHost.remove();
    setMode('write');
    status.textContent = '实时编辑暂不可用，仍可书写和保存';
  });
}
