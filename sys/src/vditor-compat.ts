import { parser, Table } from '@lezer/markdown';
import { projectIRMarkdown } from './vditor-export.js';
import { isIRTrailingFiller, trailingFillerAttribute } from './vditor-filler.js';

interface VditorCompatibilityLute {
  Md2VditorIRDOM(source: string): string;
  SpinVditorIRDOM(html: string): string;
  VditorIRDOM2Md(html: string): string;
}

interface Field {
  text: string;
  carets: number[];
}

interface Edit extends Field {
  from: number;
  to: number;
}

interface PreservedField extends Field {
  kind: 'code' | 'reference' | 'wiki' | 'pipe' | 'break' | 'punctuation' | 'bracket-math';
  destination?: string;
  title?: string;
  normalizedDestination?: string | null;
  normalizedTitle?: string | null;
}

const tableParser = parser.configure(Table);
const protectedDOM = 'pre,code,[data-type="html-block"],[data-type="html-inline"],[data-type="math-block"],[data-type="inline-math"],.vditor-ir__preview';
const compatibilityToken = /coralcompat[0-9a-f]{32}[wpbem]\d+z/g;
const wikiContainers = 'p,h1,h2,h3,h4,h5,h6,li,td,th';

function isEscaped(text: string, offset: number) {
  let slashes = 0;
  while (offset > 0 && text[--offset] === '\\') slashes++;
  return slashes % 2 === 1;
}

function protectedSourceRanges(text: string, bracketMath = true) {
  const protectedRanges: { from: number; to: number }[] = [];
  tableParser.parse(text).iterate({
    enter(node) {
      const wikiEmbed = node.name === 'Image' && text.slice(node.from, node.to).startsWith('![[') && !node.node.getChild('URL');
      if (!wikiEmbed && ['FencedCode', 'IndentedCode', 'InlineCode', 'HTMLBlock', 'HTMLTag', 'Comment', 'ProcessingInstruction', 'Link', 'Image', 'LinkReference'].includes(node.name)) {
        protectedRanges.push({ from: node.from, to: node.to });
        return false;
      }
    },
  });
  const tags = new Map<string, number[]>();
  for (const match of text.matchAll(/<(\/?)([a-z][\w:-]*)(?:\s[^<>]*|\s*)>/gi)) {
    const name = match[2].toLowerCase();
    const opening = tags.get(name) ?? [];
    if (!match[1] && !match[0].endsWith('/>')) opening.push(match.index);
    else if (match[1] && opening.length) protectedRanges.push({ from: opening.pop()!, to: match.index + match[0].length });
    tags.set(name, opening);
  }
  for (const match of text.matchAll(/\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\r\n])+\$|\\\([^\r\n]+?\\\)|\\\[[^\r\n]+?\\\]/g)) {
    if ((bracketMath || match[0].startsWith('$')) && !isEscaped(text, match.index)) protectedRanges.push({ from: match.index, to: match.index + match[0].length });
  }
  return protectedRanges;
}

