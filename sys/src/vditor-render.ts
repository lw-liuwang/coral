import { renderMath, stopMath } from './math-client.js';
import { renderDiagrams } from './diagrams.js';
import { renderHtmlBlocks, stopHtmlBlocks } from './html.js';

interface RenderContext {
  vault: string;
  uri?: string;
  contextUri?: string;
  language?: string | (() => string | undefined);
}

interface PreviewState {
  key: string;
}

let frameSequence = 0;

function frameSize(element: HTMLElement) {
  const id = String(frameSequence++);
  const styles = document.createElement('style');
  const nonce = document.querySelector<HTMLMetaElement>('meta[name="editor-style-nonce"]')?.content;
  if (nonce) styles.nonce = nonce;
  element.append(styles);
  return (frame: HTMLIFrameElement, height: number) => {
    frame.dataset.coralFrame = id;
    const sheet = styles.sheet;
    if (!sheet) return;
    if (sheet.cssRules.length) sheet.deleteRule(0);
    sheet.insertRule(`[data-coral-frame="${id}"]{height:${height}px}`);
  };
}

function sourceText(element: Element) {
  return Array.from(element.childNodes)
    .filter(node => !(node instanceof Element && node.matches('.vditor-ir__preview,img')))
    .map(node => node.textContent ?? '').join('');
}

function resolvedElement(html: string, tag: 'a' | 'img') {
  const template = document.createElement('template');
  template.innerHTML = html;
  const source = template.content.querySelector(tag);
  if (!source) throw new Error('预览缺少链接或图片');
  const element = document.createElement(tag);
  for (const name of tag === 'img' ? ['src', 'alt', 'title', 'width', 'height'] : ['href', 'title', 'class']) {
    const value = source.getAttribute(name);
    if (value !== null) element.setAttribute(name, value);
  }
  if (tag === 'a') element.textContent = source.textContent;
  return element;
}

