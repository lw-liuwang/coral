import { reveal } from './motion.js';

const frames = new WeakMap<Window, { frame: HTMLIFrameElement; animate: boolean; resize?: (frame: HTMLIFrameElement, height: number) => void }>();
// Observe in the parent because hidden iframe documents can suspend their observers.
const loadingFrames = new ResizeObserver(entries => {
  for (const entry of entries) {
    const frame = entry.target as HTMLIFrameElement;
    if (!frame.isConnected) loadingFrames.unobserve(frame);
    else if (entry.contentRect.width > 0) frame.contentWindow?.postMessage({ type: 'coral-html-resize' }, '*');
  }
});

window.addEventListener('message', event => {
  const state = event.source && frames.get(event.source as Window);
  const frame = state && state.frame;
  if (!state || !frame?.isConnected || event.data?.type !== 'coral-html-result') return;
  if (Number.isFinite(event.data.height) && event.data.height > 0) {
    const block = frame.parentElement!;
    const first = block.dataset.htmlState !== 'rendered';
    loadingFrames.unobserve(frame);
    const height = Math.max(120, Math.min(1600, Math.ceil(event.data.height)));
    if (state.resize) state.resize(frame, height);
    else frame.style.height = height + 'px';
    block.dataset.htmlState = 'rendered';
    block.querySelector('.diagram-status')?.remove();
    if (first && state.animate) reveal(frame, 'content');
  }
});

export function renderHtmlBlocks(root: ParentNode = document, resize?: (frame: HTMLIFrameElement, height: number) => void) {
  root.querySelectorAll<HTMLElement>('[data-html]:not([data-html-state])').forEach(block => {
    const source = block.querySelector('code')?.textContent ?? '';
    block.dataset.htmlState = 'loading';
    const status = document.createElement('span');
    status.className = 'diagram-status'; status.setAttribute('role', 'status');
    status.textContent = '正在加载交互图…';
    block.prepend(status);
    const frame = document.createElement('iframe');
    frame.className = 'html-frame';
    frame.title = 'HTML 交互图';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = '/static/html-frame.html';
    frame.addEventListener('load', () => {
      if (!frame.contentWindow) return;
      frames.set(frame.contentWindow, { frame, animate: root === document, resize });
      frame.contentWindow.postMessage({ type: 'coral-html-render', source }, '*');
    }, { once: true });
    block.prepend(frame);
    loadingFrames.observe(frame);
  });
}

export function stopHtmlBlocks(root: ParentNode) {
  root.querySelectorAll<HTMLIFrameElement>('.html-frame').forEach(frame => loadingFrames.unobserve(frame));
}