function findBracketMath(text: string) {
  if (!text.includes('\\(')) return [];
  const protectedRanges = protectedSourceRanges(text, false);
  const spans: { from: number; to: number }[] = [];
  let end = 0;
  for (const match of text.matchAll(/\\\(/g)) {
    const from = match.index;
    if (from < end || isEscaped(text, from) || protectedRanges.some(range => from >= range.from && from < range.to)) continue;
    let close = text.indexOf('\\)', from + 2);
    while (close >= 0 && isEscaped(text, close)) close = text.indexOf('\\)', close + 2);
    if (close <= from + 2 || /[\r\n]/.test(text.slice(from, close))
      || protectedRanges.some(range => range.from < close + 2 && range.to > from)) continue;
    end = close + 2;
    spans.push({ from, to: end });
  }
  return spans;
}

function encodeBracketMath(field: Field, namespace: string, preserved: Map<string, PreservedField>) {
  return applyEdits(field, findBracketMath(field.text).map(span => {
    const token = `${namespace}m${preserved.size}z`;
    const carets = field.carets.filter(caret => caret >= span.from && caret <= span.to).map(caret => caret - span.from);
    preserved.set(token, { kind: 'bracket-math', text: field.text.slice(span.from, span.to), carets });
    return { ...span, text: token, carets: carets.length ? [token.length] : [] };
  }));
}

function findWikis(text: string) {
  if (!text.includes('[[')) return [];
  const protectedRanges = protectedSourceRanges(text);
  const spans: { from: number; to: number }[] = [];
  for (const match of text.matchAll(/!?\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g)) {
    const from = match.index;
    if (isEscaped(text, from) || protectedRanges.some(range => from >= range.from && from < range.to)) continue;
    spans.push({ from, to: from + match[0].length });
  }
  return spans;
}

function emphasisPunctuation(text: string) {
  if (!/(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]\*{1,3}[\p{P}\p{S}]|[\p{P}\p{S}]\*{1,3}[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/u.test(text)) return [];
  const protectedRanges = protectedSourceRanges(text);
  const spans: { from: number; to: number }[] = [];
  const cjk = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
  const punctuation = /^[\p{P}\p{S}]$/u;
  for (const match of text.matchAll(/\*\*\*([^\r\n]+?)\*\*\*|\*\*([^\r\n]+?)\*\*|\*([^\r\n]+?)\*/g)) {
    if (isEscaped(text, match.index) || protectedRanges.some(range => match.index >= range.from && match.index < range.to)) continue;
    const content = match[1] ?? match[2] ?? match[3];
    const width = (match[0].length - content.length) / 2;
    const from = match.index + width;
    const to = from + content.length;
    const before = Array.from(text.slice(Math.max(0, match.index - 2), match.index)).at(-1) ?? '';
    const after = Array.from(text.slice(match.index + match[0].length, match.index + match[0].length + 2))[0] ?? '';
    const first = Array.from(content.slice(0, 2))[0];
    const last = Array.from(content.slice(-2)).at(-1)!;
    const opening = cjk.test(before) && punctuation.test(first);
    const closing = punctuation.test(last) && cjk.test(after);
    const canOpen = !/\s/u.test(first) && (!punctuation.test(first) || !before || /\s/u.test(before) || punctuation.test(before) || opening);
    const canClose = !/\s/u.test(last) && (!punctuation.test(last) || !after || /\s/u.test(after) || punctuation.test(after) || closing);
    if (!canOpen || !canClose || [before, first, last, after].includes('*')) continue;
    if (opening) spans.push({ from, to: from + first.length });
    if (closing && (!opening || from !== to - last.length)) spans.push({ from: to - last.length, to });
  }
  return spans;
}

function encodeEmphasis(field: Field, namespace: string, preserved: Map<string, PreservedField>) {
  return applyEdits(field, emphasisPunctuation(field.text).map(span => {
    const token = `${namespace}e${preserved.size}z`;
    preserved.set(token, { kind: 'punctuation', text: field.text.slice(span.from, span.to), carets: [] });
    return { ...span, text: token, carets: [] };
  }));
}

function encodeDOMEmphasis(root: DocumentFragment, namespace: string, preserved: Map<string, PreservedField>) {
  for (const element of Array.from(root.querySelectorAll(wikiContainers))) {
    if (element.closest(protectedDOM)) continue;
    const spans = emphasisPunctuation(readField(element).text);
    if (!spans.length) continue;
    let offset = 0;
    for (const node of textNodes(element)) {
      const start = offset;
      offset += node.data.length;
      if (node.parentElement?.closest(protectedDOM + ',[data-coral-wiki],[data-type="backslash"]')) continue;
      for (const span of spans.filter(span => span.from >= start && span.to <= offset).reverse()) {
        const from = span.from - start;
        const to = span.to - start;
        const token = `${namespace}e${preserved.size}z`;
        preserved.set(token, { kind: 'punctuation', text: node.data.slice(from, to), carets: [] });
        node.replaceData(from, to - from, token);
      }
    }
  }
}

function readField(element: Element): Field {
  let text = '';
  const carets: number[] = [];
  function visit(node: Node) {
    if (node instanceof Element && node.classList.contains('vditor-ir__preview')) return;
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent;
      return;
    }
    if (node instanceof Element && node.tagName === 'WBR') {
      carets.push(text.length);
      return;
    }
    for (const child of Array.from(node.childNodes)) visit(child);
  }
  visit(element);
  return { text, carets };
}

function writeField(element: Element, field: Field) {
  const content = document.createDocumentFragment();
  let offset = 0;
  for (const caret of field.carets) {
    content.append(document.createTextNode(field.text.slice(offset, caret)), document.createElement('wbr'));
    offset = caret;
  }
  content.append(document.createTextNode(field.text.slice(offset)));
  element.replaceChildren(content);
}

function applyEdits(field: Field, edits: Edit[]): Field {
  let text = '';
  let offset = 0;
  const carets: number[] = [];
  const untouchedCarets = field.carets.filter(caret => !edits.some(edit => caret >= edit.from && caret <= edit.to));
  for (const edit of edits.sort((left, right) => left.from - right.from)) {
    const start = text.length;
    text += field.text.slice(offset, edit.from);
    for (const caret of untouchedCarets) {
      if (caret >= offset && caret < edit.from) carets.push(start + caret - offset);
    }
    const replacementStart = text.length;
    text += edit.text;
    carets.push(...edit.carets.map(caret => replacementStart + caret));
    offset = edit.to;
  }
  const start = text.length;
  text += field.text.slice(offset);
  for (const caret of untouchedCarets) {
    if (caret >= offset) carets.push(start + caret - offset);
  }
  return { text, carets: [...new Set(carets)].sort((left, right) => left - right) };
}

function namespaceFor(source: string) {
  let namespace: string;
  do {
    namespace = 'coralcompat' + Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('');
  } while (source.includes(namespace));
  return namespace;
}

function withoutQuoteMarkers(field: Field, markers: readonly { from: number; to: number }[], offset: number) {
  return applyEdits(field, markers.map(marker => {
    const from = marker.from - offset;
    const end = marker.to - offset;
    return { from, to: end + (field.text[end] === ' ' ? 1 : 0), text: '', carets: [] };
  }));
}

function encodeWikiSource(field: Field, namespace: string, preserved: Map<string, PreservedField>): Field {
  return applyEdits(field, findWikis(field.text).map(span => {
    const token = `${namespace}w${preserved.size}z`;
    const carets = field.carets.filter(caret => caret >= span.from && caret <= span.to).map(caret => caret - span.from);
    preserved.set(token, { kind: 'wiki', text: field.text.slice(span.from, span.to), carets });
    return { ...span, text: token, carets: carets.length ? [token.length] : [] };
  }));
}

function textNodes(root: Node) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement?.closest('.vditor-ir__preview')) nodes.push(walker.currentNode as Text);
  }
  return nodes;
}

