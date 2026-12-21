export const trailingFillerAttribute = 'data-coral-trailing-filler';

export function isIRTrailingFiller(element: Element, withCaret = false) {
  if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || element.tagName !== 'P'
    || element.getAttribute('data-block') !== '0' || element.getAttribute(trailingFillerAttribute) !== '') return false;
  const children = Array.from(element.childNodes);
  if (withCaret) {
    const caret = children.findIndex(node => node instanceof Element && node.tagName === 'WBR'
      && node.attributes.length === 0 && node.childNodes.length === 0);
    if (caret !== -1) children.splice(caret, 1);
  }
  if (children.length !== 1 || children[0].nodeType !== Node.TEXT_NODE || children[0].textContent !== '\u200b') return false;
  return Array.from(element.attributes).every(({ name, value, namespaceURI }) => namespaceURI === null
    && (name === 'data-block' || name === trailingFillerAttribute
      || name === 'class' && value.split(/\s+/).every(value => !value || value === 'paragraph-indent')
      || name === 'style' && value === ''));
}
