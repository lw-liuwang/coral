import { createIcons, Library, Search, FilePlus, FolderPlus, Upload, Save, ArrowLeft, Pencil, Download, Trash2, Copy, Folder, FolderOpen, FolderInput, FileText, CornerLeftUp, ChevronLeft, ChevronRight, Check, Undo2, Redo2, Heading2, Bold, Italic, Link, List, ListTodo, Quote, Code, Maximize2, Ellipsis, ScanSearch, RotateCcw, TextCursorInput } from 'lucide';
import { renderDiagrams } from './diagrams.js';
import { renderHtmlBlocks } from './html.js';
import { mountReading } from './reading.js';
import { renderMath } from './math-client.js';
import { mountDirectoryDrafts } from './drafts.js';
import { mountMotion, reveal, setBusy } from './motion.js';
import { mountConfirmations } from './confirmation.js';
import { copyText, showManualCopy } from './copy.js';
import { mountTextareaEditor } from './editor-textarea.js';
import { splitEditorMarkdown } from './editor-session.js';

const icons = { Library, Search, FilePlus, FolderPlus, Upload, Save, ArrowLeft, Pencil, Download, Trash2, Copy, Folder, FolderOpen, FolderInput, FileText, CornerLeftUp, ChevronLeft, ChevronRight, Check, Undo2, Redo2, Heading2, Bold, Italic, Link, List, ListTodo, Quote, Code, Maximize2, Ellipsis, ScanSearch, RotateCcw, TextCursorInput };
createIcons({ icons });
const drawerPreferences = (window as Window & { coralDrawers?: {
  isClosed(name: string): boolean; setClosed(name: string, closed: boolean): void;
} }).coralDrawers;

function revealCurrent(container: HTMLElement) {
  const selected = container.querySelector<HTMLElement>('[aria-current="page"], [aria-current="location"]');
  if (!selected || !container.clientHeight) return;
  const viewport = container.getBoundingClientRect(), current = selected.getBoundingClientRect();
  if (current.top < viewport.top || current.bottom > viewport.bottom) {
    container.scrollTop += current.top - viewport.top - (viewport.height - current.height) / 2;
  }
}
for (const drawer of Array.from(document.querySelectorAll<HTMLElement>('[data-drawer]'))) {
  const name = drawer.dataset.drawer!;
  const toggle = document.querySelector<HTMLButtonElement>('[data-drawer-toggle="' + name + '"]')!;
  const label = toggle.textContent!.trim();
  // Start the three-column layout open instead of inheriting the old menu's hidden panels.
  const key = 'coral:drawer:v2:' + name;
  const apply = (closed: boolean) => {
    drawer.inert = closed;
    toggle.setAttribute('aria-expanded', String(!closed));
    toggle.setAttribute('aria-label', (closed ? '展开' : '收起') + label);
    toggle.title = (closed ? '展开' : '收起') + label;
    if (drawerPreferences) drawerPreferences.setClosed(name, closed);
    else {
      document.documentElement.setAttribute('data-' + name + '-drawer', closed ? 'closed' : 'open');
      try { localStorage.setItem(key, closed ? 'closed' : 'open'); } catch { /* Optional preference. */ }
    }
  };
  let closed = false;
  try { closed = drawerPreferences?.isClosed(name) ?? localStorage.getItem(key) === 'closed'; } catch { /* Navigation works without storage. */ }
  apply(closed);
  toggle.addEventListener('click', () => {
    const closed = !drawer.inert;
    apply(closed);
    if (!closed) {
      requestAnimationFrame(() => {
        const container = drawer.querySelector<HTMLElement>('.sidebar-scroll, .note-list-scroll, .article-toc-scroll');
        if (container && !drawer.inert) revealCurrent(container);
      });
    }
  });
}
const drawerControls = document.querySelector<HTMLElement>('.drawer-controls');
if (drawerControls) drawerControls.hidden = false;
document.querySelectorAll<HTMLElement>('.sidebar-scroll, .note-list-scroll').forEach(revealCurrent);

const menus = document.querySelectorAll<HTMLDetailsElement>('.tools-menu');
document.addEventListener('click', event => {
  const path = event.composedPath();
  menus.forEach(menu => { if (!path.includes(menu)) menu.open = false; });
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const menu = (event.target as Element).closest<HTMLDetailsElement>('.tools-menu[open]');
  if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
});

