import { renderMath, stopMath } from './math-client.js';
import { renderDiagrams } from './diagrams.js';
import { renderHtmlBlocks, stopHtmlBlocks } from './html.js';
import { parse as parseYaml } from 'yaml';

interface RenderContext {
  vault: string;
  uri?: string;
  contextUri?: string;
  language?: string | (() => string | undefined);
  frontmatter?: () => string;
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
  let previousFrontmatter: string | undefined;
  let previousLanguage: string | undefined;
  let indented = false;
  const paragraphRoots = new Map<HTMLElement, { observer: MutationObserver; pending: MutationRecord[] }>();

  function hasImage(element: Element) {
    return Boolean(element.querySelector('img,[data-type="img"]'))
      || Array.from(element.querySelectorAll('[data-coral-wiki]')).some(wiki => sourceText(wiki).startsWith('![['));
  }

  function renderParagraphs(root: HTMLElement) {
    const frontmatter = context.frontmatter?.() ?? '';
    const language = typeof context.language === 'function' ? context.language() : context.language;
    const metadataChanged = frontmatter !== previousFrontmatter || language !== previousLanguage;
    if (metadataChanged) {
      previousFrontmatter = frontmatter;
      previousLanguage = language;
      try {
        const yaml = frontmatter.match(/^\uFEFF?---[^\S\r\n]*(?:\r\n|\n|\r)([\s\S]*?)(?:\r\n|\n|\r)---/);
        const metadata = yaml && parseYaml(yaml[1]);
        indented = metadata?.paragraph_indent === undefined ? (language ?? metadata?.coral_language) === 'en' : metadata.paragraph_indent === '2em';
      } catch { indented = false; }
    }
    let state = paragraphRoots.get(root);
    const dirty = new Set<Element>();
    if (!state) {
      const pending: MutationRecord[] = [];
      const observer = new MutationObserver(records => pending.push(...records));
      observer.observe(root, { childList: true, characterData: true, attributes: true, subtree: true });
      paragraphRoots.set(root, state = { observer, pending });
      for (const block of Array.from(root.children)) dirty.add(block);
    }
    const records = state.pending.splice(0);
    records.push(...state.observer.takeRecords());
    if (metadataChanged) for (const block of Array.from(root.children)) dirty.add(block);
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (target?.closest('.vditor-ir__preview')) continue;
      if (record.target === root) {
        for (const node of Array.from(record.addedNodes)) if (node instanceof Element) dirty.add(node);
        if (record.nextSibling instanceof Element) dirty.add(record.nextSibling);
        continue;
      }
      let block = target;
      while (block?.parentElement && block.parentElement !== root) block = block.parentElement;
      if (block?.parentElement === root) {
        dirty.add(block);
        if (block.nextElementSibling) dirty.add(block.nextElementSibling);
      }
    }
    for (const block of dirty) {
      if (block.parentElement !== root || block.tagName !== 'P') continue;
      if (!indented) {
        if (block.classList.contains('paragraph-indent')) block.classList.remove('paragraph-indent');
        continue;
      }
      const previous = block.previousElementSibling;
      const previousVisual = Boolean(previous?.matches('table,[data-type="code-block"],[data-type="math-block"]')
        || previous?.tagName === 'P' && hasImage(previous));
      const image = hasImage(block);
      const clone = block.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('.vditor-ir__marker,.vditor-ir__preview,code,[data-type="math-inline"]').forEach(element => element.remove());
      const text = clone.textContent?.trim() ?? '';
      const caption = /^(?:图|表|Figure|Fig\.?|Table)\s*(?:\d+(?:[.\-–]\d+)*|[一二三四五六七八九十百]+)\s*(?:[:：．、]|\.(?:\D|$))/i.test(text);
      const indent = indented && Boolean(text) && !image && !(previousVisual && caption);
      if (block.classList.contains('paragraph-indent') !== indent) block.classList.toggle('paragraph-indent', indent);
    }
    state.observer.takeRecords();
  }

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
    const html = language === 'html' && info.split(/\s+/)[1]?.toLowerCase() !== 'source';
    const kind = wiki ? 'wiki' : math ? 'math' : html ? 'html' : parent.getAttribute('data-type') === 'html-block' ? 'raw-html' : language === 'mermaid' ? 'mermaid' : '';
    if (!kind) return false;
    if (!enabled) return true;
    if (!prepare(element, kind, source)) return true;
    if (kind === 'wiki') {
      renderResolved(element, source, source.startsWith('!'));
    } else if (kind === 'raw-html') {
      const state = states.get(element);
      void resolveMarkdown(source).then(html => {
        if (destroyed || !element.isConnected || states.get(element) !== state) return;
        element.innerHTML = html;
      }).catch(() => {
        if (!destroyed && element.isConnected && states.get(element) === state) element.textContent = source;
      });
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
    if (destroyed) return;
    const last = root.lastElementChild;
    if (last?.matches('[data-type="code-block"],[data-type="math-block"],[data-type="html-block"]')
      && last.querySelector(':scope > .vditor-ir__preview')) {
      const paragraph = document.createElement('p');
      paragraph.dataset.block = '0';
      paragraph.append(document.createElement('br'));
      root.append(paragraph);
    }
    if (!enabled) return;
    renderParagraphs(root);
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
    let referenceDefinitions: string | undefined;
    for (const image of Array.from(root.querySelectorAll<HTMLImageElement>('[data-type="img"] > img'))) {
      const node = image.parentElement!;
      const destination = node.querySelector('.vditor-ir__marker--link')?.textContent ?? '';
      if (!destination || /^(?:[a-z][a-z\d+.-]*:|\/\/|#|\/)/i.test(destination)) continue;
      const source = sourceText(node) + (destination.startsWith('[')
        ? '\n\n' + (referenceDefinitions ??= Array.from(root.querySelectorAll('[data-type="link-ref-defs-block"]'), definition => definition.textContent).join('\n')) : '');
      if (states.get(image)?.key === source) continue;
      states.set(image, { key: source });
      void resolveMarkdown(source).then(html => {
        if (destroyed || !root.contains(image) || states.get(image)?.key !== source) return;
        const resolved = resolvedElement(html, 'img');
        const src = resolved.getAttribute('src');
        if (src !== null) image.src = src;
      }).catch(() => {});
      referenceDefinitions = undefined;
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
    for (const { observer } of paragraphRoots.values()) observer.disconnect();
    paragraphRoots.clear();
    roots.clear();
  } };
}
