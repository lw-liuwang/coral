import { reveal, show, setBusy } from './motion.js';
import { DraftStore, draftId, draftFingerprint, draftResolved, readDraft, listDrafts, recoveryDrafts, type Draft, type DraftRecord } from './drafts.js';
import { mountSourceEditor } from './editor-source.js';
import { mountTextareaEditor } from './editor-textarea.js';
import { mountVditorEditor, splitEditorMarkdown } from './vditor-editor.js';
import type { LiveSnapshot, SourceSelection } from './editor-session.js';

export function mountEditor(textareaEditor?: ReturnType<typeof mountTextareaEditor>) {
  const fallbackTextarea = document.querySelector<HTMLTextAreaElement>('#editor');
  const host = document.querySelector<HTMLElement>('#markdown-editor');
  const surface = document.querySelector<HTMLElement>('.writing-surface');
  if (!fallbackTextarea || !host || !surface || !fallbackTextarea.form) return;
  const pendingEditor = textareaEditor ?? mountTextareaEditor(fallbackTextarea);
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
  let draftTimer: ReturnType<typeof setTimeout>;
  let liveEditor: Awaited<ReturnType<typeof mountVditorEditor>> | undefined;
  let sourceEditor: ReturnType<typeof mountSourceEditor> | undefined;
  let livePreviewLanguage = language?.value;
  const snapshot = (): Draft => ({ content: session.materialize(), title: title?.value ?? '', directory: directory?.value ?? '', version: version?.value ?? '', updated: Date.now(), language: language?.value, sourceLanguage: sourceLanguage?.value });
  const fingerprint = draftFingerprint;
  const defaultLanguage = (field: HTMLInputElement | HTMLSelectElement | null) => field instanceof HTMLSelectElement
    ? Array.from(field.options).find(option => option.defaultSelected)?.value ?? field.options[0]?.value
    : field?.defaultValue;
  const initial: Draft = { content: fallbackTextarea.defaultValue, version: version?.value ?? '', updated: Date.now(),
    title: title?.defaultValue ?? '', directory: defaultLanguage(directory) ?? '',
    language: defaultLanguage(language), sourceLanguage: defaultLanguage(sourceLanguage) };
  const session = pendingEditor.session;
  pendingEditor.exportLive = snapshot => liveEditor!.exportStructure(snapshot);
  session.markSaved({ source: { raw: initial.content } });
  const baseline = fingerprint(initial);
  let savedBaseline = initial;
  if (!pendingEditor.preserveSelection) {
    const start = splitEditorMarkdown(fallbackTextarea.value).prefix.length;
    pendingEditor.setMarkdown(session.materialize(), { anchor: start, head: start });
  }
  session.captureSourceSelection(pendingEditor.selection);
  const dirty = () => session.isDirty() || (title?.value ?? '') !== savedBaseline.title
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

  function persist() {
    clearTimeout(draftTimer);
    updateCount();
    if (!dirty()) {
      try { store?.clearOwn(); } catch {}
      status.textContent = saving ? '正在保存…' : '未修改'; return;
    }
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
    if (surface!.dataset.mode !== 'live' || !liveEditor) updateCount();
    clearTimeout(draftTimer);
    const modified = dirty();
    status.textContent = saving ? '正在保存…' : modified ? '未保存' : '未修改';
    if (modified) {
      draftTimer = setTimeout(persist, 400);
    } else {
      try { store?.clearOwn(); } catch { /* Optional storage. */ }
      if (surface!.dataset.mode === 'live' && liveEditor) draftTimer = setTimeout(persist, 400);
    }
  }

  function updateCount() {
    if (surface!.dataset.mode !== 'live' || !liveEditor) {
      const value = sourceEditor?.count ?? { characters: Array.from(fallbackTextarea!.value).length, lines: fallbackTextarea!.value.split('\n').length };
      count.textContent = `${value.characters.toLocaleString()} 字符 · ${value.lines} 行`;
      return;
    }
    const content = session.materialize();
    count.textContent = `${Array.from(content).length.toLocaleString()} 字符 · ${content.split(/\r\n|\r|\n/).length} 行`;
  }

  function updateFormatState() {
    const liveFormats = surface!.dataset.mode === 'live' && liveEditor ? liveEditor.activeFormats() : undefined;
    documentProperties.hidden = surface!.dataset.mode !== 'live';
    surface!.querySelectorAll<HTMLButtonElement>('[data-editor-command]').forEach(button => {
      const command = button.dataset.editorCommand!;
      if (['bold', 'italic', 'link', 'code'].includes(command)) button.setAttribute('aria-pressed', String(surface!.dataset.mode === 'live' && liveEditor
        ? liveFormats!.has(command) : Boolean(sourceEditor?.isActive(command))));
    });
  }
  function ensureSourceEditor() {
    if (sourceEditor) return sourceEditor;
    const focused = document.activeElement === fallbackTextarea;
    const editor = mountSourceEditor(host!, { markdown: session.materialize(), selection: pendingEditor.selection,
      label: fallbackTextarea!.getAttribute('aria-label') ?? 'Markdown 正文',
      onChange(raw, selection, userEvent) {
        session.commitSource(raw, selection, userEvent);
        changed(); updateFormatState();
      },
      onSelection(selection) { session.captureSourceSelection(selection); updateFormatState(); },
      onComposition(start) { if (start) session.beginSourceComposition(); else session.endSourceComposition(); },
      history: { undo: () => restoreHistory('undo'), redo: () => restoreHistory('redo') }, save: () => form.requestSubmit() });
    sourceEditor = editor;
    pendingEditor.stop();
    fallbackTextarea!.remove();
    if (focused) sourceEditor.focus();
    return editor;
  }
  const commands: Record<string, () => void> = {
    undo: () => restoreHistory('undo'), redo: () => restoreHistory('redo'),
  };
  pendingEditor.onChange = () => { changed(); updateFormatState(); };
  pendingEditor.onCommand = command => ensureSourceEditor().command(command);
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
  form.addEventListener('formdata', event => { event.formData.set('content', session.materialize()); });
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
      else if (commands[command]) commands[command]();
      else ensureSourceEditor().command(command);
      updateFormatState();
    });
  });
  function focusEditor() {
    if (surface!.dataset.mode === 'live' && liveEditor) liveEditor.focus();
    else if (sourceEditor) sourceEditor.focus();
    else fallbackTextarea!.focus();
  }
  function synchronizeLiveEditor(focus = false) {
    if (!liveEditor) return;
    const frame = session.current();
    if (frame.live) liveEditor.restoreStructure(frame.live, focus);
    else {
      liveEditor.setMarkdown(session.materialize(frame));
      const metadata = propertySelection(session.materialize(frame), frame.source?.selection);
      const capture = liveEditor.captureSourceSelection(metadata ? undefined : frame.source?.selection);
      session.attachLive(capture);
      liveEditor.restoreStructure(capture, focus && !metadata);
      if (metadata) {
        pendingPropertiesSelection = metadata;
        if (focus) openProperties();
      }
    }
  }
  function synchronizeSourceEditor() {
    const frame = session.current();
    const raw = session.materialize(frame);
    if (sourceEditor) sourceEditor.setMarkdown(raw, frame.source?.selection);
    else pendingEditor.setMarkdown(raw, frame.source?.selection);
  }
  const composing = () => Boolean(liveEditor?.composing || sourceEditor?.composing || pendingEditor.composing);
  function restoreHistory(direction: 'undo' | 'redo') {
    if (composing()) return;
    flushLiveInput();
    if (!session[direction]()) return;
    if (surface!.dataset.mode === 'live' && liveEditor) synchronizeLiveEditor(true);
    else { synchronizeSourceEditor(); focusEditor(); }
    changed(); updateCount(); updateFormatState();
  }
  function rememberLiveSelection() {
    if (liveEditor && session.current().live) session.captureLiveSelection(liveEditor.captureStructure());
  }
  function receiveLiveInput(capture: LiveSnapshot, userEvent: string) {
    if (!liveEditor || surface!.dataset.mode !== 'live') return;
    if (session.commitLive(capture, userEvent)) changed();
    updateFormatState();
  }
  function flushLiveInput() {
    if (surface!.dataset.mode === 'live' && liveEditor && !liveEditor.composing) receiveLiveInput(liveEditor.captureStructure(), 'input');
  }
  function showEditor(live: boolean) {
    if (live) session.closeGroup();
    surface!.dataset.mode = live ? 'live' : 'write';
    liveEditor?.setActive(live);
    liveHost.hidden = !live;
    if (sourceEditor) {
      sourceEditor.element.hidden = live;
      if (!live) sourceEditor.requestMeasure();
    }
    fallbackTextarea!.hidden = live || Boolean(sourceEditor);
    updateCount();
  }
  showEditor(false);
  updateFormatState();
  const propertiesDialog = document.createElement('dialog');
  propertiesDialog.className = 'document-properties';
  propertiesDialog.setAttribute('aria-label', '文档属性');
  const propertiesForm = document.createElement('form');
  propertiesForm.method = 'dialog';
  const propertiesLabel = document.createElement('label');
  propertiesLabel.textContent = '文档属性';
  const propertiesInput = document.createElement('textarea');
  propertiesInput.rows = 10;
  propertiesInput.spellcheck = false;
  propertiesLabel.append(propertiesInput);
  const propertiesError = document.createElement('p');
  propertiesError.setAttribute('role', 'alert');
  propertiesError.hidden = true;
  const propertiesActions = document.createElement('div');
  propertiesActions.className = 'btns';
  const cancelProperties = document.createElement('button');
  cancelProperties.type = 'button';
  cancelProperties.className = 'btn';
  cancelProperties.textContent = '取消';
  const applyProperties = document.createElement('button');
  applyProperties.type = 'submit';
  applyProperties.className = 'btn primary';
  applyProperties.textContent = '应用';
  propertiesActions.append(cancelProperties, applyProperties);
  propertiesForm.append(propertiesLabel, propertiesError, propertiesActions);
  propertiesDialog.append(propertiesForm);
  document.body.append(propertiesDialog);
  const propertiesPrefix = (raw: string) => raw.match(/^(\uFEFF?---[\t ]*(?:\r\n|\n|\r))([\s\S]*?)(?<=\r|\n)(---[\t ]*(?:(?:\r\n|\n|\r)|$))/);
  let pendingPropertiesSelection: SourceSelection | undefined;
  function propertySelection(raw: string, selection?: SourceSelection): SourceSelection | undefined {
    if (!selection) return;
    const normalized = raw.replace(/\r\n?/g, '\n');
    const prefix = propertiesPrefix(normalized);
    if (!prefix || Math.max(selection.anchor, selection.head) >= splitEditorMarkdown(normalized).prefix.length) return;
    const offset = prefix[1].length;
    const point = (position: number) => Math.max(0, Math.min(prefix[2].length, position - offset));
    return { anchor: point(selection.anchor), head: point(selection.head) };
  }
  function openProperties() {
    if (composing()) return;
    flushLiveInput();
    const prefix = propertiesPrefix(session.materialize());
    propertiesInput.value = prefix?.[2] ?? '';
    propertiesError.hidden = true;
    propertiesDialog.showModal();
    const selection = pendingPropertiesSelection;
    pendingPropertiesSelection = undefined;
    if (selection) propertiesInput.setSelectionRange(Math.min(selection.anchor, selection.head), Math.max(selection.anchor, selection.head),
      selection.anchor > selection.head ? 'backward' : 'forward');
  }
  documentProperties.addEventListener('click', openProperties);
  cancelProperties.addEventListener('click', () => propertiesDialog.close());
  propertiesForm.addEventListener('submit', event => {
    event.preventDefault();
    const raw = session.materialize();
    const prefix = propertiesPrefix(raw);
    if (/^---[\t ]*$/m.test(propertiesInput.value)) {
      propertiesError.textContent = '属性中不能包含单独一行的 ---';
      propertiesError.hidden = false;
      return;
    }
    if (propertiesInput.value !== (prefix?.[2] ?? '').replace(/\r\n?/g, '\n')) {
      const newline = (prefix?.[1] ?? raw).match(/\r\n|\n|\r/)?.[0] ?? '\n';
      const value = propertiesInput.value.replace(/\r\n|\n|\r/g, newline);
      const bom = !prefix && raw.startsWith('\uFEFF') ? '\uFEFF' : '';
      const next = (prefix?.[1] ?? bom + '---' + newline) + value + (value && !/[\r\n]$/.test(value) ? newline : '')
        + (prefix?.[3] ?? '---' + newline) + raw.slice(prefix?.[0].length ?? bom.length);
      session.closeGroup();
      session.commitSource(next, undefined, 'input.properties');
      if (surface!.dataset.mode === 'live') synchronizeLiveEditor();
      else synchronizeSourceEditor();
      changed(); updateCount(); updateFormatState();
    }
    propertiesDialog.close();
  });
  const focusButton = surface.querySelector<HTMLButtonElement>('[data-focus-editor]')!;
  const setFocus = (active: boolean) => {
    document.body.classList.toggle('editor-focused', active);
    focusButton.setAttribute('aria-pressed', String(active));
    sourceEditor?.requestMeasure();
  };
  focusButton.addEventListener('click', () => setFocus(!document.body.classList.contains('editor-focused')));
  document.addEventListener('keydown', event => {
    if (propertiesDialog.open) {
      if ((event.ctrlKey || event.metaKey) && ['s', 'enter'].includes(event.key.toLowerCase())) event.preventDefault();
      return;
    }
    if (event.key === 'Escape') setFocus(false);
    if (!event.defaultPrevented && !event.isComposing && !composing() && (event.ctrlKey || event.metaKey) && ['s', 'enter'].includes(event.key.toLowerCase())) {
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
    session.closeGroup();
    session.commitSource(draft.content, undefined, 'input.restore');
    if (surface!.dataset.mode === 'live' && liveEditor) synchronizeLiveEditor();
    else synchronizeSourceEditor();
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
    flushLiveInput();
    const blob = new Blob([session.materialize()], { type: 'text/markdown;charset=utf-8' });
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
    const submittedDocument = session.current();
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
      session.markSaved(submittedDocument);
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
  updateFormatState();
  changed();
  if (pending.length === 1 && pending[0].version === (version?.value ?? '') && !dirty()) restoreDraft(pending[0], false);
  async function waitForSourceInput() {
    await pendingEditor.waitForComposition();
    while (sourceEditor?.composing) await new Promise<void>(resolve => setTimeout(resolve, 16));
  }
  void mountVditorEditor(liveHost, { markdown: async () => { await waitForSourceInput(); return session.materialize(); },
    label: fallbackTextarea.getAttribute('aria-label') ?? 'Markdown 正文', beforeChange: rememberLiveSelection,
    renderContext: { vault, uri, contextUri: previewContextUri, language: () => language?.value },
    onStructure: receiveLiveInput, closeGroup: () => session.closeGroup(), history: { undo: commands.undo, redo: commands.redo } }).then(async editor => {
    await waitForSourceInput();
    const focused = document.activeElement === fallbackTextarea || Boolean(sourceEditor?.element.contains(document.activeElement));
    liveEditor = editor;
    const markdown = session.materialize();
    if (!liveEditor.matchesMarkdown(markdown)) liveEditor.setMarkdown(markdown);
    const selected = sourceEditor || pendingEditor.preserveSelection ? session.current().source?.selection : undefined;
    const metadata = propertySelection(markdown, selected);
    const capture = liveEditor.captureSourceSelection(metadata ? undefined : selected);
    session.attachLive(capture);
    showEditor(true);
    liveEditor.restoreStructure(capture, focused && !metadata);
    if (metadata) {
      pendingPropertiesSelection = metadata;
      if (focused) openProperties();
    }
    sourceEditor?.destroy();
    sourceEditor = undefined;
    pendingEditor.stop();
    fallbackTextarea!.remove();
    updateFormatState();
    surface.dataset.editorReady = 'true';
    document.addEventListener('selectionchange', updateFormatState);
  }).catch(async () => {
    await waitForSourceInput();
    liveEditor?.destroy();
    liveEditor = undefined;
    liveHost.remove();
    ensureSourceEditor();
    showEditor(false);
    updateFormatState();
    surface.dataset.editorReady = 'true';
    status.textContent = '实时编辑暂不可用，仍可书写和保存';
  });
}
