import { EditorSession, type LiveSnapshot, type SourceSelection } from './editor-session.js';

export interface TextareaEditor {
  readonly session: EditorSession;
  readonly selection: SourceSelection;
  readonly composing: boolean;
  readonly preserveSelection: boolean;
  onChange?: () => void;
  onCommand?: (command: string) => void;
  exportLive?: (snapshot: LiveSnapshot) => string;
  setMarkdown(raw: string, selection?: SourceSelection): void;
  waitForComposition(): Promise<void>;
  stop(): void;
}

export function mountTextareaEditor(textarea: HTMLTextAreaElement): TextareaEditor {
  const document = textarea.ownerDocument;
  let preserveSelection = document.activeElement === textarea || textarea.selectionStart !== 0 || textarea.selectionEnd !== 0
    || textarea.value !== textarea.defaultValue;
  let composing = false;
  let ending = false;
  let stopped = false;
  let displayedValue = textarea.value;
  let compositionTimer: ReturnType<typeof setTimeout> | undefined;
  const compositionWaiters = new Set<() => void>();
  const selection = (): SourceSelection => textarea.selectionDirection === 'backward'
    ? { anchor: textarea.selectionEnd, head: textarea.selectionStart }
    : { anchor: textarea.selectionStart, head: textarea.selectionEnd };
  const session = new EditorSession({ raw: textarea.value,
    ...(preserveSelection ? { selection: selection() } : {}) }, snapshot => editor.exportLive!(snapshot));
  session.markSaved({ source: { raw: textarea.defaultValue } });

  function captureSelection() {
    if (preserveSelection) session.captureSourceSelection(selection());
  }
  function inputKind(inputType: string) {
    return composing || inputType === 'insertFromComposition' ? 'input.type.compose'
      : inputType === 'insertText' ? 'input.type'
      : inputType === 'deleteContentBackward' ? 'delete.backward'
      : inputType === 'deleteContentForward' ? 'delete.forward' : 'input';
  }
  function commitInput(inputType = '') {
    if (textarea.value === displayedValue) {
      captureSelection();
      return;
    }
    displayedValue = textarea.value;
    if (session.commitSource(textarea.value, selection(), inputKind(inputType))) editor.onChange?.();
  }
  function resolveComposition() {
    for (const resolve of compositionWaiters) resolve();
    compositionWaiters.clear();
  }
  function finishComposition() {
    clearTimeout(compositionTimer);
    compositionTimer = undefined;
    if (!composing) return;
    commitInput();
    session.endSourceComposition();
    session.closeGroup();
    composing = false;
    ending = false;
    resolveComposition();
  }
  function beginComposition() {
    if (composing) return;
    composing = true;
    session.beginSourceComposition();
  }
  const compositionStart = () => {
    if (ending) finishComposition();
    captureSelection();
    beginComposition();
  };
  const compositionEnd = () => {
    commitInput();
    ending = true;
    clearTimeout(compositionTimer);
    compositionTimer = setTimeout(finishComposition, 0);
  };
  function restoreHistory(direction: 'undo' | 'redo') {
    if (composing) return;
    captureSelection();
    if (!session[direction]()) return;
    editor.setMarkdown(session.materialize(), session.current().source?.selection);
    editor.onChange?.();
  }
  function isCompositionInput(event: InputEvent) {
    return event.isComposing || ['insertCompositionText', 'deleteCompositionText', 'deleteByComposition'].includes(event.inputType);
  }
  const beforeInput = (event: InputEvent) => {
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
      event.preventDefault();
      restoreHistory(event.inputType === 'historyUndo' ? 'undo' : 'redo');
      return;
    }
    captureSelection();
    if (isCompositionInput(event)) beginComposition();
    else if (inputKind(event.inputType) === 'input') session.closeGroup();
  };
  const input = (event: Event) => {
    if (event instanceof InputEvent && isCompositionInput(event)) beginComposition();
    commitInput(event instanceof InputEvent ? event.inputType : '');
  };
  const focus = () => {
    preserveSelection = true;
    captureSelection();
  };
  const blur = () => {
    captureSelection();
    if (!composing) session.closeGroup();
  };
  const selectionChange = () => {
    if (!composing && document.activeElement === textarea) captureSelection();
  };
  const closeGroup = () => {
    if (ending) finishComposition();
    if (!composing) session.closeGroup();
  };
  const keydown = (event: KeyboardEvent) => {
    if (ending && !event.isComposing) finishComposition();
    if (event.defaultPrevented || event.isComposing || composing) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Tab', 'Enter'].includes(event.key)) {
      session.closeGroup();
    }
    if ((!event.ctrlKey && !event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      restoreHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (key === 'a') session.closeGroup();
    const command = key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'f' ? 'search' : undefined;
    if (command && !event.shiftKey && editor.onCommand) {
      event.preventDefault();
      captureSelection();
      session.closeGroup();
      editor.onCommand(command);
    }
  };
  textarea.addEventListener('beforeinput', beforeInput);
  textarea.addEventListener('input', input);
  textarea.addEventListener('compositionstart', compositionStart);
  textarea.addEventListener('compositionend', compositionEnd);
  textarea.addEventListener('focus', focus);
  textarea.addEventListener('blur', blur);
  textarea.addEventListener('keydown', keydown);
  textarea.addEventListener('pointerdown', closeGroup);
  textarea.addEventListener('copy', closeGroup);
  textarea.addEventListener('cut', closeGroup);
  textarea.addEventListener('paste', closeGroup);
  document.addEventListener('selectionchange', selectionChange);

  const editor: TextareaEditor = {
    session,
    get selection() { return selection(); },
    get composing() { return composing; },
    get preserveSelection() { return preserveSelection; },
    setMarkdown(raw, selected) {
      textarea.value = raw;
      displayedValue = textarea.value;
      if (selected) textarea.setSelectionRange(Math.min(selected.anchor, selected.head), Math.max(selected.anchor, selected.head),
        selected.anchor > selected.head ? 'backward' : 'forward');
    },
    async waitForComposition() {
      do {
        if (composing) await new Promise<void>(resolve => compositionWaiters.add(resolve));
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      } while (composing);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      finishComposition();
      textarea.removeEventListener('beforeinput', beforeInput);
      textarea.removeEventListener('input', input);
      textarea.removeEventListener('compositionstart', compositionStart);
      textarea.removeEventListener('compositionend', compositionEnd);
      textarea.removeEventListener('focus', focus);
      textarea.removeEventListener('blur', blur);
      textarea.removeEventListener('keydown', keydown);
      textarea.removeEventListener('pointerdown', closeGroup);
      textarea.removeEventListener('copy', closeGroup);
      textarea.removeEventListener('cut', closeGroup);
      textarea.removeEventListener('paste', closeGroup);
      document.removeEventListener('selectionchange', selectionChange);
    },
  };
  return editor;
}
