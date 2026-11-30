interface SelectionState {
  focus: HTMLElement | null;
  ranges: Range[];
  input?: { element: HTMLInputElement | HTMLTextAreaElement; start: number; end: number; direction: 'forward' | 'backward' | 'none' };
}

function rememberSelection(): SelectionState {
  const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = getSelection();
  const state: SelectionState = { focus, ranges: [] };
  if (selection) for (let index = 0; index < selection.rangeCount; index++) state.ranges.push(selection.getRangeAt(index).cloneRange());
  if ((focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement) && focus.selectionStart !== null && focus.selectionEnd !== null) {
    state.input = { element: focus, start: focus.selectionStart, end: focus.selectionEnd, direction: focus.selectionDirection ?? 'none' };
  }
  return state;
}

function restoreSelection(state: SelectionState) {
  if (state.focus?.isConnected) state.focus.focus({ preventScroll: true });
  if (state.input?.element.isConnected) {
    const { element, start, end, direction } = state.input;
    element.setSelectionRange(start, end, direction);
  }
  const selection = getSelection();
  if (selection) {
    selection.removeAllRanges();
    for (const range of state.ranges) if (range.commonAncestorContainer.isConnected) selection.addRange(range);
  }
}

function copyWithSelection(text: string): boolean {
  const state = rememberSelection();
  const input = document.createElement('textarea');
  input.className = 'sr-only'; input.value = text; input.readOnly = true;
  input.tabIndex = -1; input.setAttribute('aria-hidden', 'true');
  document.body.append(input);
  try {
    input.focus({ preventScroll: true }); input.select();
    return document.execCommand('copy');
  } catch { return false; }
  finally { input.remove(); restoreSelection(state); }
}

export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator.clipboard?.writeText === 'function') {
    try { await navigator.clipboard.writeText(text); return true; }
    catch { return false; }
  }
  // Keep this call before the first await: plain intranet HTTP has no Clipboard API.
  return copyWithSelection(text);
}

let manualCopy: { dialog: HTMLDialogElement; input: HTMLTextAreaElement; selection?: SelectionState } | undefined;

export function showManualCopy(text: string) {
  if (!manualCopy) {
    const dialog = document.createElement('dialog'); dialog.className = 'confirmation-dialog';
    dialog.setAttribute('aria-labelledby', 'coral-copy-title');
    dialog.setAttribute('aria-describedby', 'coral-copy-instructions');
    const title = document.createElement('h2'); title.id = 'coral-copy-title'; title.textContent = '手动复制链接';
    const instructions = document.createElement('p'); instructions.id = 'coral-copy-instructions';
    instructions.textContent = '浏览器未允许自动复制。选中下方内容，按 Ctrl+C 或使用右键菜单复制。';
    const input = document.createElement('textarea'); input.readOnly = true; input.rows = 3;
    input.setAttribute('aria-label', '待复制内容');
    const field = document.createElement('div'); field.className = 'form'; field.append(input);
    const close = document.createElement('button'); close.type = 'button'; close.className = 'btn'; close.textContent = '完成';
    const actions = document.createElement('div'); actions.className = 'btns'; actions.append(close);
    dialog.append(title, instructions, field, actions); document.body.append(dialog);
    manualCopy = { dialog, input };
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('click', event => event.stopPropagation());
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      if (manualCopy?.selection) restoreSelection(manualCopy.selection);
      if (manualCopy) manualCopy.selection = undefined;
    });
  }
  if (!manualCopy.dialog.open) manualCopy.selection = rememberSelection();
  manualCopy.input.value = text;
  if (!manualCopy.dialog.open) manualCopy.dialog.showModal();
  manualCopy.input.focus({ preventScroll: true }); manualCopy.input.select();
}
