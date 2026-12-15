import { reveal } from './motion.js';

const frames = new WeakMap<Window, { frame: HTMLIFrameElement; animate: boolean; resize?: (frame: HTMLIFrameElement, height: number) => void }>();

window.addEventListener('message', event => {
  const state = event.source && frames.get(event.source as Window);
  const frame = state && state.frame;
  if (!state || !frame?.isConnected || event.data?.type !== 'coral-mermaid-result') return;
  const block = frame.parentElement!;
  if (event.data.error) {
    block.dataset.mermaidState = 'error';
    frame.remove();
    const message = document.createElement('p');
    message.className = 'mermaid-error';
    message.setAttribute('role', 'alert');
    message.textContent = 'Mermaid 图表无法渲染：' + String(event.data.error).slice(0, 1000);
    block.querySelector('.diagram-status')?.remove();
    block.prepend(message);
    if (state.animate) reveal(message);
  } else if (Number.isFinite(event.data.height) && event.data.height > 0) {
    const first = block.dataset.mermaidState !== 'rendered';
    const height = Math.min(50000, Math.ceil(event.data.height));
    if (state.resize) state.resize(frame, height);
    else frame.style.height = height + 'px';
    block.dataset.mermaidState = 'rendered';
    block.querySelector('.diagram-status')?.remove();
    if (first && state.animate) reveal(frame, 'content');
  }
});

export function renderDiagrams(root: ParentNode = document, resize?: (frame: HTMLIFrameElement, height: number) => void) {
  root.querySelectorAll<HTMLElement>('[data-mermaid]:not([data-mermaid-state])').forEach(block => {
    const source = block.querySelector('code')?.textContent ?? '';
    block.dataset.mermaidState = 'loading';
    const status = document.createElement('span');
    status.className = 'diagram-status'; status.setAttribute('role', 'status');
    status.textContent = '正在绘制图表…';
    block.prepend(status);
    const frame = document.createElement('iframe');
    frame.className = 'mermaid-frame';
    frame.title = 'Mermaid 图表';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.src = '/static/mermaid.html';
    frame.addEventListener('load', () => {
      if (!frame.contentWindow) return;
      frames.set(frame.contentWindow, { frame, animate: root === document, resize });
      frame.contentWindow.postMessage({ type: 'coral-mermaid-render', source }, '*');
    }, { once: true });
    block.prepend(frame);
  });
}