mountConfirmations();
const copyStatus = document.createElement('span');
copyStatus.className = 'sr-only'; copyStatus.setAttribute('role', 'status'); copyStatus.setAttribute('aria-live', 'polite');
copyStatus.hidden = true;
let copyAnnouncement = 0;
document.body.append(copyStatus);
const copyStates = new WeakMap<HTMLButtonElement, { title: string; content: string; timer?: ReturnType<typeof setTimeout>; attempt: number }>();
document.addEventListener('click', async event => {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-copy]') : null;
  if (!button) return;
  let state = copyStates.get(button);
  if (!state) {
    state = { title: button.title, content: button.innerHTML, attempt: 0 };
    copyStates.set(button, state);
  }
  const current = ++state.attempt;
  clearTimeout(state.timer);
  setBusy(button, true);
  const copied = await copyText(button.dataset.copy ?? '');
  if (current !== state.attempt) return;
  const message = copied ? '已复制' : '复制失败，请重试';
  setBusy(button, false);
  button.style.minInlineSize = Math.ceil(button.getBoundingClientRect().width) + 'px';
  button.replaceChildren();
  const icon = document.createElement('span');
  icon.className = 'feedback-icon'; icon.setAttribute('aria-hidden', 'true');
  icon.textContent = copied ? '✓' : '!';
  button.append(icon);
  reveal(icon, 'content');
  const label = document.createElement('span'); label.textContent = message;
  button.append(label);
  button.title = message;
  const announcement = ++copyAnnouncement;
  copyStatus.hidden = false;
  copyStatus.textContent = message;
  state.timer = setTimeout(() => {
    button.innerHTML = state.content; button.title = state.title;
    if (announcement === copyAnnouncement) { copyStatus.textContent = ''; copyStatus.hidden = true; }
    reveal(button.querySelector('svg'), 'content');
    button.style.removeProperty('min-inline-size');
  }, 1800);
  if (!copied) showManualCopy(button.dataset.copy ?? '');
});

const fallbackEditor = document.querySelector<HTMLTextAreaElement>('#editor');
let writingEditorMounted = false;
function mountWritingEditor() {
  if (!fallbackEditor || writingEditorMounted || fallbackEditor.form?.hidden) return;
  writingEditorMounted = true;
  const textareaEditor = mountTextareaEditor(fallbackEditor);
  void import('./editor.js').then(async ({ mountEditor }) => {
    await textareaEditor.waitForComposition();
    mountEditor(textareaEditor);
  }).catch(() => {
    const status = document.querySelector<HTMLElement>('#save-status');
    if (status) status.textContent = '增强编辑暂不可用，仍可书写和保存';
  });
}
const inlineArticle = document.querySelector<HTMLElement>('[data-inline-edit-trigger]');
const inlineForm = document.querySelector<HTMLFormElement>('[data-inline-edit-form]');
const editToggle = document.querySelector<HTMLButtonElement>('[data-inline-edit-toggle]');
if (inlineArticle && inlineForm && fallbackEditor && editToggle) {
  let active = false;
  const setControls = (editing: boolean) => {
    document.body.classList.toggle('inline-writing', editing);
    editToggle.hidden = editing;
    document.querySelectorAll<HTMLElement>('[data-inline-save], [data-inline-return]').forEach(control => {
      control.hidden = !editing;
    });
    const chapterDrawer = document.querySelector<HTMLElement>('#chapter-drawer');
    if (chapterDrawer) chapterDrawer.hidden = editing;
    const chapterToggle = document.querySelector<HTMLElement>('[data-drawer-toggle="chapters"]');
    if (chapterToggle) chapterToggle.hidden = editing;
  };
  const activate = () => {
    if (active) return;
    active = true;
    const offset = splitEditorMarkdown(fallbackEditor.value).prefix.length;
    fallbackEditor.setSelectionRange(offset, offset);
    document.dispatchEvent(new Event('coral:reading-preserve'));
    inlineArticle.hidden = true;
    inlineForm.hidden = false;
    setControls(true);
    mountWritingEditor();
    fallbackEditor.focus({ preventScroll: true });
  };
  setControls(false);
  editToggle.addEventListener('click', activate);
} else {
  mountWritingEditor();
}
mountMotion();
renderMath();
mountReading();
mountDirectoryDrafts();
renderDiagrams();
renderHtmlBlocks();
document.documentElement.dataset.coralClient = 'ready';