export function createVditorRenderer(context: RenderContext) {
  const states = new WeakMap<HTMLElement, PreviewState>();
  const active = new Set<HTMLElement>();
  const requests = new Map<string, Promise<string>>();
  const controllers = new Set<AbortController>();
  const roots = new Set<HTMLElement>();
  const styles = new Map<HTMLElement, HTMLStyleElement[]>();
  let destroyed = false;
  let enabled = true;

  function preventWikiNavigation(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest('[data-coral-wiki] .vditor-ir__preview a')) event.preventDefault();
  }

  function stop(element: HTMLElement) {
    stopMath(element);
    stopHtmlBlocks(element);
    for (const style of styles.get(element) ?? []) style.remove();
    styles.delete(element);
    active.delete(element);
  }

  function retainPreviewStyles(element: HTMLElement) {
    const sheets = Array.from(element.querySelectorAll('style'));
    if (!sheets.length) return;
    styles.set(element, [...styles.get(element) ?? [], ...sheets]);
    for (const sheet of sheets) element.ownerDocument.head.append(sheet);
  }

  function resolveMarkdown(markdown: string) {
    const language = typeof context.language === 'function' ? context.language() : context.language;
    const body = JSON.stringify({ markdown, vault: context.vault, uri: context.uri, context_uri: context.contextUri, language });
    let result = requests.get(body);
    if (result) return result;
    const controller = new AbortController();
    controllers.add(controller);
    result = fetch('/api/preview', { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body,
    }).then(async response => {
      const data: unknown = await response.json();
      if (!response.ok || !data || typeof data !== 'object' || !('html' in data) || typeof data.html !== 'string') {
        throw new Error('链接预览暂不可用');
      }
      return data.html;
    }).catch(error => { requests.delete(body); throw error; }).finally(() => controllers.delete(controller));
    requests.set(body, result);
    if (requests.size > 256) requests.delete(requests.keys().next().value!);
    return result;
  }

  function prepare(element: HTMLElement, kind: string, source: string) {
    const language = typeof context.language === 'function' ? context.language() : context.language;
    const key = JSON.stringify([kind, source, language]);
    if (states.get(element)?.key === key) return false;
    stop(element);
    states.set(element, { key });
    active.add(element);
    element.contentEditable = 'false';
    element.classList.add('md-body', 'coral-editor-preview');
    element.replaceChildren();
    return true;
  }

  function renderResolved(element: HTMLElement, source: string, image: boolean) {
    const state = states.get(element);
    element.textContent = source;
    void resolveMarkdown(source).then(html => {
      if (destroyed || !element.isConnected || states.get(element) !== state) return;
      element.replaceChildren(resolvedElement(html, image ? 'img' : 'a'));
    }).catch(() => {
      if (!destroyed && element.isConnected && states.get(element) === state) element.textContent = source;
    });
  }

  function previewRender(element: HTMLElement) {
    if (destroyed || !element.previousElementSibling) return false;
    const parent = element.parentElement!;
    const wiki = parent.hasAttribute('data-coral-wiki');
    const source = wiki ? sourceText(parent) : element.previousElementSibling.textContent ?? '';
    const info = parent.querySelector('[data-type="code-block-info"]')?.textContent?.replace(/^\u200b/, '').trim() ?? '';
    const language = info.split(/\s+/)[0].toLowerCase();
    const math = parent.getAttribute('data-type') === 'math-block' || element.previousElementSibling.getAttribute('data-type') === 'math-inline'
      || ['math', 'tex', 'coral-math'].includes(language);
    const html = parent.getAttribute('data-type') === 'html-block' || language === 'html' && info.split(/\s+/)[1]?.toLowerCase() !== 'source';
    const kind = wiki ? 'wiki' : math ? 'math' : html ? 'html' : language === 'mermaid' ? 'mermaid' : '';
    if (!kind) return false;
    if (!enabled) return true;
    if (!prepare(element, kind, source)) return true;
    if (kind === 'wiki') {
      renderResolved(element, source, source.startsWith('!'));
    } else if (kind === 'math') {
      const formula = document.createElement(element.tagName === 'SPAN' ? 'span' : 'div');
      formula.className = 'math-expression';
      formula.dataset.tex = source.trim();
      formula.textContent = source;
      if (element.tagName !== 'SPAN') { formula.dataset.mathDisplay = ''; formula.classList.add('math-display', 'katex-block'); }
      element.append(formula);
      renderMath(element);
    } else {
      const block = document.createElement('div');
      block.className = kind === 'mermaid' ? 'mermaid-diagram' : 'html-diagram';
      block.setAttribute(kind === 'mermaid' ? 'data-mermaid' : 'data-html', '');
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = source;
      pre.append(code);
      if (kind === 'html') {
        const details = document.createElement('details');
        details.className = 'html-source';
        const summary = document.createElement('summary');
        summary.textContent = '查看 HTML 源码';
        details.append(summary, pre);
        block.append(details);
      } else block.append(pre);
      element.append(block);
      const resize = frameSize(element);
      if (kind === 'mermaid') renderDiagrams(element, resize);
      else renderHtmlBlocks(element, resize);
    }
    retainPreviewStyles(element);
    return true;
  }

  function render(root: HTMLElement) {
    if (destroyed || !enabled) return;
    if (!roots.has(root)) {
      root.addEventListener('click', preventWikiNavigation);
      roots.add(root);
    }
    for (const element of active) if (!root.contains(element)) stop(element);
    for (const wiki of Array.from(root.querySelectorAll<HTMLElement>('[data-coral-wiki]'))) {
      if (!wiki.querySelector(':scope > .vditor-ir__preview')) {
        const preview = document.createElement('span');
        preview.className = 'vditor-ir__preview';
        wiki.append(preview);
      }
      wiki.classList.add('vditor-ir__node');
      const selection = root.ownerDocument.getSelection();
      if (selection?.anchorNode && wiki.contains(selection.anchorNode)) wiki.classList.add('vditor-ir__node--expand');
    }
    root.querySelectorAll<HTMLElement>('.vditor-ir__preview').forEach(previewRender);
    for (const image of Array.from(root.querySelectorAll<HTMLImageElement>('[data-type="img"] > img'))) {
      const node = image.parentElement!;
      const destination = node.querySelector('.vditor-ir__marker--link')?.textContent ?? '';
      if (!destination || /^(?:[a-z][a-z\d+.-]*:|\/\/|#|\/)/i.test(destination)) continue;
      const definitions = root.querySelectorAll('[data-type="link-ref-defs-block"]');
      const source = sourceText(node) + (destination.startsWith('[') ? '\n\n' + Array.from(definitions, definition => definition.textContent).join('\n') : '');
      if (states.get(image)?.key === source) continue;
      states.set(image, { key: source });
      void resolveMarkdown(source).then(html => {
        if (destroyed || !root.contains(image) || states.get(image)?.key !== source) return;
        const resolved = resolvedElement(html, 'img');
        const src = resolved.getAttribute('src');
        if (src !== null) image.src = src;
      }).catch(() => {});
    }
  }

  return { previewRender, render, setActive(value: boolean, root: HTMLElement) {
    enabled = value;
    if (enabled) { render(root); return; }
    for (const element of active) {
      stop(element);
      states.delete(element);
      element.replaceChildren();
    }
  }, destroy() {
    destroyed = true;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    requests.clear();
    for (const element of active) { stop(element); element.replaceChildren(); }
    for (const root of roots) root.removeEventListener('click', preventWikiNavigation);
    roots.clear();
  } };
}
