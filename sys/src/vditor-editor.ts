import { installVditorCompatibility } from './vditor-compat.js';
import { createVditorRenderer } from './vditor-render.js';
import { IRStructureCapture } from './vditor-capture.js';
import { isIRTrailingFiller, trailingFillerAttribute } from './vditor-filler.js';
import { mapSourceSelection } from './editor-source-selection.js';
import type { SourceSelection, ImportContext, LiveSnapshot } from './editor-session.js';

interface VditorState {
  lute: Parameters<typeof installVditorCompatibility>[0];
  ir: { element: HTMLElement; composingLock: boolean };
  toolbar: { elements: Record<string, HTMLElement> };
}

interface VditorInstance {
  ready: Promise<void>;
  vditor: VditorState;
  getValue(): string;
  setValue(markdown: string, clearStack: boolean): string;
  restoreIRSnapshot(snapshot: { html: string; selection?: LiveSnapshot['selection'] }, options?: { focus?: boolean }): void;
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
  markdown: string | (() => string | Promise<string>);
  label?: string;
  onStructure: (snapshot: LiveSnapshot, userEvent: string) => void;
  beforeChange?: () => void;
  closeGroup?: () => void;
  history: { undo(): void; redo(): void };
  renderContext?: Parameters<typeof createVditorRenderer>[0];
}) {
  const moduleUrl = '/static/vditor/index.js';
  const [module] = await Promise.all([import(moduleUrl) as Promise<VditorModule>, loadStylesheet()]);
  let original = typeof options.markdown === 'string' ? options.markdown : '';
  let source = splitEditorMarkdown(original);
  let baseline = '';
  let destroyed = false;
  let initialized = false;
  let restoring = false;
  let pendingUserEvent = 'input';
  let selectionForFocus: LiveSnapshot['selection'];
  const renderer = options.renderContext && createVditorRenderer({ ...options.renderContext, frontmatter: () => source.prefix });
  if (host.hidden) renderer?.setActive(false, host);
  const engine = new module.default(host, {
    cdn: '/static/vditor', mode: 'ir', value: '', height: '100%', minHeight: 300,
    cache: { enable: false }, toolbar: ['headings', 'bold', 'italic', 'link', 'code', 'list', 'check', 'quote'],
    nativeHistory: false,
    previewRender: renderer?.previewRender,
    toolbarConfig: { hide: true }, icon: '',
    preview: { hljs: { enable: false }, markdown: { autoSpace: false, fixTermTypo: false }, render: { media: { enable: false } } },
    input: () => emit(),
    dispatchIRTransaction: () => emit(),
  });
  let sourceImport: { markdown: string; html: string } | undefined;
  let element: HTMLElement;
  try {
    await engine.ready;
    if (typeof options.markdown === 'function') {
      original = await options.markdown();
      source = splitEditorMarkdown(original);
    }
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
    sourceImport = { markdown: source.body, html: engine.setValue(source.body, true) };
    baseline = engine.getValue();
    initialized = true;
    element = engine.vditor.ir.element;
    element.setAttribute('role', 'textbox');
    element.setAttribute('aria-label', options.label ?? 'Markdown 正文');
    element.setAttribute('aria-multiline', 'true');
    host.classList.add('coral-vditor');
    renderer?.render(element);
  } catch (error) {
    destroyed = true;
    host.classList.remove('coral-vditor');
    renderer?.destroy();
    engine.destroy();
    throw error;
  }
  let structureDocument: IRStructureCapture | undefined;
  let structureContext: ImportContext | undefined;
  const structureExports = new WeakMap<LiveSnapshot, string>();
  const resetDocument = () => {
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

  function captureSourceSelection(selection?: SourceSelection): LiveSnapshot {
    const imported = sourceImport;
    sourceImport = undefined;
    if (!selection) return captureStructure();
    const normalized = splitEditorMarkdown(original.replace(/\r\n?/g, '\n'));
    const prefix = normalized.prefix.length;
    const bodySelection = { anchor: Math.max(0, selection.anchor - prefix), head: Math.max(0, selection.head - prefix) };
    const mapped = mapSourceSelection(engine.vditor.lute, normalized.body, bodySelection, imported).selection;
    for (const point of [mapped.anchor, mapped.focus]) {
      const node = point.path.reduce((node, index) => node.childNodes[index], element as Node);
      const parent = node instanceof Element ? node : node.parentElement;
      for (let ancestor = parent; ancestor && ancestor !== element; ancestor = ancestor.parentElement) {
        if (ancestor.classList.contains('vditor-ir__node')) ancestor.classList.add('vditor-ir__node--expand');
      }
    }
    selectionForFocus = mapped;
    return { ...captureStructure(), selection: mapped };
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

  function activeFormats() {
    const active = new Set<string>();
    const selection = getSelection();
    const node = selection?.anchorNode;
    let parent = node instanceof Element ? node : node?.parentElement;
    if (!parent || !element.contains(parent)) return active;
    while (parent && parent !== element) {
      const type = parent.getAttribute('data-type');
      if (type === 'strong') active.add('bold');
      else if (type === 'em') active.add('italic');
      else if (type === 'a') active.add('link');
      else if (type === 'code-block') active.add('code');
      parent = parent.parentElement;
    }
    return active;
  }

  function focusSnapshot(selection: LiveSnapshot['selection'], focus: boolean) {
    if (!focus) return;
    element.focus();
    if (!selection) return;
    const point = (path: number[]) => path.reduce((node, index) => node.childNodes[index], element as Node);
    element.ownerDocument.getSelection()!.setBaseAndExtent(point(selection.anchor.path), selection.anchor.offset,
      point(selection.focus.path), selection.focus.offset);
  }

  function emit(userEvent = pendingUserEvent) {
    if (!initialized || destroyed || restoring || engine.vditor.ir.composingLock) return;
    retireTrailingFillers();
    renderer?.render(element);
    options.onStructure(captureStructure(), userEvent);
  }

  function retireTrailingFillers(event?: Event) {
    const committedText = event instanceof CompositionEvent ? Boolean(event.data)
      : event instanceof InputEvent && !event.isComposing && Boolean(event.data);
    const selection = element.ownerDocument.getSelection();
    for (const filler of Array.from(element.querySelectorAll(`[${trailingFillerAttribute}]`))) {
      if (filler.parentNode !== element || !isIRTrailingFiller(filler)
        || committedText && (filler.contains(selection?.anchorNode ?? null) || filler.contains(selection?.focusNode ?? null))) {
        filler.removeAttribute(trailingFillerAttribute);
      }
    }
  }

  const captureInput = (event: Event) => {
    if (event.type === 'compositionend' || !(event instanceof InputEvent && event.isComposing) && !engine.vditor.ir.composingLock) retireTrailingFillers(event);
  };
  const input = (event: Event) => {
    const inputType = event instanceof InputEvent ? event.inputType : '';
    const structureEvent = event.type === 'compositionend' ? 'input.compose'
      : inputType === 'insertText' ? 'input.type'
      : inputType === 'deleteContentBackward' ? 'delete.backward'
      : inputType === 'deleteContentForward' ? 'delete.forward' : 'input';
    pendingUserEvent = structureEvent;
    queueMicrotask(() => emit(structureEvent));
  };
  const beforeInput = (event: InputEvent) => {
    if (event.isComposing || engine.vditor.ir.composingLock) return;
    if (['historyUndo', 'historyRedo'].includes(event.inputType)) {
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
    queueMicrotask(() => emit(event.type === 'cut' ? 'delete.cut' : 'input.paste'));
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || engine.vditor.ir.composingLock) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', 'Tab'].includes(event.key)) options.closeGroup?.();
    if (['Enter', 'Tab', 'Backspace', 'Delete'].includes(event.key)) {
      pendingUserEvent = event.key === 'Backspace' ? 'delete.backward' : event.key === 'Delete' ? 'delete.forward' : 'input';
      const structureEvent = pendingUserEvent;
      options.beforeChange?.();
      queueMicrotask(() => emit(structureEvent));
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault(); event.stopImmediatePropagation();
      if (key === 'y' || event.shiftKey) options.history.redo();
      else options.history.undo();
      return;
    }
    if (['b', 'i', 'k', 'u', 'l', 'j'].includes(key)) {
      pendingUserEvent = 'input.format';
      options.closeGroup?.();
      options.beforeChange?.();
      queueMicrotask(() => emit('input.format'));
    }
  };
  element.addEventListener('beforeinput', beforeInput, true);
  element.addEventListener('compositionstart', compositionStart, true);
  for (const name of ['paste', 'cut', 'drop']) element.addEventListener(name, clipboardInput, true);
  element.addEventListener('input', captureInput, true);
  element.addEventListener('compositionend', captureInput, true);
  element.addEventListener('input', input);
  element.addEventListener('compositionend', input);
  element.addEventListener('keydown', keydown, true);
  const closeGroup = () => options.closeGroup?.();
  const pointerdown = () => { selectionForFocus = undefined; closeGroup(); };
  element.addEventListener('pointerdown', pointerdown, true);
  element.addEventListener('blur', closeGroup);

  return {
    element,
    getMarkdown,
    matchesMarkdown(markdown: string) { return markdown === original; },
    captureStructure,
    captureSourceSelection,
    exportStructure,
    activeFormats,
    get composing() { return engine.vditor.ir.composingLock; },
    restoreStructure(snapshot: LiveSnapshot, focus = false) {
      restoring = true;
      try {
        sourceImport = undefined;
        original = snapshot.context.original;
        source = splitEditorMarkdown(original);
        baseline = snapshot.context.baseline;
        structureContext = snapshot.context;
        selectionForFocus = focus ? undefined : snapshot.selection;
        const html = snapshot.display.toString();
        if (element.innerHTML === html && (!focus || !snapshot.selection)) focusSnapshot(snapshot.selection, focus);
        else {
          engine.restoreIRSnapshot({ html, selection: snapshot.selection }, { focus });
          renderer?.render(element);
        }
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
      emit('input.format');
    },
    isActive(command: string) {
      return activeFormats().has(command);
    },
    setMarkdown(markdown: string) {
      original = markdown;
      source = splitEditorMarkdown(markdown);
      sourceImport = { markdown: source.body, html: engine.setValue(source.body, true) };
      baseline = engine.getValue();
      renderer?.render(element);
      selectionForFocus = undefined;
      resetDocument();
    },
    setActive(active: boolean) { renderer?.setActive(active, element); },
    render() { renderer?.render(element); },
    focus() {
      const selected = selectionForFocus;
      if (!selected) { engine.focus(); return; }
      selectionForFocus = undefined;
      const point = (path: number[]) => path.reduce((node, index) => node.childNodes[index], element as Node);
      element.focus();
      element.ownerDocument.getSelection()!.setBaseAndExtent(point(selected.anchor.path), selected.anchor.offset,
        point(selected.focus.path), selected.focus.offset);
    },
    destroy() {
      destroyed = true;
      structureDocument?.destroy();
      element.removeEventListener('input', captureInput, true);
      element.removeEventListener('compositionend', captureInput, true);
      element.removeEventListener('input', input);
      element.removeEventListener('beforeinput', beforeInput, true);
      element.removeEventListener('compositionstart', compositionStart, true);
      for (const name of ['paste', 'cut', 'drop']) element.removeEventListener(name, clipboardInput, true);
      element.removeEventListener('compositionend', input);
      element.removeEventListener('keydown', keydown, true);
      element.removeEventListener('pointerdown', pointerdown, true);
      element.removeEventListener('blur', closeGroup);
      host.classList.remove('coral-vditor');
      renderer?.destroy();
      engine.destroy();
    },
  };
}