function encodeDOMWikis(root: DocumentFragment, namespace: string, preserved: Map<string, PreservedField>) {
  for (const element of Array.from(root.querySelectorAll('[data-coral-wiki]'))) {
    const field = readField(element);
    const span = findWikis(field.text)[0];
    if (!span || span.from !== 0 || span.to !== field.text.length) {
      writeField(element, field);
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    const token = `${namespace}w${preserved.size}z`;
    preserved.set(token, { ...field, kind: 'wiki' });
    const replacement = document.createElement('span');
    writeField(replacement, { text: token, carets: field.carets.length ? [token.length] : [] });
    element.replaceWith(...Array.from(replacement.childNodes));
  }
  encodeDOMFields(root, namespace, preserved, 'wiki', findWikis, '[[');
}

function encodeDOMBracketMath(root: DocumentFragment, namespace: string, preserved: Map<string, PreservedField>) {
  for (const element of Array.from(root.querySelectorAll('[data-coral-bracket-math]'))) {
    const field = readField(element);
    const span = findBracketMath(field.text)[0];
    if (!span || span.from !== 0 || span.to !== field.text.length) {
      writeField(element, field);
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    const token = `${namespace}m${preserved.size}z`;
    preserved.set(token, { ...field, kind: 'bracket-math' });
    const replacement = document.createElement('span');
    writeField(replacement, { text: token, carets: field.carets.length ? [token.length] : [] });
    element.replaceWith(...Array.from(replacement.childNodes));
  }
  encodeDOMFields(root, namespace, preserved, 'bracket-math', findBracketMath, '\\(');
}

function encodeDOMFields(root: DocumentFragment, namespace: string, preserved: Map<string, PreservedField>,
  kind: 'wiki' | 'bracket-math', find: (text: string) => { from: number; to: number }[], marker: string) {
  for (const cell of Array.from(root.querySelectorAll(wikiContainers))) {
    if (cell.closest(protectedDOM)) continue;
    if (!cell.textContent?.includes(marker) && (kind === 'bracket-math' || !cell.querySelector('.vditor-ir__preview'))) continue;
    const field = readField(cell);
    const spans = find(field.text);
    if (!spans.length) continue;
    let offset = 0;
    const segments = textNodes(cell).map(node => {
      const from = offset;
      offset += node.data.length;
      return { node, from, to: offset };
    });
    for (const span of spans.reverse()) {
      const start = segments.find(segment => span.from >= segment.from && span.from < segment.to);
      const end = segments.find(segment => span.to > segment.from && span.to <= segment.to);
      if (!start || !end) continue;
      const range = document.createRange();
      range.setStart(start.node, span.from - start.from);
      range.setEnd(end.node, span.to - end.from);
      if (Array.from(cell.querySelectorAll(`${protectedDOM},br,${wikiContainers},ul,ol,blockquote,table,div`)).some(element => range.intersectsNode(element))) continue;
      const carets = field.carets.filter(caret => caret > span.from && caret < span.to).map(caret => caret - span.from);
      const token = `${namespace}${kind === 'wiki' ? 'w' : 'm'}${preserved.size}z`;
      preserved.set(token, { kind, text: field.text.slice(span.from, span.to), carets });
      const replacement = document.createElement('span');
      writeField(replacement, { text: token, carets: carets.length ? [token.length] : [] });
      range.deleteContents();
      range.insertNode(replacement);
      replacement.replaceWith(...Array.from(replacement.childNodes));
    }
  }
}

function encodeTablePipes(root: DocumentFragment, namespace: string, preserved: Map<string, PreservedField>) {
  for (const cell of Array.from(root.querySelectorAll('td,th'))) {
    let offset = 0;
    const source = readField(cell).text;
    for (const node of textNodes(cell)) {
      const start = offset;
      offset += node.data.length;
      if (node.parentElement?.closest(protectedDOM + ',.vditor-ir__marker,[data-type="backslash"]')) continue;
      node.data = node.data.replace(/\|/g, (_pipe, index: number) => {
        if (isEscaped(source, start + index)) return '|';
        const token = `${namespace}p${preserved.size}z`;
        preserved.set(token, { kind: 'pipe', text: '|', carets: [] });
        return token;
      });
    }
  }
}

function hasContent(root: Node, after?: Node, caret = false) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let following = !after;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node === after) { following = true; continue; }
    if (!following || node.parentElement?.closest('.vditor-ir__marker,.vditor-ir__preview')) continue;
    if (node instanceof Element && (node.tagName === 'IMG' || caret && node.tagName === 'WBR')) return true;
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.replace(/[\s\u200b]/g, '')) return true;
  }
  return false;
}

