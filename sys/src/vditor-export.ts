type IRChild = { kind: 'text'; value: string } | { kind: 'node'; node: Node };

const inlineTypes = new Set(['strong', 'em', 's', 'code', 'a']);
const inlineTags = new Set(['SPAN', 'STRONG', 'EM', 'S', 'DEL', 'CODE']);
const spaceProtectedTags = new Set(['STRONG', 'EM', 'S', 'DEL']);
const irClass = /^vditor-ir__(?:node(?:--expand)?|marker(?:--(?:bi|bracket|paren|link|title|heading|pre))?|link)$/;

function trimCharacters(value: string, characters: string): string {
  let first = 0;
  let last = value.length;
  while (first < last && characters.includes(value[first])) first++;
  while (last > first && characters.includes(value[last - 1])) last--;
  return value.slice(first, last);
}

function hasIRAttributes(element: Element, root = false, headingMarker = false) {
  if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
  for (const { name, value } of Array.from(element.attributes)) {
    if (name === 'class' && value.split(/\s+/).filter(Boolean).every(value => irClass.test(value) || root && element.tagName === 'P' && value === 'paragraph-indent')) continue;
    if (name === 'data-type' && (inlineTypes.has(value) || headingMarker && value === 'heading-marker')) continue;
    if (name === 'data-newline' && value === '1') continue;
    if (root && name === 'data-block' && value === '0') continue;
    if (root && name === 'data-marker' && value === '#') continue;
    if (root && name === 'id' && element.tagName !== 'P') continue;
    return false;
  }
  return true;
}

function irChildren(element: Element): IRChild[] | undefined {
  const children: IRChild[] = [];
  let rawText = '';
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) rawText += node.textContent;
    else {
      if (/[\uD800-\uDFFF]/u.test(rawText)) return undefined;
      rawText = '';
    }
    if (node instanceof Element && node.tagName === 'WBR' && !node.attributes.length) continue;
    if (node.nodeType !== Node.TEXT_NODE) {
      children.push({ kind: 'node', node });
      continue;
    }
    const value = node.textContent!.replaceAll('\u200b', '');
    if (!value) continue;
    const previous = children.at(-1);
    if (previous?.kind === 'text') previous.value += value;
    else children.push({ kind: 'text', value });
  }
  if (/[\uD800-\uDFFF]/u.test(rawText)) return undefined;
  for (const child of children) {
    if (child.kind === 'text') child.value = child.value.replaceAll('\t\n', '\n').replaceAll('    \n', '  \n');
  }
  return children;
}

function isInline(child: IRChild | undefined) {
  return child && (child.kind === 'text' || child.node instanceof Element && child.node.tagName === 'SPAN');
}

function readIRChildren(element: Element, flattened = false, from = 0): string | undefined {
  const children = irChildren(element);
  if (!children) return undefined;
  let output = '';
  for (let index = from; index < children.length; index++) {
    const child = children[index];
    if (child.kind === 'text') {
      let value = child.value;
      if (/[\r\x00\u2038\uD800-\uDFFF]/u.test(value) || value.includes('\t') || value.startsWith('    ')) return undefined;
      if (!flattened && !isInline(children[index - 1]) && !isInline(children[index + 1])
        && !trimCharacters(value, ' ').replaceAll('\n\n', '')) value = '';
      if (index === 0 && spaceProtectedTags.has(element.tagName)) {
        const prefix = /^[ \u00a0]/.test(value) ? '\u200b' : '';
        const last = children.at(-1)!;
        const suffix = last.kind === 'text' && /[ \u00a0]$/.test(last.value) ? '\u200b' : '';
        value = prefix + value + suffix;
      }
      output += value;
      continue;
    }
    const node = child.node;
    if (!(node instanceof Element)) return undefined;
    if (node.tagName === 'WBR' && Array.from(node.attributes).some(attribute => attribute.name.startsWith('data-v-'))) continue;
    if (!inlineTags.has(node.tagName) || !hasIRAttributes(node)) return undefined;
    if (!flattened && (node.tagName !== 'SPAN' || !inlineTypes.has(node.getAttribute('data-type') ?? ''))) return undefined;
    const value = readIRChildren(node, true);
    if (value === undefined) return undefined;
    output += value;
  }
  return output;
}

function tableChildren(element: Element, tag: string): Element[] | undefined {
  const children: Element[] = [];
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (!(node instanceof Element) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml'
      || node.tagName !== tag || node.attributes.length) return undefined;
    children.push(node);
  }
  return children;
}

