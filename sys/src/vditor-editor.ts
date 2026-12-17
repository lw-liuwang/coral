import { installVditorCompatibility } from './vditor-compat.js';
import { ChangeSet, Text, type StateEffect } from '@codemirror/state';
import { setLiveDisplay, setLiveSnapshot, type LiveDisplayEffect, type LiveEditorSnapshot } from './editor-history.js';
import { IRDocument, irDocumentMarkdown, type IRDocumentUpdate } from './vditor-document.js';
import { createVditorRenderer } from './vditor-render.js';
import { IRStructureCapture } from './vditor-capture.js';
import type { ImportContext, LiveSnapshot } from './editor-session.js';

export interface LiveInputCapture {
  markdown: string;
  sourceVersion?: object;
  source?: { before?: Text; document: Text; changes: ChangeSet };
  selection?: LiveEditorSnapshot['selection'];
  effect: StateEffect<LiveDisplayEffect> | StateEffect<LiveEditorSnapshot | null>;
}

interface VditorState {
  lute: Parameters<typeof installVditorCompatibility>[0];
  ir: { element: HTMLElement; composingLock: boolean; processTimeoutId: number };
  toolbar: { elements: Record<string, HTMLElement> };
  undo: {
    addToUndoStack(state: VditorState): void;
    undo(state: VditorState): void;
    redo(state: VditorState): void;
  };
}

interface VditorInstance {
  ready: Promise<void>;
  vditor: VditorState;
  getValue(): string;
  setValue(markdown: string, clearStack: boolean): void;
  captureIRSnapshot(): Pick<LiveEditorSnapshot, 'html' | 'selection'>;
  restoreIRSnapshot(snapshot: Pick<LiveEditorSnapshot, 'html' | 'selection'>, options?: { focus?: boolean }): void;
  focus(): void;
  destroy(): void;
}

interface VditorModule {
  default: new (host: HTMLElement, options: Record<string, unknown>) => VditorInstance;
}

export function splitEditorMarkdown(markdown: string) {
  const frontmatter = markdown.match(/^\uFEFF?---[\t ]*(?:\r\n|\n|\r)[\s\S]*?(?:\r\n|\n|\r)---[\t ]*(?:(?:\r\n|\n|\r)|$)/);
  let prefix = frontmatter?.[0] ?? (markdown.startsWith('\uFEFF') ? '\uFEFF' : '');
  if (frontmatter) prefix += markdown.slice(prefix.length).match(/^(?:[\t ]*(?:\r\n|\n|\r))*/)?.[0] ?? '';
  return { prefix, body: markdown.slice(prefix.length) };
}

function importEditorMarkdown(value: string, original: string, source: ReturnType<typeof splitEditorMarkdown>, baseline: string) {
  if (value === baseline) return original;
  const ending = source.body.match(/(?:\r\n|\n|\r)$/)?.[0];
  let body = ending ? value : value.replace(/\n$/, '');
  const newline = original.match(/\r\n|\n|\r/)?.[0];
  if (newline && newline !== '\n') body = body.replace(/\n/g, newline);
  return source.prefix + body;
}

let stylesheet: Promise<void> | undefined;
function loadStylesheet() {
  return stylesheet ??= new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/static/vditor/index.css';
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => { stylesheet = undefined; link.remove(); reject(new Error('无法加载编辑器样式')); }, { once: true });
    document.head.append(link);
  });
}