function encodeBreaks(root: DocumentFragment, namespace: string, preserved: Map<string, PreservedField>, spin: boolean) {
  for (const br of Array.from(root.querySelectorAll('br'))) {
    if (br.closest(protectedDOM + ',table,[data-type="link-ref-defs-block"],[contenteditable="false"]')) continue;
    const block = br.closest('p,li');
    if (!block || !hasContent(block)) continue;
    if (!spin && !hasContent(block, br)) {
      br.remove();
      continue;
    }
    if (!hasContent(block, br, spin)) continue;
    const token = `${namespace}b${preserved.size}z`;
    preserved.set(token, { kind: 'break', text: '', carets: [] });
    br.before(document.createTextNode(token));
  }
}

function encodeMarkdown(field: Field, namespace: string, preserved: Map<string, PreservedField>, includeCode: boolean): Field {
  const edits: Edit[] = [];
  parser.parse(field.text).iterate({
    enter(node) {
      const kind = node.name === 'CodeInfo' && includeCode ? 'code' : node.name === 'LinkReference' ? 'reference' : undefined;
      if (!kind) return;
      const value = field.text.slice(node.from, node.to);
      const carets = field.carets.filter(caret => caret >= node.from && caret <= node.to).map(caret => caret - node.from);
      const token = kind === 'code' ? `${namespace}c${preserved.size}z` : `about:blank#${namespace}r${preserved.size}z`;
      const label = kind === 'reference' ? node.node.getChild('LinkLabel') : null;
      const url = kind === 'reference' ? node.node.getChild('URL') : null;
      const titleNode = kind === 'reference' ? node.node.getChild('LinkTitle') : null;
      if (kind === 'reference' && (!label || !url)) return false;
      if (label && field.text.slice(label.from, label.to).startsWith('[^')) return false;
      const title = titleNode ? field.text.slice(titleNode.from, titleNode.to) : undefined;
      const prefix = label ? `${field.text.slice(label.from, label.to)}: ${token}` : token;
      const text = prefix + (title ? ' ' + title : '');
      const quoteMarkers = [label, url, titleNode].flatMap(child => child?.getChildren('QuoteMark') ?? []);
      const original = withoutQuoteMarkers({ text: value, carets }, quoteMarkers, node.from);
      const normalizedTitle = titleNode && title ? withoutQuoteMarkers({ text: title, carets: [] }, titleNode.getChildren('QuoteMark'), titleNode.from).text : undefined;
      preserved.set(token, { kind, ...original, destination: url ? field.text.slice(url.from, url.to) : undefined, title: normalizedTitle });
      edits.push({ from: node.from, to: node.to, text, carets: carets.length ? [prefix.length] : [] });
      return false;
    },
  });
  return applyEdits(field, edits);
}