export function projectIRTable(table: Element): string | undefined {
  if (table.tagName !== 'TABLE' || table.namespaceURI !== 'http://www.w3.org/1999/xhtml') return undefined;
  for (const { name, value, namespaceURI } of Array.from(table.attributes)) {
    if (namespaceURI !== null) return undefined;
    if (name === 'data-block' && value === '0' || name === 'data-type' && value === 'table') continue;
    return undefined;
  }
  const head = table.firstChild;
  const body = head?.nextSibling;
  if (!(head instanceof Element) || head.namespaceURI !== 'http://www.w3.org/1999/xhtml'
    || head.tagName !== 'THEAD' || head.attributes.length) return undefined;
  if (body && (!(body instanceof Element) || body.namespaceURI !== 'http://www.w3.org/1999/xhtml'
    || body.tagName !== 'TBODY' || body.attributes.length || body.nextSibling)) return undefined;
  const headerRows = tableChildren(head, 'TR');
  const bodyRows = body instanceof Element ? tableChildren(body, 'TR') : [];
  if (!headerRows || headerRows.length !== 1 || !bodyRows) return undefined;
  const widths: number[] = [];
  const rows: { text: string; width: number }[][] = [];
  for (const [rowIndex, row] of [...headerRows, ...bodyRows].entries()) {
    const cells = tableChildren(row, rowIndex === 0 ? 'TH' : 'TD');
    if (!cells?.length || rowIndex > 0 && cells.length !== widths.length) return undefined;
    const values: { text: string; width: number }[] = [];
    for (const [column, cell] of cells.entries()) {
      for (let child = cell.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === Node.TEXT_NODE) continue;
        if (!(child instanceof Element && child.namespaceURI === 'http://www.w3.org/1999/xhtml'
          && child.localName === 'wbr' && !child.childNodes.length
          && Array.from(child.attributes).every(attribute => attribute.namespaceURI === null))) return undefined;
      }
      const text = readIRChildren(cell);
      if (text === undefined || /[\x00-\x1f\x7f\u2038\[\]\\|]/u.test(text) || text !== trimCharacters(text, ' ')) return undefined;
      let width = 0;
      for (const character of text) width += character.codePointAt(0)! < 0x7f ? 1 : 2;
      widths[column] = Math.max(widths[column] ?? 0, width);
      values.push({ text, width });
    }
    rows.push(values);
  }
  const output: string[] = [];
  for (const [index, row] of rows.entries()) {
    for (const [column, cell] of row.entries()) output.push('| ', cell.text, ' '.repeat(widths[column] - cell.width), ' ');
    output.push('|\n');
    if (index === 0) {
      for (const width of widths) output.push('| ', '-'.repeat(Math.max(1, width)), ' ');
      output.push('|\n');
    }
  }
  return output.join('');
}

export function projectIRTextBlock(node: Element): string | undefined {
  if (!/^(?:P|H[1-6])$/.test(node.tagName) || !hasIRAttributes(node, true)) return undefined;
  const heading = node.tagName !== 'P';
  const level = Number(node.tagName.slice(1));
  if (heading) {
    const first = irChildren(node)?.[0];
    const marker = first?.kind === 'node' ? first.node : undefined;
    if (!(marker instanceof Element) || marker.tagName !== 'SPAN' || !hasIRAttributes(marker, false, true)
      || marker.getAttribute('data-type') !== 'heading-marker' || marker.childNodes.length !== 1
      || marker.firstChild?.nodeType !== Node.TEXT_NODE || marker.textContent !== '#'.repeat(level) + ' '
      || node.getAttribute('data-marker') !== '#') return undefined;
  }
  const body = readIRChildren(node, false, heading ? 1 : 0);
  if (body === undefined || body.replaceAll('\u200b', '').includes('[[')) return undefined;
  return (heading ? '#'.repeat(level) + ' ' : '') + body;
}

export function finalizeIRMarkdown(source: string) {
  return trimCharacters(source, ' \t\n').replaceAll('\u200b', '') + '\n';
}

export function projectIRMarkdown(root: DocumentFragment): string | undefined {
  const blocks: string[] = [];
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node instanceof Element && node.tagName === 'TABLE') {
      const table = projectIRTable(node);
      if (table === undefined) return undefined;
      blocks.push('', blocks.length ? '\n' : '\n\n', table, node.nextSibling ? '\n' : '');
      continue;
    }
    if (!(node instanceof Element)) return undefined;
    const block = projectIRTextBlock(node);
    if (block === undefined) return undefined;
    const endsWithNewline = block ? block.endsWith('\n') : blocks.length > 0;
    blocks.push(block, endsWithNewline ? '\n' : '\n\n');
  }
  return finalizeIRMarkdown(blocks.join(''));
}
