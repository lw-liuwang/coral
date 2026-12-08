import { reveal, cancelMotion, clearNativeBusy } from './motion.js';

interface Request {
  form: HTMLFormElement;
  submitter: HTMLButtonElement | HTMLInputElement | null;
  focus: HTMLElement | null;
}

function actionCopy(form: HTMLFormElement, submitter: HTMLElement | null) {
  const action = new URL(form.action).pathname;
  const message = form.dataset.confirm ?? '确认执行此操作？';
  if (action === '/todolists/item') return { title: '删除待办', action: '删除待办', message };
  if (action === '/trash/empty') return { title: '清空回收站', action: '清空回收站', message };
  if (action === '/trash/purge') {
    const trigger = submitter ?? form.querySelector<HTMLElement>('button[aria-label], input[aria-label]');
    const label = trigger?.getAttribute('aria-label') ?? '';
    const target = label.includes('：') ? label.slice(label.indexOf('：') + 1) : '';
    const isVault = form.querySelector<HTMLInputElement>('[name="scope"]')?.value === 'vault';
    return { title: '彻底删除', action: '彻底删除', message: target
      ? `彻底删除${isVault ? '知识库' : ''}「${target}」？此操作无法恢复。` : message };
  }
  if (action === '/vaults/delete' && message.startsWith('移除外部知识库')) {
    return { title: '移除知识库注册', action: '移除注册', message };
  }
  return { title: '移入回收站', action: '移入回收站', message };
}

let mounted = false;

export function mountConfirmations() {
  if (mounted) return;
  mounted = true;
  let dialog: HTMLDialogElement | undefined;
  let cancel: HTMLButtonElement;
  let accept: HTMLButtonElement;
  let title: HTMLHeadingElement;
  let message: HTMLParagraphElement;
  let pending: Request | undefined;
  let approved: HTMLFormElement | undefined;
  let submitted = new WeakSet<HTMLFormElement>();
  const confirmationFields = new Map<HTMLFormElement, { input: HTMLInputElement; previous: string | null }>();

  function clearConfirmation(form: HTMLFormElement) {
    const field = confirmationFields.get(form);
    if (!field) return;
    if (field.previous === null) field.input.remove();
    else field.input.value = field.previous;
    confirmationFields.delete(form);
  }

  function confirmField(form: HTMLFormElement) {
    if (confirmationFields.has(form)) return;
    let input = form.querySelector<HTMLInputElement>('input[name="confirmed"]');
    const previous = input?.value ?? null;
    if (!input) {
      input = document.createElement('input'); input.type = 'hidden'; input.name = 'confirmed'; form.append(input);
    }
    confirmationFields.set(form, { input, previous });
    input.value = '1';
  }

  function returnFocus(request: Request) {
    let target = request.focus;
    const closedMenu = target?.closest<HTMLDetailsElement>('details:not([open])');
    if (closedMenu) target = closedMenu.querySelector<HTMLElement>('summary');
    if (target?.isConnected) target.focus({ preventScroll: true });
  }

  function close(restoreFocus = true) {
    const request = pending;
    pending = undefined;
    if (dialog?.open) dialog.close();
    cancelMotion(dialog);
    if (request) clearNativeBusy(request.form);
    if (restoreFocus && request) returnFocus(request);
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'confirmation-dialog';
    dialog.setAttribute('aria-labelledby', 'coral-confirmation-title');
    dialog.setAttribute('aria-describedby', 'coral-confirmation-message');
    title = document.createElement('h2'); title.id = 'coral-confirmation-title';
    message = document.createElement('p'); message.id = 'coral-confirmation-message';
    cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn';
    cancel.textContent = '取消'; cancel.autofocus = true;
    accept = document.createElement('button'); accept.type = 'button'; accept.className = 'btn danger';
    const actions = document.createElement('div'); actions.className = 'btns'; actions.append(cancel, accept);
    dialog.append(title, message, actions); document.body.append(dialog);
    // Native modal focus management stays in charge; background shortcuts and menus stay idle.
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('click', event => event.stopPropagation());
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    cancel.addEventListener('click', () => close());
    accept.addEventListener('click', () => {
      const request = pending;
      if (!request) return;
      close();
      if (!request.form.isConnected) return;
      confirmField(request.form);
      approved = request.form;
      try {
        request.form.requestSubmit(request.submitter?.form === request.form ? request.submitter : undefined);
      } finally {
        approved = undefined;
        if (!submitted.has(request.form)) clearConfirmation(request.form);
      }
    });
    return dialog;
  }

  function trackSubmission(form: HTMLFormElement, event: SubmitEvent) {
    submitted.add(form);
    queueMicrotask(() => {
      submitted.delete(form);
      if (event.defaultPrevented) clearConfirmation(form);
    });
  }

  for (const form of Array.from(document.querySelectorAll<HTMLFormElement>('form[data-confirm]'))) {
    form.addEventListener('submit', event => {
      if (approved === form) {
        approved = undefined;
        trackSubmission(form, event);
        return;
      }
      if (pending || submitted.has(form)) { event.preventDefault(); return; }
      clearNativeBusy(form);
      const submitter = event.submitter instanceof HTMLButtonElement || event.submitter instanceof HTMLInputElement ? event.submitter : null;
      const request: Request = { form, submitter, focus: submitter ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null) };
      const copy = actionCopy(form, submitter);
      if (typeof HTMLDialogElement === 'undefined' || typeof HTMLDialogElement.prototype.showModal !== 'function') {
        if (!window.confirm(copy.message)) { event.preventDefault(); returnFocus(request); return; }
        confirmField(form); trackSubmission(form, event); return;
      }
      event.preventDefault();
      const modal = ensureDialog();
      pending = request;
      title.textContent = copy.title; message.textContent = copy.message; accept.textContent = copy.action;
      modal.showModal();
      cancel.focus({ preventScroll: true });
      reveal(modal);
    });
  }
  window.addEventListener('pageshow', () => {
    close(false); approved = undefined; submitted = new WeakSet();
    for (const form of confirmationFields.keys()) clearConfirmation(form);
  });
}