function readCodeInfo(element: Element): Field {
  const field = readField(element);
  if (!field.text.startsWith('\u200b')) return field;
  return { text: field.text.slice(1), carets: field.carets.map(caret => Math.max(0, caret - 1)) };
}

function writeCodeInfo(element: Element, field: Field) {
  writeField(element, { text: '\u200b' + field.text, carets: field.carets.map(caret => caret + 1) });
}

function parseDOM(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template;
}

function clearIRCodePreviews(root: DocumentFragment) {
  for (const preview of Array.from(root.querySelectorAll('[data-type="code-block"] > pre.vditor-ir__preview[data-render="1"], [data-type="code-block"] > pre.vditor-ir__preview[data-render="2"]'))) {
    const marker = preview.parentElement!.firstChild;
    if (marker instanceof Element && marker.getAttribute('data-type') === 'code-block-open-marker') preview.replaceChildren();
  }
}

function bracketMathNode(field: Field) {
  const node = document.createElement('span');
  node.className = 'vditor-ir__node';
  node.setAttribute('data-type', 'inline-node');
  node.setAttribute('data-coral-bracket-math', '');
  const opening = document.createElement('span');
  opening.className = 'vditor-ir__marker';
  writeField(opening, { text: field.text.slice(0, 2), carets: field.carets.filter(caret => caret < 2) });
  const code = document.createElement('code');
  code.className = 'vditor-ir__marker vditor-ir__marker--pre';
  code.setAttribute('data-type', 'math-inline');
  code.setAttribute('data-newline', '1');
  const end = field.text.length - 2;
  writeField(code, { text: field.text.slice(2, end), carets: field.carets.filter(caret => caret >= 2 && caret <= end).map(caret => caret - 2) });
  const preview = document.createElement('span');
  preview.className = 'vditor-ir__preview';
  preview.setAttribute('data-render', '2');
  const formula = document.createElement('span');
  formula.className = 'language-math';
  formula.textContent = field.text.slice(2, end);
  preview.append(formula);
  const closing = document.createElement('span');
  closing.className = 'vditor-ir__marker';
  writeField(closing, { text: field.text.slice(end), carets: field.carets.filter(caret => caret > end).map(caret => caret - end) });
  node.append(opening, code, preview, closing);
  return node;
}

