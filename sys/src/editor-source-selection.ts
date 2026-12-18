import { parser } from '@lezer/markdown';
import type { LiveSelection, SourceSelection } from './editor-session.js';

interface SourceLute {
  Md2VditorIRDOM(markdown: string): string;
  VditorIRDOM2Md(html: string): string;
}

type Point = LiveSelection['anchor'];

function parseIR(html: string) {
  const root = document.createElement('div');
  root.innerHTML = html;
  root.normalize();
  return root;
}

function pathTo(root: Node, node: Node) {
  const path: number[] = [];
  while (node !== root) {
    const parent = node.parentNode!;
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
    node = parent;
  }
  return path;
}

function removeExpansion(root: Element) {
  for (const node of Array.from(root.querySelectorAll('.vditor-ir__node--expand'))) {
    node.classList.remove('vditor-ir__node--expand');
    if (node.getAttribute('class') === '') node.removeAttribute('class');
  }
}

function createPointMapper(lute: SourceLute, body: string, importedHTML?: string) {
  const caret = '\u2038';
  const root = parseIR(importedHTML ?? lute.Md2VditorIRDOM(body));
  const baselineExport = lute.VditorIRDOM2Md(root.innerHTML);
  removeExpansion(root);
  const baselineHTML = root.innerHTML;
  const hasLiteralCaret = body.includes(caret);
  let replacement: string | undefined;
  if (hasLiteralCaret) {
    for (let code = 0xe000; code <= 0xf8ff; code++) {
      const character = String.fromCharCode(code);
      if (!body.includes(character) && !baselineHTML.includes(character)) {
        replacement = character;
        break;
      }
    }
  }
  const protectedBody = replacement ? body.split(caret).join(replacement) : body;
  const points = new Map<number, Point | undefined>();
  const pointAt = (offset: number): Point | undefined => {
    if (points.has(offset)) return points.get(offset);
    points.set(offset, undefined);
    if (hasLiteralCaret && !replacement) return;
    const marked = parseIR(lute.Md2VditorIRDOM(protectedBody.slice(0, offset) + caret + protectedBody.slice(offset)));
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(marked, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node as Text;
        if (!text.parentElement!.closest('.vditor-ir__preview')) {
          for (let index = text.data.indexOf(caret); index >= 0; index = text.data.indexOf(caret, index + 1)) {
            const range = document.createRange();
            range.setStart(text, index);
            range.collapse(true);
            ranges.push(range);
          }
        }
        for (let index = text.data.lastIndexOf(caret); index >= 0; index = text.data.lastIndexOf(caret, index - 1)) {
          text.deleteData(index, 1);
          if (index === 0) break;
        }
      } else {
        const element = node as Element;
        for (const attribute of Array.from(element.attributes)) {
          if (attribute.value.includes(caret)) element.setAttribute(attribute.name, attribute.value.split(caret).join(''));
        }
      }
    }
    marked.normalize();
    const candidates = ranges.map(range => ({ path: pathTo(marked, range.startContainer), offset: range.startOffset }));
    if (replacement) {
      const restore = document.createTreeWalker(marked, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let node = restore.nextNode(); node; node = restore.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) {
          const text = node as Text;
          text.data = text.data.split(replacement).join(caret);
        } else {
          const element = node as Element;
          for (const attribute of Array.from(element.attributes)) {
            if (attribute.value.includes(replacement)) element.setAttribute(attribute.name, attribute.value.split(replacement).join(caret));
          }
        }
      }
    }
    removeExpansion(marked);
    if (marked.innerHTML !== baselineHTML || lute.VditorIRDOM2Md(marked.innerHTML) !== baselineExport) return;
    const unique = new Map(candidates.map(point => [JSON.stringify(point), point]));
    if (unique.size !== 1) return;
    const point = unique.values().next().value!;
    points.set(offset, point);
    return point;
  };
  return { root, pointAt };
}

function isSourceBoundary(body: string, offset: number) {
  return offset >= 0 && offset <= body.length && !(offset > 0 && offset < body.length
    && /[\uD800-\uDBFF]/.test(body[offset - 1]) && /[\uDC00-\uDFFF]/.test(body[offset]));
}

function nearbyOffsets(body: string, offset: number, tree: ReturnType<typeof parser.parse>) {
  const candidates = new Set([offset - 1, offset + 1]);
  for (let node = tree.resolveInner(offset, 1); node; node = node.parent!) {
    candidates.add(node.from);
    candidates.add(node.to);
    candidates.add(node.from + 1);
    candidates.add(node.to - 1);
    if (node.firstChild) candidates.add(node.firstChild.to);
    if (node.lastChild) candidates.add(node.lastChild.from);
  }
  const addLine = (from: number, to: number) => {
    candidates.add(from);
    candidates.add(to);
    const line = body.slice(from, to);
    candidates.add(from + line.length - line.trimStart().length);
    candidates.add(to - line.length + line.trimEnd().length);
  };
  const from = offset === 0 ? 0 : body.lastIndexOf('\n', offset - 1) + 1;
  const newline = body.indexOf('\n', offset);
  const to = newline < 0 ? body.length : newline;
  addLine(from, to);
  if (from > 0) addLine(from === 1 ? 0 : body.lastIndexOf('\n', from - 2) + 1, from - 1);
  if (to < body.length) {
    const next = body.indexOf('\n', to + 1);
    addLine(to + 1, next < 0 ? body.length : next);
  }
  return Array.from(candidates).filter(candidate => candidate !== offset && isSourceBoundary(body, candidate))
    .sort((left, right) => Math.abs(left - offset) - Math.abs(right - offset) || left - right).slice(0, 8);
}

export function mapSourceSelection(lute: SourceLute, body: string, selection: SourceSelection,
  imported?: { markdown: string; html: string }): { selection: LiveSelection; exact: boolean } {
  const mapper = createPointMapper(lute, body, imported?.markdown === body ? imported.html : undefined);
  let tree: ReturnType<typeof parser.parse> | undefined;
  const mapPoint = (offset: number) => {
    const exact = isSourceBoundary(body, offset) && mapper.pointAt(offset);
    if (exact) return { point: exact, exact: true };
    for (const candidate of nearbyOffsets(body, offset, tree ??= parser.parse(body))) {
      const point = mapper.pointAt(candidate);
      if (point) return { point, exact: false };
    }
    return { point: { path: [], offset: offset <= body.length - offset ? 0 : mapper.root.childNodes.length }, exact: false };
  };
  const anchor = mapPoint(selection.anchor);
  const focus = selection.head === selection.anchor ? anchor : mapPoint(selection.head);
  return { selection: { anchor: anchor.point, focus: focus.point }, exact: anchor.exact && focus.exact };
}
