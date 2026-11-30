type Cue = 'surface' | 'content' | 'page';

const running = new Map<Element, Animation>();
const nativePending = new Map<HTMLFormElement, HTMLElement | undefined>();
const preference = matchMedia('(prefers-reduced-motion: reduce)');
let printing = false;
let mounted = false;
let timing: { base: number; slow: number; easing: string } | undefined;

function motionTiming() {
  if (!timing) {
    const tokens = getComputedStyle(document.documentElement);
    timing = {
      base: Number.parseFloat(tokens.getPropertyValue('--motion-base')) || 160,
      slow: Number.parseFloat(tokens.getPropertyValue('--motion-slow')) || 200,
      easing: tokens.getPropertyValue('--motion-ease').trim() || 'cubic-bezier(.2, 0, 0, 1)',
    };
  }
  return timing;
}

export function cancelMotion(element: Element | null | undefined) {
  if (!element) return;
  const animation = running.get(element);
  running.delete(element);
  animation?.cancel();
}

function stopAll() {
  for (const element of running.keys()) cancelMotion(element);
}

const preferenceChanged = () => { if (preference.matches) stopAll(); };
if (typeof preference.addEventListener === 'function') preference.addEventListener('change', preferenceChanged);
else preference.addListener(preferenceChanged);
window.addEventListener('beforeprint', () => { printing = true; stopAll(); });
window.addEventListener('afterprint', () => { printing = false; });
window.addEventListener('pagehide', stopAll);

// State and focus are committed by the caller. Finishing a cue never performs an action.
export function reveal(element: Element | null | undefined, cue: Cue = 'surface') {
  if (!element) return;
  if (preference.matches || printing || document.hidden || !element.isConnected || element instanceof HTMLElement && element.hidden
    || typeof element.animate !== 'function') { cancelMotion(element); return; }
  const prior = running.get(element);
  const current = prior ? getComputedStyle(element) : undefined;
  const opacity = current?.opacity ?? '0';
  const transform = current?.transform ?? (cue === 'surface' ? 'translateY(4px)' : 'none');
  cancelMotion(element);
  const { base, slow, easing } = motionTiming();
  const animation = element.animate([{ opacity, transform }, { opacity: 1, transform: 'none' }], { duration: cue === 'page' ? slow : base, easing });
  running.set(element, animation);
  const release = () => { if (running.get(element) === animation) running.delete(element); };
  void animation.finished.then(release, release);
}

export function show(element: HTMLElement | null | undefined, visible: boolean, cue: Cue = 'surface') {
  if (!element) return;
  const wasHidden = element.hidden;
  element.hidden = !visible;
  if (visible && wasHidden) reveal(element, cue);
  else if (!visible) cancelMotion(element);
}

export function setBusy(element: HTMLElement, busy: boolean) {
  if (busy) element.setAttribute('aria-busy', 'true');
  else element.removeAttribute('aria-busy');
}

export function clearNativeBusy(form?: HTMLFormElement) {
  const forms = form ? [form] : Array.from(nativePending.keys());
  for (const pending of forms) {
    const submitter = nativePending.get(pending);
    if (!nativePending.has(pending)) continue;
    setBusy(pending, false);
    if (submitter) setBusy(submitter, false);
    nativePending.delete(pending);
  }
}

export function mountMotion() {
  if (mounted) return;
  mounted = true;
  const states = new WeakMap<HTMLDetailsElement, boolean>();
  document.querySelectorAll('details').forEach(details => states.set(details, details.open));
  document.addEventListener('toggle', event => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement)) return;
    const previous = states.get(details);
    states.set(details, details.open);
    if (previous === details.open) return;
    const surface = details.querySelector<HTMLElement>(':scope > .menu-content, :scope > ul, :scope > dl, :scope > label');
    if (details.open) reveal(surface);
    else if (surface) cancelMotion(surface);
  }, true);
  document.addEventListener('submit', event => {
    if (event.defaultPrevented || !(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const submitter = event.submitter instanceof HTMLElement ? event.submitter : undefined;
    clearNativeBusy(form);
    nativePending.set(form, submitter);
    setBusy(form, true);
    if (submitter) setBusy(submitter, true);
    queueMicrotask(() => { if (event.defaultPrevented) clearNativeBusy(form); });
  });
  // An interrupted native navigation may leave the same page without a pageshow event.
  document.addEventListener('pointerdown', () => clearNativeBusy(), true);
  document.addEventListener('keydown', () => clearNativeBusy(), true);
  window.addEventListener('pageshow', () => clearNativeBusy());
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const alreadyPainted = performance.getEntriesByType('paint').some(entry => entry.name === 'first-contentful-paint');
  if (!alreadyPainted && navigation?.type === 'navigate' && document.referrer && new URL(document.referrer).origin === location.origin) {
    reveal(document.querySelector<HTMLElement>('.header-content'), 'page');
    document.querySelectorAll<HTMLElement>('.operation-feedback, .operation-result').forEach(element => reveal(element));
  }
}