function restoreTextFields(root: DocumentFragment, preserved: Map<string, PreservedField>) {
  const restoredBreaks: Element[] = [];
  for (const node of textNodes(root)) {
    const content = document.createDocumentFragment();
    let offset = 0;
    for (const match of node.data.matchAll(compatibilityToken)) {
      const field = preserved.get(match[0]);
      if (!field || !['wiki', 'pipe', 'break', 'punctuation', 'bracket-math'].includes(field.kind)) continue;
      content.append(document.createTextNode(node.data.slice(offset, match.index)));
      offset = match.index + match[0].length;
      if (field.kind === 'break') {
        const br = document.createElement('br');
        content.append(br);
        restoredBreaks.push(br);
        if (node.data[offset] === '\n') offset++;
      } else if (field.kind === 'bracket-math') {
        content.append(bracketMathNode(field));
        if (field.carets.length && offset === node.data.length && node.nextSibling instanceof Element && node.nextSibling.tagName === 'WBR') node.nextSibling.remove();
      } else if (field.kind === 'wiki') {
        const span = document.createElement('span');
        span.setAttribute('data-coral-wiki', '');
        span.setAttribute('data-type', 'inline-node');
        const source = document.createElement('code');
        source.className = 'vditor-ir__marker';
        writeField(source, field);
        span.append(source);
        content.append(span);
        if (field.carets.length && offset === node.data.length && node.nextSibling instanceof Element && node.nextSibling.tagName === 'WBR') node.nextSibling.remove();
      } else content.append(document.createTextNode(field.kind === 'pipe' ? '|' : field.text));
    }
    if (!offset) continue;
    content.append(document.createTextNode(node.data.slice(offset)));
    node.replaceWith(content);
  }
  const trailingCarets = new Map<Element, Element>();
  for (const br of restoredBreaks) {
    const block = br.closest('p,li');
    if (!block || hasContent(block, br) || !hasContent(block, br, true)) continue;
    const caret = Array.from(block.querySelectorAll('wbr')).find(element => br.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (caret) trailingCarets.set(block, caret);
  }
  for (const caret of trailingCarets.values()) caret.after(document.createElement('br'));
}

function restoreDOM(html: string, preserved: Map<string, PreservedField>, importMarkdown: (source: string) => string) {
  const template = parseDOM(html);
  const root = template.content;
  for (const element of Array.from(root.querySelectorAll('[data-type="code-block-info"]'))) {
    const token = readCodeInfo(element).text;
    const field = preserved.get(token);
    if (field?.kind !== 'code') continue;
    writeCodeInfo(element, field);
    const language = field.text.trim().split(/\s/, 1)[0];
    for (const code of Array.from(element.closest('[data-type="code-block"]')?.querySelectorAll('code') ?? [])) {
      if (!code.classList.contains(`language-${token}`)) continue;
      code.classList.remove(`language-${token}`);
      if (language) code.classList.add(`language-${language}`);
    }
  }
  for (const element of Array.from(root.querySelectorAll('[data-type="link-ref-defs-block"]'))) {
    const field = readField(element);
    const edits: Edit[] = [];
    parser.parse(field.text).iterate({
      enter(node) {
        if (node.name !== 'LinkReference') return;
        const url = node.node.getChild('URL');
        if (!url) return false;
        const token = field.text.slice(url.from, url.to).replace(/^<(.*)>$/, '$1');
        const value = preserved.get(token);
        if (value?.kind === 'reference') edits.push({ from: node.from, to: node.to, ...value });
        return false;
      },
    });
    writeField(element, applyEdits(field, edits));
  }
  for (const element of Array.from(root.querySelectorAll('[data-type="img"] img[src], [data-type="link-ref"] [href]'))) {
    const attribute = element.hasAttribute('src') ? 'src' : 'href';
    const token = element.getAttribute(attribute)!.replace(/\u2038/g, '');
    const field = preserved.get(token);
    if (field?.kind !== 'reference') continue;
    if (field.normalizedDestination === undefined) {
      const markdown = `![coral][coral]\n\n[coral]: ${field.destination}${field.title ? ' ' + field.title : ''}`;
      const originalImage = parseDOM(importMarkdown(markdown)).content.querySelector('[data-type="img"]');
      field.normalizedDestination = originalImage?.querySelector('img')?.getAttribute('src') ?? null;
      field.normalizedTitle = originalImage?.querySelector('.vditor-ir__marker--title')?.textContent?.slice(1, -1) ?? null;
    }
    if (field.normalizedDestination === null) element.removeAttribute(attribute);
    else element.setAttribute(attribute, field.normalizedDestination);
    if (field.normalizedTitle === null) element.removeAttribute('title');
    else element.setAttribute('title', field.normalizedTitle!);
    element.closest('[data-type="img"]')?.querySelector('.vditor-ir__marker--title')?.remove();
  }
  restoreTextFields(root, preserved);
  for (const image of Array.from(root.querySelectorAll<HTMLImageElement>('[data-type="img"] > img[src]'))) {
    const source = image.getAttribute('src')!;
    if (source && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#|\/)/i.test(source)) image.removeAttribute('src');
  }
  return template.innerHTML;
}

export function installVditorCompatibility(lute: VditorCompatibilityLute): void {
  const importMarkdown = lute.Md2VditorIRDOM.bind(lute);
  const spinDOM = lute.SpinVditorIRDOM.bind(lute);
  const exportMarkdown = lute.VditorIRDOM2Md.bind(lute);
  lute.Md2VditorIRDOM = source => {
    const preserved = new Map<string, PreservedField>();
    const namespace = namespaceFor(source);
    const wikis = encodeWikiSource({ text: source, carets: [] }, namespace, preserved);
    const math = encodeBracketMath(wikis, namespace, preserved);
    const encoded = encodeMarkdown(encodeEmphasis(math, namespace, preserved), namespace, preserved, true);
    const html = importMarkdown(encoded.text);
    if (!preserved.size && !/<(?:img|image)\b/i.test(html) && !html.includes('link-ref-defs-block')) return html;
    return restoreDOM(html, preserved, importMarkdown);
  };
  lute.SpinVditorIRDOM = html => {
    const namespace = namespaceFor(html);
    const preserved = new Map<string, PreservedField>();
    const template = parseDOM(html);
    const root = template.content;
    if (root.childNodes.length === 1 && root.firstChild instanceof Element && isIRTrailingFiller(root.firstChild, true)) return html;
    if (html.includes('\\(') || html.includes('data-coral-bracket-math')) encodeDOMBracketMath(root, namespace, preserved);
    encodeDOMEmphasis(root, namespace, preserved);
    encodeDOMWikis(root, namespace, preserved);
    encodeTablePipes(root, namespace, preserved);
    encodeBreaks(root, namespace, preserved, true);
    for (const element of Array.from(root.querySelectorAll('[data-type="code-block-info"]'))) {
      const field = readCodeInfo(element);
      const token = `${namespace}c${preserved.size}z`;
      preserved.set(token, { ...field, kind: 'code' });
      writeCodeInfo(element, { text: token, carets: field.carets.length ? [token.length] : [] });
    }
    for (const element of Array.from(root.querySelectorAll('[data-type="link-ref-defs-block"]'))) {
      writeField(element, encodeMarkdown(readField(element), namespace, preserved, false));
    }
    return restoreDOM(spinDOM(template.innerHTML), preserved, importMarkdown);
  };
  lute.VditorIRDOM2Md = html => {
    const namespace = namespaceFor(html);
    const preserved = new Map<string, PreservedField>();
    const template = parseDOM(html);
    if (html.includes(trailingFillerAttribute)) {
      for (const child of Array.from(template.content.children)) if (isIRTrailingFiller(child)) child.remove();
    }
    clearIRCodePreviews(template.content);
    const projected = projectIRMarkdown(template.content);
    if (projected !== undefined) return projected;
    encodeDOMWikis(template.content, namespace, preserved);
    encodeTablePipes(template.content, namespace, preserved);
    encodeBreaks(template.content, namespace, preserved, false);
    return exportMarkdown(template.innerHTML).replace(compatibilityToken, token => {
      const field = preserved.get(token);
      if (!field) return token;
      const value = field.kind === 'break' ? '\\' : field.kind === 'pipe' ? '\\|' : field.text;
      return value;
    });
  };
}