export async function mountVditorEditor(host: HTMLElement, options: {
  markdown: string;
  label?: string;
  onChange?: (markdown: string, userEvent: string) => void;
  onTransaction?: (capture: LiveInputCapture, userEvent: string) => void;
  onStructure?: (snapshot: LiveSnapshot, userEvent: string) => void;
  beforeChange?: () => void;
  closeGroup?: () => void;
  history?: { undo(): void; redo(): void };
  renderContext?: Parameters<typeof createVditorRenderer>[0];
}) {
  const moduleUrl = '/static/vditor/index.js';
  const [module] = await Promise.all([import(moduleUrl) as Promise<VditorModule>, loadStylesheet()]);
  let original = options.markdown;
  let source = splitEditorMarkdown(original);
  let previous = original;
  let baseline = '';
  let destroyed = false;
  let initialized = false;
  let restoring = false;
  let pendingUserEvent = 'input';
  const renderer = options.renderContext && createVditorRenderer({ ...options.renderContext, frontmatter: () => source.prefix });
  if (host.hidden) renderer?.setActive(false, host);
  const engine = new module.default(host, {
    cdn: '/static/vditor', mode: 'ir', value: '', height: '100%', minHeight: 300,
    cache: { enable: false }, toolbar: ['headings', 'bold', 'italic', 'link', 'code', 'list', 'check', 'quote'],
    nativeHistory: !options.history,
    previewRender: renderer?.previewRender,
    toolbarConfig: { hide: true }, icon: '',
    preview: { hljs: { enable: false }, markdown: { autoSpace: false, fixTermTypo: false }, render: { media: { enable: false } } },
    input: () => emit(),
    dispatchIRTransaction: (options.onTransaction || options.onStructure) && options.history ? () => emit() : undefined,
  });
  try { await engine.ready; }
  catch (error) { renderer?.destroy(); engine.destroy(); throw error; }
  installVditorCompatibility(engine.vditor.lute);
  const exportMarkdown = engine.vditor.lute.VditorIRDOM2Md.bind(engine.vditor.lute);
  let exportedHTML: string | undefined;
  let exportedMarkdown = '';
  engine.vditor.lute.VditorIRDOM2Md = html => {
    if (html !== exportedHTML) {
      const markdown = exportMarkdown(html);
      exportedHTML = html;
      exportedMarkdown = markdown;
    }
    return exportedMarkdown;
  };
  engine.setValue(source.body, true);
  baseline = engine.getValue();
  initialized = true;
  const element = engine.vditor.ir.element;
  element.setAttribute('role', 'textbox');
  element.setAttribute('aria-label', options.label ?? 'Markdown 正文');
  element.setAttribute('aria-multiline', 'true');
  host.classList.add('coral-vditor');
  renderer?.render(element);
  let irDocument: IRDocument | undefined;
  let structureDocument: IRStructureCapture | undefined;
  let structureContext: ImportContext | undefined;
  const structureExports = new WeakMap<LiveSnapshot, string>();
  let importContext: { original: Text; baseline: Text; prefix: Text; keepEnding: boolean } | undefined;
  let sourceMemo: {
    rawSource: IRDocumentUpdate['state']['rawSource'];
    normalized: Text;
    projection: ChangeSet;
    source: NonNullable<LiveInputCapture['source']>;
    markdown(): string;
    sourceVersion: object;
  } | undefined;
  const resetDocument = () => {
    sourceMemo = undefined;
    importContext = undefined;
    irDocument?.destroy();
    irDocument = undefined;
    structureDocument?.destroy();
    structureDocument = undefined;
  };

  function importedMarkdown(value: string) {
    return importEditorMarkdown(value, original, source, baseline);
  }

  function getMarkdown() {
    return importedMarkdown(engine.getValue());
  }

  function captureStructure(): LiveSnapshot {
    if (!structureContext || structureContext.original !== original || structureContext.baseline !== baseline) structureContext = { original, baseline };
    return (structureDocument ??= new IRStructureCapture(element)).read(structureContext);
  }

  function exportStructure(snapshot: LiveSnapshot) {
    let markdown = structureExports.get(snapshot);
    if (markdown === undefined) {
      const value = engine.vditor.lute.VditorIRDOM2Md(snapshot.display.toString());
      const context = snapshot.context;
      markdown = importEditorMarkdown(value, context.original, splitEditorMarkdown(context.original), context.baseline);
      structureExports.set(snapshot, markdown);
    }
    return markdown;
  }

  function readDocument() {
    const update = (irDocument ??= new IRDocument(element)).read();
    if (!update) sourceMemo = undefined;
    return update;
  }

  function captureDocumentDisplay(update: IRDocumentUpdate | undefined) {
    if (!update) {
      const snapshot = { ...engine.captureIRSnapshot(), original, baseline };
      return { selection: snapshot.selection, effect: setLiveSnapshot.of(snapshot) };
    }
    const context = { selection: update.state.selection, original, baseline };
    const snapshot = { display: update.state.display, context };
    const value = update.before
      ? { kind: 'patch' as const, before: update.before.display, snapshot, displayChanges: update.displayChanges }
      : { kind: 'replace' as const, snapshot };
    return { selection: context.selection, effect: setLiveDisplay.of(value) };
  }

  function captureInput(): LiveInputCapture {
    const update = readDocument();
    if (update && sourceMemo?.rawSource !== update.state.rawSource) {
      const normalized = update.state.source.normalized;
      const context = importContext ??= { original: Text.of(original.split(/\r\n?|\n/)),
        baseline: Text.of(baseline.split('\n')), prefix: Text.of(source.prefix.split(/\r\n?|\n/)),
        keepEnding: /(?:\r\n|\n|\r)$/.test(source.body) };
      const atBaseline = normalized.eq(context.baseline);
      if (atBaseline) context.baseline = normalized;
      const end = normalized.length - (context.keepEnding ? 0 : 1);
      let projection = ChangeSet.of([{ from: 0, insert: context.prefix }, { from: end, to: normalized.length }], normalized.length, '\n');
      let document = projection.apply(normalized);
      if (atBaseline && !document.eq(context.original)) {
        document = context.original;
        projection = ChangeSet.of({ from: 0, to: normalized.length, insert: document }, normalized.length, '\n');
      }
      const previous = sourceMemo;
      const changes = previous && update.before?.source.normalized === previous.normalized
        ? previous.projection.invert(previous.normalized).compose(update.markdownChanges).compose(projection)
        : ChangeSet.of({ from: 0, to: previous?.source.document.length ?? 0, insert: document }, previous?.source.document.length ?? 0, '\n');
      const capturedOriginal = original;
      const capturedSource = source;
      const capturedBaseline = baseline;
      const state = update.state;
      let markdown: string | undefined;
      sourceMemo = { rawSource: state.rawSource, normalized, projection,
        source: { before: previous?.source.document, document, changes }, sourceVersion: {},
        markdown: () => markdown ??= importEditorMarkdown(irDocumentMarkdown(state), capturedOriginal, capturedSource, capturedBaseline) };
    }
    const memo = sourceMemo;
    const fallback = memo ? undefined : getMarkdown();
    const capture: LiveInputCapture = {
      get markdown() { return memo ? memo.markdown() : fallback!; },
      sourceVersion: memo?.sourceVersion,
      source: memo?.source,
      ...captureDocumentDisplay(update),
    };
    return capture;
  }

  function emit(userEvent = 'input', structureEvent = pendingUserEvent) {
    if (!initialized || destroyed || restoring || engine.vditor.ir.composingLock) return;
    renderer?.render(element);
    const capture = options.onTransaction ? captureInput() : undefined;
    const markdown = options.onChange ? capture ? capture.markdown : getMarkdown() : undefined;
    const changed = markdown !== undefined && markdown !== previous;
    if (markdown !== undefined) previous = markdown;
    if (capture) options.onTransaction?.(capture, userEvent);
    if (options.onStructure) options.onStructure(captureStructure(), structureEvent);
    if (changed) options.onChange?.(markdown!, userEvent);
  }

  const input = (event: Event) => {
    const inputType = event instanceof InputEvent ? event.inputType : '';
    const userEvent = inputType.startsWith('delete') ? 'delete' : inputType.startsWith('insertFrom') ? 'input.paste' : 'input.type';
    const structureEvent = event.type === 'compositionend' ? 'input.compose'
      : inputType === 'insertText' ? 'input.type'
      : inputType === 'deleteContentBackward' ? 'delete.backward'
      : inputType === 'deleteContentForward' ? 'delete.forward' : 'input';
    pendingUserEvent = structureEvent;
    queueMicrotask(() => emit(userEvent, structureEvent));
  };
  const beforeInput = (event: InputEvent) => {
    if (event.isComposing || engine.vditor.ir.composingLock) return;
    if (options.history && ['historyUndo', 'historyRedo'].includes(event.inputType)) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.inputType === 'historyRedo') options.history.redo();
      else options.history.undo();
      return;
    }
    pendingUserEvent = event.inputType === 'insertText' ? 'input.type'
      : event.inputType === 'deleteContentBackward' ? 'delete.backward'
      : event.inputType === 'deleteContentForward' ? 'delete.forward' : 'input';
    if (pendingUserEvent === 'input') options.closeGroup?.();
    options.beforeChange?.();
  };
  const compositionStart = () => {
    pendingUserEvent = 'input.compose';
    options.closeGroup?.();
    options.beforeChange?.();
  };
  const clipboardInput = (event: Event) => {
    if (engine.vditor.ir.composingLock) return;
    pendingUserEvent = event.type === 'cut' ? 'delete.cut' : 'input.paste';
    options.closeGroup?.();
    options.beforeChange?.();
    queueMicrotask(() => emit(event.type === 'cut' ? 'delete.cut' : 'input.paste', event.type === 'cut' ? 'delete.cut' : 'input.paste'));
  };
  const checkpoint = () => {
    if (engine.vditor.ir.composingLock) return;
    clearTimeout(engine.vditor.ir.processTimeoutId);
    engine.vditor.undo.addToUndoStack(engine.vditor);
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || engine.vditor.ir.composingLock) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', 'Tab'].includes(event.key)) options.closeGroup?.();
    if (['Enter', 'Tab', 'Backspace', 'Delete'].includes(event.key)) {
      pendingUserEvent = event.key === 'Backspace' ? 'delete.backward' : event.key === 'Delete' ? 'delete.forward' : 'input';
      const structureEvent = pendingUserEvent;
      options.beforeChange?.();
      queueMicrotask(() => emit(['Backspace', 'Delete'].includes(event.key) ? 'delete' : 'input.type', structureEvent));
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (options.history && (key === 'z' || key === 'y')) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (key === 'y' || event.shiftKey) options.history.redo();
      else options.history.undo();
      return;
    }
    if (key === 'z' && !event.shiftKey) checkpoint();
    if (['b', 'i', 'k', 'u', 'l', 'j'].includes(key)) {
      pendingUserEvent = 'input.format';
      options.closeGroup?.();
      options.beforeChange?.();
      queueMicrotask(() => emit('input.format', 'input.format'));
    }
  };
  element.addEventListener('beforeinput', beforeInput, true);
  element.addEventListener('compositionstart', compositionStart, true);
  for (const name of ['paste', 'cut', 'drop']) element.addEventListener(name, clipboardInput, true);
  element.addEventListener('input', input);
  element.addEventListener('compositionend', input);
  element.addEventListener('keydown', keydown, true);
  const closeGroup = () => options.closeGroup?.();
  element.addEventListener('pointerdown', closeGroup, true);
  element.addEventListener('blur', closeGroup);

  return {
    element,
    getMarkdown,
    captureStructure,
    exportStructure,
    get composing() { return engine.vditor.ir.composingLock; },
    captureDisplay() { return captureDocumentDisplay(readDocument()); },
    captureInput,
    capture(): LiveEditorSnapshot {
      return { ...engine.captureIRSnapshot(), original, baseline };
    },
    restore(snapshot: LiveEditorSnapshot, focus = false) {
      restoring = true;
      try {
        original = snapshot.original;
        source = splitEditorMarkdown(original);
        baseline = snapshot.baseline;
        engine.restoreIRSnapshot(snapshot, { focus });
        renderer?.render(element);
        previous = getMarkdown();
        resetDocument();
      } finally { restoring = false; }
    },
    restoreStructure(snapshot: LiveSnapshot, focus = false) {
      restoring = true;
      try {
        original = snapshot.context.original;
        source = splitEditorMarkdown(original);
        baseline = snapshot.context.baseline;
        structureContext = snapshot.context;
        engine.restoreIRSnapshot({ html: snapshot.display.toString(), selection: snapshot.selection }, { focus });
        renderer?.render(element);
        resetDocument();
      } finally { restoring = false; }
    },
    command(command: string) {
      pendingUserEvent = 'input.format';
      options.closeGroup?.();
      options.beforeChange?.();
      const name = command === 'task' ? 'check' : command === 'heading' ? 'headings' : command;
      const selector = name === 'headings' ? 'button[data-tag="h2"]' : 'button';
      const button = engine.vditor.toolbar.elements[name]?.querySelector<HTMLElement>(selector);
      if (['bold', 'italic', 'link'].includes(command)) button?.classList.toggle('vditor-menu--current', this.isActive(command));
      const eventName = navigator.userAgent.includes('iPhone') ? 'touchstart' : 'click';
      button?.dispatchEvent(new Event(eventName, { bubbles: true, cancelable: true }));
      emit('input.format', 'input.format');
    },
    isActive(command: string) {
      const selection = getSelection();
      const node = selection?.anchorNode;
      const parent = node instanceof Element ? node : node?.parentElement;
      if (!parent || !element.contains(parent)) return false;
      const selector: Record<string, string> = { bold: '[data-type="strong"]', italic: '[data-type="em"]', link: '[data-type="a"]', code: '[data-type="code-block"]' };
      return Boolean(selector[command] && parent.closest(selector[command]));
    },
    setMarkdown(markdown: string) {
      original = markdown;
      source = splitEditorMarkdown(markdown);
      previous = markdown;
      engine.setValue(source.body, true);
      baseline = engine.getValue();
      renderer?.render(element);
      resetDocument();
    },
    setActive(active: boolean) { renderer?.setActive(active, element); },
    render() { renderer?.render(element); },
    focus() { engine.focus(); },
    undo() { checkpoint(); engine.vditor.undo.undo(engine.vditor); emit(); },
    redo() { engine.vditor.undo.redo(engine.vditor); emit(); },
    destroy() {
      destroyed = true;
      sourceMemo = undefined;
      irDocument?.destroy();
      structureDocument?.destroy();
      element.removeEventListener('input', input);
      element.removeEventListener('beforeinput', beforeInput, true);
      element.removeEventListener('compositionstart', compositionStart, true);
      for (const name of ['paste', 'cut', 'drop']) element.removeEventListener(name, clipboardInput, true);
      element.removeEventListener('compositionend', input);
      element.removeEventListener('keydown', keydown, true);
      element.removeEventListener('pointerdown', closeGroup, true);
      element.removeEventListener('blur', closeGroup);
      host.classList.remove('coral-vditor');
      renderer?.destroy();
      engine.destroy();
    },
  };
}
