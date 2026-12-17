import { test, expect, type Locator, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { buildVditor } from '../scripts/build-vditor.mjs';
import type { mountVditorEditor } from '../src/vditor-editor.js';
import type { LiveSnapshot } from '../src/editor-session.js';
import { parser } from '@lezer/markdown';

type MountedEditor = Awaited<ReturnType<typeof mountVditorEditor>>;

interface OutlineSnapshot {
  value: string;
  headingIds: string[];
  outlineHtml: string;
  display: string;
  calls: { method: string; html: string }[];
  scrollTop: number;
}

interface OutlineRenderCheck {
  headingIds: string[];
  changes: { before: string | null; after: string }[];
  selectionUnchanged: boolean;
}

interface BrowserDiagnostics {
  errors: string[];
  external: string[];
  failedAssets: string[];
}

interface LuteSnapshot {
  markdown: string;
  fields: { kind: string; text: string; carets: number[] }[];
  images: { source: string | null; title: string | null }[];
  wiki: string[];
  tables: string[][][];
  leakedTokens: boolean;
}

interface NativeIRResult {
  html: string;
  projected?: string;
  textBlocks: (string | undefined)[];
  composed?: string;
  expected: string;
  actual: string;
  fullExports: number;
  unchanged: boolean;
}

interface NativeIRCase {
  source?: string;
  html?: string;
  namespace?: { selector: string; uri: string };
}

interface NativeIRBoundaryCase extends NativeIRCase {
  group: 'attributes' | 'children' | 'namespace';
  supported: boolean;
  expectedProjection?: string;
}

interface DocumentCheck {
  accepted: boolean;
  markdown?: string;
  rawSource?: string;
  sourceChanged?: boolean;
  displayChanged?: boolean;
  hadBefore?: boolean;
  sourceRanges?: number;
  displayRanges?: number;
  freshState?: boolean;
  beforeIsPrevious?: boolean;
  sourceIsBefore?: boolean;
  displayIsBefore?: boolean;
  selection?: ReturnType<MountedEditor['capture']>['selection'];
  rootClones: number;
  rootHTMLReads: number;
  rootChildReads: number;
  blockClones: number;
  unitListReads: number;
  nodeListReads: number;
  fullIndexMaps: number;
}

interface DisplayCaptureCheck {
  kind: 'patch' | 'replace' | 'fallback';
  baseMatches?: boolean;
  baseLengthMatches?: boolean;
  displayIsSupplied?: boolean;
  rootClones: number;
  rootHTMLReads: number;
  emptyStylesAfterCapture: number;
}

interface InputCaptureCheck extends DisplayCaptureCheck {
  markdown: string;
  sourceVersion?: number;
  modelReads: number;
  rawStringifications: number;
  html: string;
  selection: ReturnType<MountedEditor['capture']>['selection'];
}

interface InputTransactionCheck {
  markdown: string;
  sourceVersion?: number;
  userEvent: string;
  html: string;
  selection: ReturnType<MountedEditor['capture']>['selection'];
}

interface DispatchWork {
  reads: number;
  ordinary: number;
  rootReads: number;
  exports: number;
  publications: number;
}

interface DispatchProbe extends DispatchWork {
  calls: DispatchWork[];
}

interface ProbeEngine {
  enableCache(): void;
  vditor: {
    currentMode: string;
    lute: {
      SpinVditorIRDOM(html: string): string;
      Md2VditorIRDOM(markdown: string): string;
      VditorIRDOM2Md(html: string): string;
    };
    hint: { render(vditor: unknown): void };
    options: {
      dispatchIRTransaction?: () => void;
      input?: (body: string) => void;
      nativeHistory: boolean;
      counter: { enable: boolean };
      cache: { enable: boolean; id?: string; after?: (markdown: string) => void };
      preview: { markdown: { imageCaption: boolean } };
    };
    devtools?: object;
  };
}

interface ParagraphInputCase {
  label: string;
  text: string;
  parts?: string[];
  point: { node?: number; offset: number };
  expectedOffset?: number;
  inputType?: string;
  composing?: boolean;
  boundary?: 'attribute' | 'missing-block' | 'wrong-block' | 'namespaced-block' | 'inline' | 'comment' | 'br' | 'wbr' | 'nested' | 'selection' | 'root';
  definitions: 'none' | 'single' | 'multiple';
  path: 'local' | 'legacy' | 'spin-decline';
}

declare global {
  interface Window {
    vditorEditorFixture: MountedEditor;
    mountVditorFixture(markdown: string, renderContext?: boolean | { language: () => string | undefined }, inputTransactions?: boolean, sharedHistory?: boolean): Promise<void>;
    mountVditorStructureFixture(markdown: string, renderContext?: boolean): Promise<void>;
    vditorStructureTransactions: { snapshot: LiveSnapshot; userEvent: string }[];
    vditorStructureClosedGroups: number;
    vditorProbeEngine: ProbeEngine;
    dispatchVendorInput(): string | undefined;
    scheduleVendorInput(): void;
    transactionCacheFixture: { snapshot(): { calls: number; values: string[]; cached: string | null }; restore(): void };
    transactionOnlyFixture: {
      snapshot(): { calls: { text: string | null; offset: number; focused: boolean }[]; exports: number; rootReads: number; ordinary: number };
      markdown(): string;
      destroy(): void;
    };
    vendorDispatchProbe: { start(): void; snapshot(): DispatchProbe; stop(): DispatchProbe };
    vditorSharedHistoryCalls: { undo: number; redo: number };
    vditorTransactionAction?: () => void;
    vditorEditorChanges: string[];
    vditorInputTransactions: InputTransactionCheck[];
    vditorPolicyViolations: string[];
    vditorPendingTimeouts(): number;
    vditorHtmlExecutions: number;
    vditorCopiedText: string[];
    vditorLuteFixture(source: string, caret?: { selector: string; offset: number }, initialHTML?: string): Promise<LuteSnapshot[]>;
    vditorBreakEvents: { type: string; inputType: string; html: string; anchorPath: number[]; anchorOffset: number; focusPath: number[]; focusOffset: number }[];
    vditorNativeInputs: number;
    nativeIRFixture(cases: NativeIRCase[]): NativeIRResult[];
    irDocumentFixture: { start(): void; read(observeWork?: boolean): DocumentCheck; destroy(): boolean };
    displayCaptureFixture: { start(): void; capture(commit?: boolean): DisplayCaptureCheck };
    inputCaptureFixture: { start(): void; capture(commit?: boolean): InputCaptureCheck };
    outlineFixture: {
      mount(options: { markdown: string; toc?: boolean; externalToc?: boolean; stripPreviewToc?: boolean }): Promise<void>;
      snapshot(): OutlineSnapshot;
      resetCalls(): void;
      setMarkdown(markdown: string): void;
      insertAtBodyEnd(text: string): void;
      render(): string;
      renderObserved(): OutlineRenderCheck;
      toggle(show: boolean): void;
      showPreview(): void;
      renderStatic(): { html: string; targets: string[]; ids: string[] };
    };
  }
}

let server: Server;
let origin: string;
let directory: string;
const diagnostics = new WeakMap<Page, BrowserDiagnostics>();
const contentTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

test.beforeAll(async () => {
  const temporaryRoot = resolve(process.env.CORAL_TEST_TMP ?? '../tmp');
  await mkdir(temporaryRoot, { recursive: true });
  directory = await mkdtemp(resolve(temporaryRoot, 'vditor-browser-'));
  await buildVditor(directory);
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: 'ts',
      contents: `import { mountVditorEditor } from './src/vditor-editor.ts';
        import { installVditorCompatibility } from './src/vditor-compat.ts';
        import { projectIRMarkdown, projectIRTextBlock } from './src/vditor-export.ts';
        import { IRDocument, irDocumentMarkdown } from './src/vditor-document.ts';
        import { dispatchIRInput } from './vendor/vditor/src/ts/markdown/getMarkdown.ts';
        import { processAfterRender } from './vendor/vditor/src/ts/ir/process.ts';
        import { EditorState, Text, Transaction } from '@codemirror/state';
        import { liveSnapshot, liveSnapshotDisplay, liveSnapshotHistory, setLiveDisplay } from './src/editor-history.ts';
        let irDocument;
        let documentStates = [];
        window.irDocumentFixture = {
          start() {
            irDocument?.destroy();
            irDocument = new IRDocument(window.vditorEditorFixture.element);
            documentStates = [];
          },
          read(observeWork = false) {
            const root = window.vditorEditorFixture.element;
            const nodes = () => {
              const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
              const result = [];
              while (walker.nextNode()) result.push(walker.currentNode);
              return result;
            };
            const beforeNodes = nodes();
            const beforeHTML = root.innerHTML;
            const selection = getSelection();
            const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index));
            const selected = () => [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset,
              ...ranges.flatMap(range => [range.startContainer, range.startOffset, range.endContainer, range.endOffset])];
            const beforeSelection = selected();
            const work = { rootClones: 0, rootHTMLReads: 0, rootChildReads: 0, blockClones: 0,
              unitListReads: 0, nodeListReads: 0, fullIndexMaps: 0 };
            const blockCount = root.childNodes.length;
            const firstBlock = root.firstChild;
            const lastBlock = root.lastChild;
            const nativeMap = window.Map;
            const constructedMaps = [];
            const arrayMethods = ['map', 'reduce', 'entries', Symbol.iterator, 'indexOf', 'findIndex', 'forEach']
              .map(key => [key, Object.getOwnPropertyDescriptor(Array.prototype, key)]);
            let tracking = false;
            const listKind = value => {
              if (!value || !blockCount || value.length !== blockCount) return undefined;
              if (value[0] === firstBlock && value[blockCount - 1] === lastBlock) return 'nodeListReads';
              if (value[0]?.node === firstBlock && value[blockCount - 1]?.node === lastBlock) return 'unitListReads';
              return undefined;
            };
            if (observeWork) {
              for (const [key, descriptor] of arrayMethods) {
                Object.defineProperty(Array.prototype, key, { ...descriptor, value: function(...args) {
                  const kind = tracking ? listKind(this) : undefined;
                  const receiver = kind ? new Proxy(this, { get(target, property, receiver) {
                    if (tracking && typeof property === 'string' && /^(0|[1-9][0-9]*)$/.test(property)) work[kind]++;
                    return Reflect.get(target, property, receiver);
                  } }) : this;
                  return Reflect.apply(descriptor.value, receiver, args);
                } });
              }
              window.Map = new Proxy(nativeMap, { construct(target, args, newTarget) {
                const value = Reflect.construct(target, args, newTarget);
                if (tracking) constructedMaps.push(value);
                return value;
              } });
            }
            const cloneNode = Node.prototype.cloneNode;
            const childNodes = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes');
            const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
            const outerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
            Node.prototype.cloneNode = function(deep) {
              if (this === root) work.rootClones++;
              else if (this.parentNode === root) work.blockClones++;
              return cloneNode.call(this, deep);
            };
            Object.defineProperty(Node.prototype, 'childNodes', { ...childNodes, get() {
              if (this === root) work.rootChildReads++;
              return childNodes.get.call(this);
            } });
            for (const [key, descriptor] of [['innerHTML', innerHTML], ['outerHTML', outerHTML]]) {
              Object.defineProperty(Element.prototype, key, { ...descriptor, get() {
                if (this === root) work.rootHTMLReads++;
                return descriptor.get.call(this);
              } });
            }
            let update;
            try {
              tracking = true;
              update = irDocument.read();
            }
            finally {
              tracking = false;
              if (observeWork) {
                window.Map = nativeMap;
                for (const [key, descriptor] of arrayMethods) Object.defineProperty(Array.prototype, key, descriptor);
                for (const value of constructedMaps) {
                  if (blockCount && value.size === blockCount &&
                    typeof nativeMap.prototype.get.call(value, firstBlock) === 'number' &&
                    typeof nativeMap.prototype.get.call(value, lastBlock) === 'number') work.fullIndexMaps++;
                }
              }
              Node.prototype.cloneNode = cloneNode;
              Object.defineProperty(Node.prototype, 'childNodes', childNodes);
              Object.defineProperty(Element.prototype, 'innerHTML', innerHTML);
              Object.defineProperty(Element.prototype, 'outerHTML', outerHTML);
            }
            const afterNodes = nodes();
            if (root.innerHTML !== beforeHTML || beforeNodes.length !== afterNodes.length ||
              beforeNodes.some((node, index) => node !== afterNodes[index])) throw new Error('Document read changed live DOM');
            if (selection.rangeCount !== ranges.length || ranges.some((range, index) => range !== selection.getRangeAt(index)) ||
              beforeSelection.some((point, index) => point !== selected()[index])) throw new Error('Document read changed live selection');
            for (const previous of documentStates) {
              if (previous.state.rawSource.toString() !== previous.source || previous.state.display.toString() !== previous.display ||
                JSON.stringify(previous.state.selection) !== previous.selection) throw new Error('Document read changed retained state');
            }
            if (!update) return { accepted: false, ...work };
            const { before, state, sourceChanges, displayChanges } = update;
            const oldSource = before?.rawSource ?? Text.empty;
            const oldMarkdown = before?.source.normalized ?? Text.empty;
            const oldDisplay = before?.display ?? Text.empty;
            const previous = documentStates.at(-1)?.state;
            if (state === before || before && before !== previous) throw new Error('Document state did not advance from its previous accepted state');
            if (sourceChanges.length !== oldSource.length || sourceChanges.newLength !== state.rawSource.length ||
              displayChanges.length !== oldDisplay.length || displayChanges.newLength !== state.display.length) {
              throw new Error('Document patch length does not match its states');
            }
            if (!sourceChanges.apply(oldSource).eq(state.rawSource) || !displayChanges.apply(oldDisplay).eq(state.display)) {
              throw new Error('Document patch did not produce current state');
            }
            if (!update.markdownChanges.apply(oldMarkdown).eq(state.source.normalized) ||
              !update.markdownChanges.invert(oldMarkdown).apply(state.source.normalized).eq(oldMarkdown)) {
              throw new Error('Normalized source patch did not preserve current and previous states');
            }
            const sourceInverse = sourceChanges.invert(oldSource);
            const displayInverse = displayChanges.invert(oldDisplay);
            if (sourceInverse.length !== state.rawSource.length || sourceInverse.newLength !== oldSource.length ||
              displayInverse.length !== state.display.length || displayInverse.newLength !== oldDisplay.length ||
              !sourceInverse.apply(state.rawSource).eq(oldSource) || !displayInverse.apply(state.display).eq(oldDisplay)) {
              throw new Error('Document inverse did not restore before state');
            }
            if (sourceChanges.empty && (state.rawSource !== oldSource || sourceInverse.apply(state.rawSource) !== oldSource) ||
              displayChanges.empty && (state.display !== oldDisplay || displayInverse.apply(state.display) !== oldDisplay)) {
              throw new Error('Empty document patch replaced its immutable Text');
            }
            const expected = window.vditorEditorFixture.capture();
            const actual = { html: state.display.toString(), selection: state.selection };
            if (JSON.stringify(actual) !== JSON.stringify({ html: expected.html, selection: expected.selection })) {
              throw new Error('Document display/selection mismatch: ' + JSON.stringify({ actual, expected }));
            }
            const markdown = irDocumentMarkdown(state);
            if (state.source.normalized.toString() !== markdown) throw new Error('Persistent source differs from complete source normalization');
            const complete = window.nativeIRFixture([{ html: root.innerHTML }])[0].expected;
            if (markdown !== complete) throw new Error('Document source mismatch: ' + JSON.stringify({ markdown, complete }));
            documentStates.push({ state, source: state.rawSource.toString(), display: state.display.toString(), selection: JSON.stringify(state.selection) });
            let sourceRanges = 0;
            let displayRanges = 0;
            sourceChanges.iterChanges(() => sourceRanges++);
            displayChanges.iterChanges(() => displayRanges++);
            return { accepted: true, markdown, rawSource: state.rawSource.toString(), sourceChanged: !sourceChanges.empty, displayChanged: !displayChanges.empty,
              hadBefore: Boolean(before), sourceRanges, displayRanges, freshState: state !== before, beforeIsPrevious: before === previous,
              sourceIsBefore: before ? state.rawSource === before.rawSource : undefined,
              displayIsBefore: before ? state.display === before.display : undefined, selection: state.selection, ...work };
          },
          destroy() {
            const destroyed = irDocument;
            destroyed?.destroy();
            irDocument = undefined;
            documentStates = [];
            return destroyed?.read() === undefined;
          }
        };
        let displayCaptureState;
        const sourceVersions = new WeakMap();
        let nextSourceVersion = 1;
        const sourceVersionID = version => {
          if (!version) return undefined;
          if (!sourceVersions.has(version)) sourceVersions.set(version, nextSourceVersion++);
          return sourceVersions.get(version);
        };
        const captureLiveFixture = (input, commit) => {
          const editor = window.vditorEditorFixture;
          const root = editor.element;
          const committed = liveSnapshotDisplay(displayCaptureState.field(liveSnapshot));
          const nodes = () => {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
            const result = [];
            while (walker.nextNode()) result.push(walker.currentNode);
            return result;
          };
          const beforeHTML = root.innerHTML;
          const beforeNodes = nodes();
          const selection = getSelection();
          const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index));
          const selected = () => [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset,
            ...ranges.flatMap(range => [range.startContainer, range.startOffset, range.endContainer, range.endOffset])];
          const beforeSelection = selected();
          const work = { rootClones: 0, rootHTMLReads: 0, modelReads: 0, rawStringifications: 0 };
          const cloneNode = Node.prototype.cloneNode;
          const modelRead = IRDocument.prototype.read;
          const stringify = Text.prototype.toString;
          const rawSources = new WeakSet();
          const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
          const outerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
          Node.prototype.cloneNode = function(deep) {
            if (this === root) work.rootClones++;
            return cloneNode.call(this, deep);
          };
          IRDocument.prototype.read = function() {
            work.modelReads++;
            const update = modelRead.call(this);
            if (update) rawSources.add(update.state.rawSource);
            return update;
          };
          Text.prototype.toString = function() {
            if (rawSources.has(this)) work.rawStringifications++;
            return stringify.call(this);
          };
          for (const [key, descriptor] of [['innerHTML', innerHTML], ['outerHTML', outerHTML]]) {
            Object.defineProperty(Element.prototype, key, { ...descriptor, get() {
              if (this === root) work.rootHTMLReads++;
              return descriptor.get.call(this);
            } });
          }
          let captured;
          try {
            captured = input ? editor.captureInput() : editor.captureDisplay();
            if (commit) displayCaptureState = displayCaptureState.update({ effects: captured.effect,
              annotations: Transaction.addToHistory.of(false) }).state;
          } finally {
            Node.prototype.cloneNode = cloneNode;
            IRDocument.prototype.read = modelRead;
            Text.prototype.toString = stringify;
            Object.defineProperty(Element.prototype, 'innerHTML', innerHTML);
            Object.defineProperty(Element.prototype, 'outerHTML', outerHTML);
          }
          const value = captured.effect.is(setLiveDisplay) ? captured.effect.value : undefined;
          const afterHTML = root.innerHTML;
          const afterNodes = nodes();
          const emptyStylesAfterCapture = root.querySelectorAll('[style=""]').length;
          if (value && (afterHTML !== beforeHTML || beforeNodes.length !== afterNodes.length ||
            beforeNodes.some((node, index) => node !== afterNodes[index]))) throw new Error('Accepted adapter capture changed live DOM');
          if (value && (selection.rangeCount !== ranges.length || ranges.some((range, index) => range !== selection.getRangeAt(index)) ||
            beforeSelection.some((point, index) => point !== selected()[index]))) throw new Error('Accepted adapter capture changed live selection');
          const kind = value?.kind ?? 'fallback';
          const baseMatches = value?.kind === 'patch' ? value.before === committed : undefined;
          const baseLengthMatches = value?.kind === 'patch' ? value.before.length === committed.length : undefined;
          if (value?.kind === 'patch' && !value.displayChanges.apply(value.before).eq(value.snapshot.display)) {
            throw new Error('Adapter display patch did not produce supplied display');
          }
          const actual = value ? { ...value.snapshot.context, html: value.snapshot.display.toString() } : captured.effect.value;
          const markdown = input ? editor.getMarkdown() : undefined;
          if (input && captured.markdown !== markdown) {
            throw new Error('Adapter input differs from complete Markdown getter: ' + JSON.stringify({ actual: captured.markdown, expected: markdown }));
          }
          if (input && captured.source && (!captured.source.document.eq(EditorState.create({ doc: markdown }).doc) ||
            !captured.source.changes.apply(captured.source.before ?? Text.empty).eq(captured.source.document))) {
            throw new Error('Persistent adapter source differs from canonical Markdown');
          }
          const expected = editor.capture();
          const matches = snapshot => snapshot && snapshot.html === expected.html && snapshot.original === expected.original
            && snapshot.baseline === expected.baseline && JSON.stringify(snapshot.selection) === JSON.stringify(expected.selection);
          if (!matches(actual) || JSON.stringify(captured.selection) !== JSON.stringify(expected.selection)) {
            throw new Error('Adapter capture differs from public string capture');
          }
          if (commit && !matches(displayCaptureState.field(liveSnapshot))) {
            throw new Error('Committed adapter snapshot differs from public string capture');
          }
          const displayIsSupplied = commit && value
            ? liveSnapshotDisplay(displayCaptureState.field(liveSnapshot)) === value.snapshot.display : undefined;
          return { kind, baseMatches, baseLengthMatches, displayIsSupplied, markdown, emptyStylesAfterCapture,
            sourceVersion: sourceVersionID(captured.sourceVersion), html: actual.html, selection: captured.selection, ...work };
        };
        const startCaptureFixture = () => {
          displayCaptureState = EditorState.create({ extensions: liveSnapshotHistory });
        };
        window.displayCaptureFixture = {
          start: startCaptureFixture,
          capture(commit = true) { return captureLiveFixture(false, commit); }
        };
        window.inputCaptureFixture = {
          start: startCaptureFixture,
          capture(commit = true) { return captureLiveFixture(true, commit); }
        };

        window.nativeIRFixture = cases => {
          const lute = Lute.New();
          lute.SetAutoSpace(false);
          lute.SetFixTermTypo(false);
          lute.SetFootnotes(true);
          lute.SetSanitize(true);
          lute.SetVditorHTMLBlockPreview(false);
          const complete = lute.VditorIRDOM2Md.bind(lute);
          let fullExports = 0;
          lute.VditorIRDOM2Md = html => { fullExports++; return complete(html); };
          installVditorCompatibility(lute);
          return cases.map(example => {
            const html = example.html ?? lute.Md2VditorIRDOM(example.source);
            const template = document.createElement('template');
            template.innerHTML = html;
            if (example.namespace) {
              const original = template.content.querySelector(example.namespace.selector);
              if (!original) throw new Error('Native IR namespace target was not found');
              const replacement = document.createElementNS(example.namespace.uri, original.tagName);
              for (const attribute of original.attributes) replacement.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
              replacement.append(...original.childNodes);
              original.replaceWith(replacement);
            }
            const before = template.innerHTML;
            const beforeTree = template.content.cloneNode(true);
            const expected = complete(before);
            const projected = projectIRMarkdown(template.content);
            const textBlocks = Array.from(template.content.childNodes, node => node instanceof Element ? projectIRTextBlock(node) : undefined);
            const newline = String.fromCharCode(10);
            const composed = textBlocks.every(block => block !== undefined)
              ? textBlocks.map((block, index) => block + (block.endsWith(newline) || !block && index > 0 ? newline : newline + newline))
                .join('').replace(/^[ \\t\\n]+|[ \\t\\n]+$/g, '').replaceAll(String.fromCharCode(0x200b), '') + newline
              : undefined;
            const unchanged = template.innerHTML === before && template.content.isEqualNode(beforeTree);
            fullExports = 0;
            const actual = lute.VditorIRDOM2Md(html);
            return { html, projected, textBlocks, composed, expected, actual, fullExports, unchanged };
          });
        };
        let stopDispatchProbe;
        window.vendorDispatchProbe = {
          start() {
            stopDispatchProbe?.();
            const engine = window.vditorProbeEngine;
            const root = engine.vditor.ir.element;
            const options = engine.vditor.options;
            const read = IRDocument.prototype.read;
            const input = options.input;
            const hook = options.dispatchIRTransaction;
            const exportMarkdown = engine.vditor.lute.VditorIRDOM2Md;
            const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
            const work = { reads: 0, ordinary: 0, rootReads: 0, exports: 0 };
            const initialPublications = window.vditorInputTransactions.length;
            const calls = [];
            const snapshot = () => ({ ...work, publications: window.vditorInputTransactions.length - initialPublications });
            IRDocument.prototype.read = function() { work.reads++; return read.call(this); };
            Object.defineProperty(Element.prototype, 'innerHTML', { ...innerHTML, get() {
              if (this === root) work.rootReads++;
              return innerHTML.get.call(this);
            } });
            const wrappedInput = input && (body => { work.ordinary++; return input(body); });
            const wrappedHook = hook && (() => {
              const before = snapshot();
              hook();
              const after = snapshot();
              calls.push({ ...Object.fromEntries(Object.keys(before).map(key => [key, after[key] - before[key]])) });
            });
            const wrappedExport = html => { work.exports++; return exportMarkdown.call(engine.vditor.lute, html); };
            options.input = wrappedInput;
            options.dispatchIRTransaction = wrappedHook;
            engine.vditor.lute.VditorIRDOM2Md = wrappedExport;
            window.vendorDispatchProbe.snapshot = () => ({ ...snapshot(), calls: calls.map(call => ({ ...call })) });
            stopDispatchProbe = () => {
              IRDocument.prototype.read = read;
              Object.defineProperty(Element.prototype, 'innerHTML', innerHTML);
              if (options.input === wrappedInput) options.input = input;
              if (options.dispatchIRTransaction === wrappedHook) options.dispatchIRTransaction = hook;
              if (engine.vditor.lute.VditorIRDOM2Md === wrappedExport) engine.vditor.lute.VditorIRDOM2Md = exportMarkdown;
              stopDispatchProbe = undefined;
            };
          },
          snapshot() { throw new Error('Vendor dispatch probe has not started'); },
          stop() {
            const result = window.vendorDispatchProbe.snapshot();
            stopDispatchProbe?.();
            return result;
          }
        };
        window.dispatchVendorInput = () => dispatchIRInput(window.vditorProbeEngine.vditor);
        window.scheduleVendorInput = () => processAfterRender(window.vditorProbeEngine.vditor,
          { enableInput: true, enableAddUndoStack: false, enableHint: false });
        window.mountVditorFixture = async (markdown, renderContext, inputTransactions = false, sharedHistory = false) => {
          stopDispatchProbe?.();
          window.vditorEditorFixture?.destroy();
          window.vditorEditorChanges = [];
          window.vditorInputTransactions = [];
          window.vditorSharedHistoryCalls = { undo: 0, redo: 0 };
          window.vditorTransactionAction = undefined;
          let transactionState = EditorState.create({ extensions: liveSnapshotHistory });
          window.vditorEditorFixture = await mountVditorEditor(document.querySelector('#fixture-editor'), {
            markdown, onChange: value => window.vditorEditorChanges.push(value),
            onTransaction: inputTransactions ? (captured, userEvent) => {
              transactionState = transactionState.update({ effects: captured.effect,
                annotations: Transaction.addToHistory.of(false) }).state;
              const snapshot = transactionState.field(liveSnapshot);
              window.vditorInputTransactions.push({ markdown: captured.markdown, sourceVersion: sourceVersionID(captured.sourceVersion), userEvent,
                html: snapshot.html, selection: snapshot.selection });
              window.vditorTransactionAction?.();
            } : undefined,
            history: sharedHistory ? { undo() { window.vditorSharedHistoryCalls.undo++; },
              redo() { window.vditorSharedHistoryCalls.redo++; } } : undefined,
            renderContext: renderContext ? { vault: 'fixture', uri: 'coral://vault/fixture/Note.md',
              ...(typeof renderContext === 'object' ? renderContext : {}) } : undefined,
          });
        };
        window.mountVditorStructureFixture = async (markdown, renderContext = false) => {
          stopDispatchProbe?.();
          window.vditorEditorFixture?.destroy();
          window.vditorStructureTransactions = [];
          window.vditorStructureClosedGroups = 0;
          window.vditorEditorFixture = await mountVditorEditor(document.querySelector('#fixture-editor'), {
            markdown,
            onStructure: (snapshot, userEvent) => window.vditorStructureTransactions.push({ snapshot, userEvent }),
            closeGroup: () => window.vditorStructureClosedGroups++,
            history: { undo() {}, redo() {} },
            renderContext: renderContext ? { vault: 'fixture', uri: 'coral://vault/fixture/Note.md' } : undefined,
          });
        };

        let outlineEngine;
        let OutlineVditor;
        let outlineCalls = [];
        window.outlineFixture = {
          async mount({ markdown, toc = false, externalToc = false, stripPreviewToc = false }) {
            outlineEngine?.destroy();
            const moduleUrl = '/static/vditor/index.js';
            const { default: Vditor } = await import(moduleUrl);
            OutlineVditor = Vditor;
            outlineEngine = new Vditor(document.querySelector('#fixture-editor'), {
              cdn: '/static/vditor', mode: 'ir', value: markdown, height: 300,
              cache: { enable: false }, toolbar: [], toolbarConfig: { hide: true }, icon: '',
              preview: { delay: 0, actions: [], hljs: { enable: false },
                markdown: { toc, autoSpace: false, fixTermTypo: false },
                render: { media: { enable: false } },
                parse(root) {
                  if (stripPreviewToc) root.querySelectorAll('[data-type="toc-block"]').forEach(block => block.remove());
                  if (!externalToc) return;
                  let block = root.querySelector('.fixture-external-toc');
                  if (!block) {
                    block = document.createElement('div');
                    block.className = 'fixture-external-toc';
                    block.setAttribute('data-type', 'toc-block');
                    root.append(block);
                  }
                } }
            });
            await outlineEngine.ready;
            outlineCalls = [];
            for (const method of ['SpinVditorIRDOM', 'SpinVditorDOM', 'HTML2VditorDOM']) {
              const render = outlineEngine.vditor.lute[method].bind(outlineEngine.vditor.lute);
              outlineEngine.vditor.lute[method] = (html, ...args) => {
                if (html.startsWith('<p>[ToC]</p>')) outlineCalls.push({ method, html });
                return render(html, ...args);
              };
            }
          },
          snapshot() {
            const vditor = outlineEngine.vditor;
            const preview = vditor.preview.element.style.display === 'block';
            const content = preview ? vditor.preview.previewElement : vditor.ir.element;
            return { value: outlineEngine.getValue(),
              headingIds: Array.from(content.children).filter(item => /^H[1-6]$/.test(item.tagName)).map(item => item.id),
              outlineHtml: vditor.outline.element.lastElementChild.innerHTML,
              display: vditor.outline.element.style.display, calls: [...outlineCalls],
              scrollTop: preview ? vditor.preview.element.scrollTop : content.scrollTop };
          },
          resetCalls() { outlineCalls = []; },
          setMarkdown(markdown) { outlineEngine.setValue(markdown, true); },
          insertAtBodyEnd(text) {
            const paragraph = outlineEngine.vditor.ir.element.querySelector('p');
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            range.collapse(false);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            outlineEngine.insertValue(text);
          },
          render() { return outlineEngine.vditor.outline.render(outlineEngine.vditor); },
          renderObserved() {
            const vditor = outlineEngine.vditor;
            const content = vditor.preview.element.style.display === 'block'
              ? vditor.preview.previewElement : vditor.ir.element;
            const selection = getSelection();
            const before = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
            const observer = new MutationObserver(() => {});
            observer.observe(content, { attributes: true, attributeFilter: ['id'], attributeOldValue: true, subtree: true });
            try {
              vditor.outline.render(vditor);
              return {
                headingIds: Array.from(content.children).filter(item => /^H[1-6]$/.test(item.tagName)).map(item => item.id),
                changes: observer.takeRecords().map(record => ({ before: record.oldValue, after: record.target.id })),
                selectionUnchanged: selection.anchorNode === before[0] && selection.anchorOffset === before[1]
                  && selection.focusNode === before[2] && selection.focusOffset === before[3]
              };
            } finally {
              observer.disconnect();
            }
          },
          toggle(show) { outlineEngine.vditor.outline.toggle(outlineEngine.vditor, show, false); },
          showPreview() {
            outlineEngine.vditor.preview.element.style.display = 'block';
            outlineEngine.vditor.preview.render(outlineEngine.vditor);
          },
          renderStatic() {
            const content = document.createElement('div');
            content.innerHTML = '<h1 id="static-alpha">Alpha</h1><h2 id="static-beta">Beta</h2>';
            const target = document.createElement('div');
            const html = OutlineVditor.outlineRender(content, target);
            return { html, targets: Array.from(target.querySelectorAll('[data-target-id]'), item => item.getAttribute('data-target-id')),
              ids: Array.from(content.children, item => item.id) };
          }
        };
        window.vditorLuteFixture = async (source, caret, initialHTML) => {
          const moduleUrl = '/static/vditor/index.js';
          const { default: Vditor } = await import(moduleUrl);
          const host = document.createElement('div');
          document.body.append(host);
          const engine = new Vditor(host, { cdn: '/static/vditor', mode: 'ir', value: '', cache: { enable: false },
            toolbar: [], toolbarConfig: { hide: true }, icon: '',
            preview: { hljs: { enable: false }, markdown: { autoSpace: false, fixTermTypo: false }, render: { media: { enable: false } } } });
          try {
            await engine.ready;
            const lute = engine.vditor.lute;
            installVditorCompatibility(lute);
            let html = initialHTML ?? lute.Md2VditorIRDOM(source);
            const records = [];
            for (let transition = 0; transition < 4; transition++) {
              const template = document.createElement('template');
              template.innerHTML = html;
              if (transition === 0 && caret) {
                const field = template.content.querySelector(caret.selector);
                const text = field.textContent;
                const offset = caret.offset + (text.startsWith(String.fromCharCode(0x200b)) ? 1 : 0);
                field.replaceChildren(document.createTextNode(text.slice(0, offset)), document.createElement('wbr'), document.createTextNode(text.slice(offset)));
                html = template.innerHTML;
              }
              const fields = Array.from(template.content.querySelectorAll('[data-type="code-block-info"], [data-type="link-ref-defs-block"]'), element => {
                let text = '';
                const carets = [];
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
                let node;
                while ((node = walker.nextNode())) {
                  if (node.nodeType === Node.TEXT_NODE) text += node.textContent;
                  else if (node.nodeName === 'WBR') carets.push(text.length);
                }
                const prefix = text.startsWith(String.fromCharCode(0x200b)) ? 1 : 0;
                return { kind: element.dataset.type, text: text.slice(prefix), carets: carets.map(offset => offset - prefix) };
              });
              records.push({ markdown: lute.VditorIRDOM2Md(html), fields,
                images: Array.from(template.content.querySelectorAll('img'), image => ({ source: image.getAttribute('src'), title: image.getAttribute('title') })),
                wiki: Array.from(template.content.querySelectorAll('[data-coral-wiki]'), element => element.textContent),
                tables: Array.from(template.content.querySelectorAll('table'), table => Array.from(table.querySelectorAll('tr'), row => Array.from(row.querySelectorAll('th, td'), cell => { const clone = cell.cloneNode(true); clone.querySelectorAll('.vditor-ir__marker').forEach(marker => { if (!marker.closest('[data-coral-wiki]')) marker.remove(); }); return clone.textContent; }))),
                leakedTokens: /coralcompat[0-9a-f]{32}/.test(html) });
              if (transition < 3) html = lute.SpinVditorIRDOM(html);
            }
            return records;
          } finally { engine.destroy(); host.remove(); }
        };`,
    },
    bundle: true, format: 'esm', write: false, define: { VDITOR_VERSION: JSON.stringify('4.0.1-coral') },
  });
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="editor-style-nonce" content="vditor-test"><title>Coral Vditor editor</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/static/vditor/index.css"></head><body><main><h1>Coral</h1><div id="fixture-editor"></div></main><script type="module" src="/fixture.js"></script></body></html>';
  server = createServer(async (request, response) => {
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'report-sample'; style-src 'self' 'nonce-vditor-test' 'report-sample'; img-src 'self' https: http: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html); return;
    }
    if (path === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8'); response.end(bundle.outputFiles[0].contents); return;
    }
    if (path === '/api/preview') {
      let body = '';
      for await (const part of request) body += part;
      const source = JSON.parse(body).markdown as string;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ html: source.startsWith('![') ? '<p><img src="/fixture-image.svg" alt="Resolved"></p>' : '<p><a href="/fixture-wiki-target">Label</a></p>' })); return;
    }
    if (path === '/fixture-wiki-target') {
      response.setHeader('Content-Type', 'text/html'); response.end('<p>Wiki destination</p>'); return;
    }
    if (path === '/fixture-image.svg') {
      response.setHeader('Content-Type', 'image/svg+xml');
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'); return;
    }
    const asset = resolve(directory, '.' + path.slice('/static'.length));
    if (!['/static/vditor/', '/static/katex/'].some(prefix => path.startsWith(prefix)) || !asset.startsWith(directory + sep)) {
      response.statusCode = 404; response.end(); return;
    }
    try {
      const bytes = await readFile(asset);
      response.setHeader('Content-Type', contentTypes[extname(path)] ?? 'application/octet-stream');
      response.end(bytes);
    } catch { response.statusCode = 404; response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Editor fixture has no TCP port');
  origin = 'http://127.0.0.1:' + address.port;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  const observed: BrowserDiagnostics = { errors: [], external: [], failedAssets: [] };
  diagnostics.set(page, observed);
  page.on('pageerror', error => observed.errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) observed.failedAssets.push(response.status() + ' ' + response.url());
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'data:') return route.continue();
    observed.external.push(url.href);
    return route.abort();
  });
  await page.addInitScript(() => {
    window.vditorPolicyViolations = [];
    window.vditorHtmlExecutions = 0;
    document.addEventListener('securitypolicyviolation', event => {
      window.vditorPolicyViolations.push(event.violatedDirective + ': ' + event.blockedURI + ' at ' + event.sourceFile + ':' + event.lineNumber + ' ' + event.sample);
    });
    const scheduled = new Set<number>();
    const schedule = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof handler !== 'function') return schedule(handler, delay, ...args);
      const stack = new Error().stack ?? '';
      const tracked = stack.includes('/vditor/') || stack.includes('/fixture.js');
      let id: number;
      id = schedule(() => { scheduled.delete(id); handler(...args); }, delay);
      if (tracked) scheduled.add(id);
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = id => { if (id !== undefined) scheduled.delete(id); cancel(id); };
    window.vditorPendingTimeouts = () => scheduled.size;
  });
});

test.afterEach(async ({ page }) => {
  const observed = diagnostics.get(page)!;
  const policies = await page.evaluate(() => window.vditorPolicyViolations ?? []).catch(() => []);
  expect({ ...observed, policies }).toEqual({ errors: [], external: [], failedAssets: [], policies: [] });
});

async function openEditor(page: Page, markdown: string) {
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.mountVditorFixture));
  await page.evaluate(markdown => window.mountVditorFixture(markdown), markdown);
  const editor = page.locator('#fixture-editor .vditor-ir [contenteditable="true"]');
  await expect(editor).toBeVisible();
  await editor.focus();
  return editor;
}

async function enableDispatchProbe(page: Page) {
  await page.route('**/static/vditor/index.js', route => route.fulfill({ contentType: 'text/javascript', body:
    `import Vditor from '/static/vditor/index.js?dispatch-probe-original';
     export default class extends Vditor {
       constructor(...args) { super(...args); window.vditorProbeEngine = this; }
     }` }));
}

async function paragraphInputChecks(page: Page, cases: ParagraphInputCase[]) {
  return page.evaluate(cases => {
    const engine = window.vditorProbeEngine.vditor;
    const root = window.vditorEditorFixture.element;
    const spin = engine.lute.SpinVditorIRDOM;
    const definitionGroups = ['a', 'b'].map(key => {
      const template = document.createElement('template');
      template.innerHTML = engine.lute.Md2VditorIRDOM(`Use [ref][key-${key}] and note[^note-${key}].\n\n[key-${key}]: ${key}.md\n\n[^note-${key}]: Footnote ${key}\n`);
      const definitions = Array.from(template.content.querySelectorAll('[data-type="link-ref-defs-block"], [data-type="footnotes-block"]'));
      if (definitions.length !== 2) throw new Error('Expected real Lute reference and footnote blocks');
      return definitions;
    });
    return cases.map(example => {
      const paragraph = document.createElement('p');
      paragraph.setAttribute('data-block', '0');
      const parts = example.parts ?? [example.text];
      const texts = parts.map(part => document.createTextNode(part));
      paragraph.append(...texts);
      if (example.boundary === 'attribute') paragraph.setAttribute('title', 'retained');
      if (example.boundary === 'missing-block') paragraph.removeAttribute('data-block');
      if (example.boundary === 'wrong-block') paragraph.setAttribute('data-block', '1');
      if (example.boundary === 'namespaced-block') {
        paragraph.removeAttribute('data-block');
        paragraph.setAttributeNS('urn:coral-fixture', 'data-block', '0');
      }
      if (example.boundary === 'inline') {
        const span = document.createElement('span');
        span.append(...paragraph.childNodes);
        paragraph.append(span);
      }
      if (example.boundary === 'comment') paragraph.append(document.createComment('retained'));
      if (example.boundary === 'br') paragraph.append(document.createElement('br'));
      if (example.boundary === 'wbr') paragraph.append(document.createElement('wbr'));
      const before = document.createElement('p'); before.textContent = 'Before';
      const after = document.createElement('p'); after.textContent = 'After';
      const definitions = (example.definitions === 'none' ? [] : definitionGroups.slice(0, example.definitions === 'single' ? 1 : 2).flat())
        .map(node => node.cloneNode(true) as Element);
      const definitionHTML = definitions.map(node => node.outerHTML);
      let block: Element = paragraph;
      if (example.boundary === 'nested') {
        block = document.createElement('blockquote');
        block.setAttribute('data-block', '0');
        block.append(paragraph);
      }
      root.replaceChildren(before, block, after, ...definitions);
      root.focus();
      const range = document.createRange();
      range.setStart(example.boundary === 'root' ? root : example.point.node === undefined ? paragraph : texts[example.point.node], example.point.offset);
      if (example.boundary === 'selection') range.setEnd(texts[0], example.point.offset + 1);
      else range.collapse(true);
      const selection = getSelection()!;
      selection.removeAllRanges(); selection.addRange(range);
      const originalHTML = paragraph.outerHTML;
      const calls: { html: string; output: string; targetIntact: boolean; definitionsAttached: boolean;
        nodes: string[]; childKinds: string[]; markerAttributes: string[][][];
        attributes: string[][]; text: string | null; markerOffsets: number[] }[] = [];
      engine.lute.SpinVditorIRDOM = function(html) {
        const targetIntact = paragraph.isConnected && paragraph.outerHTML === originalHTML;
        const definitionsAttached = definitions.every(node => node.parentNode === root);
        const output = spin.call(this, html);
        const template = document.createElement('template'); template.innerHTML = output;
        const rendered = template.content.firstElementChild;
        const markerOffsets = Array.from(template.content.querySelectorAll('wbr'), marker => {
          const prefix = document.createRange(); prefix.selectNodeContents(marker.parentNode!); prefix.setEndBefore(marker);
          return prefix.toString().length;
        });
        calls.push({ html, output, targetIntact, definitionsAttached,
          nodes: Array.from(template.content.childNodes, node => node.nodeName),
          childKinds: rendered ? Array.from(rendered.childNodes, node => node.nodeName) : [],
          markerAttributes: Array.from(template.content.querySelectorAll('wbr'), marker =>
            Array.from(marker.attributes, attribute => [attribute.name, attribute.value])),
          attributes: rendered ? Array.from(rendered.attributes, attribute => [attribute.name, attribute.value]) : [],
          text: rendered?.textContent ?? null, markerOffsets });
        return output;
      };
      try {
        root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: example.inputType, isComposing: example.composing }));
      } finally { engine.lute.SpinVditorIRDOM = spin; }
      const current = before.nextElementSibling;
      const caret = selection.rangeCount && selection.getRangeAt(0);
      let offset: number | undefined;
      if (caret && current?.contains(caret.startContainer)) {
        const prefix = document.createRange(); prefix.selectNodeContents(current); prefix.setEnd(caret.startContainer, caret.startOffset);
        offset = prefix.toString().length;
      }
      return { label: example.label, calls, text: current?.textContent, offset,
        collapsed: selection.isCollapsed, originalReplaced: !paragraph.isConnected,
        siblingsKept: root.children[0] === before && root.children[2] === after,
        definitionsKept: definitions.every((node, index) => root.children[index + 3] === node && node.outerHTML === definitionHTML[index]),
        markers: root.querySelectorAll('wbr').length };
    });
  }, cases);
}

const value = (page: Page) => page.evaluate(() => window.vditorEditorFixture.getMarkdown());

async function settleChanges(page: Page, markdown: string) {
  await expect.poll(() => page.evaluate(() => window.vditorEditorChanges.at(-1))).toBe(markdown);
}

async function selectText(block: Locator, text: string) {
  await block.evaluate((element, text) => {
    element.closest<HTMLElement>('[contenteditable="true"]')!.focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Node[] = [];
    let content = '';
    let node: Node | null;
    while ((node = walker.nextNode())) {
      nodes.push(node);
      content += node.textContent;
    }
    const start = content.indexOf(text);
    if (start < 0) throw new Error('Editable text was not found: ' + text);
    const range = document.createRange();
    let offset = 0;
    let started = false;
    for (const current of nodes) {
      const length = current.textContent!.length;
      if (!started && start >= offset && start < offset + length) {
        range.setStart(current, start - offset);
        started = true;
      }
      if (started && start + text.length <= offset + length) {
        range.setEnd(current, start + text.length - offset);
        break;
      }
      offset += length;
    }
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, text);
}

async function renderedText(block: Locator) {
  return block.evaluate(element => {
    const clone = element.cloneNode(true) as Element;
    clone.querySelectorAll('.vditor-ir__marker, .vditor-ir__preview').forEach(marker => marker.remove());
    return clone.textContent!.replace(/\u200b/g, '').replace(/\n$/, '');
  });
}

async function replaceText(page: Page, block: Locator, before: string, after: string) {
  await selectText(block, before);
  await page.keyboard.insertText(after);
}

async function appendToBlock(page: Page, block: Locator, text: string) {
  await block.evaluate(element => {
    element.closest<HTMLElement>('[contenteditable="true"]')!.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.insertText(text);
}

function referenceContent(markdown: string) {
  const definitions: { label: string; destination: string; title: string }[] = [];
  const blocks: string[] = [];
  parser.parse(markdown).iterate({
    enter(node) {
      if (node.name === 'LinkReference') {
        const label = node.node.getChild('LinkLabel')!;
        const destination = node.node.getChild('URL')!;
        const title = node.node.getChild('LinkTitle')!;
        definitions.push({
          label: markdown.slice(label.from + 1, label.to - 1),
          destination: markdown.slice(destination.from, destination.to),
          title: markdown.slice(title.from + 1, title.to - 1),
        });
      } else if (node.node.parent?.name === 'Document') {
        blocks.push(markdown.slice(node.from, node.to));
      }
    },
  });
  return { definitions, blocks };
}

async function verifyUndoRedo(page: Page, before: string, after: string) {
  await page.evaluate(() => window.vditorEditorFixture.undo());
  await expect.poll(() => value(page)).toBe(before);
  await page.evaluate(() => window.vditorEditorFixture.redo());
  await expect.poll(() => value(page)).toBe(after);
}

function hardBreaks(markdown: string) {
  let count = 0;
  parser.parse(markdown).iterate({ enter(node) { if (node.name === 'HardBreak') count++; } });
  return count;
}

test('continuous Markdown input creates an editable heading, emphasis and list', async ({ page }, testInfo) => {
  const editor = await openEditor(page, '');
  await page.keyboard.type('# ', { delay: 20 });
  await page.keyboard.insertText('中文标题');
  await expect(editor.locator('h1')).toContainText('中文标题');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('正文 ');
  await page.keyboard.type('**', { delay: 20 });
  await page.keyboard.insertText('重点');
  await page.keyboard.type('**', { delay: 20 });
  await page.keyboard.insertText('继续');
  await expect(editor.locator('strong')).toHaveText('重点');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- ', { delay: 20 });
  await page.keyboard.insertText('First');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Second');
  await expect(editor.locator('ul li')).toHaveCount(2);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('After');
  const expected = '# 中文标题\n\n正文 **重点**继续\n\n- First\n- Second\n\nAfter';
  expect(await value(page)).toBe(expected);
  await settleChanges(page, expected);
  await expect(editor.locator('p').last()).toHaveText('After');
  await expect(editor.locator('strong')).toHaveText('重点');
  await page.screenshot({ path: testInfo.outputPath('vditor-ir-typing.png') });
});

test('a table remains editable while Tab moves to the next real cell', async ({ page }) => {
  const original = '| Name | Value |\n| --- | --- |\n| 中文 | cell |\n';
  const editor = await openEditor(page, original);
  await expect(editor.locator('table tbody td')).toHaveCount(2);
  await editor.locator('tbody td').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.insertText('改');
  const firstEdit = await value(page);
  await page.evaluate(() => window.vditorEditorFixture.undo());
  await expect.poll(() => value(page)).toBe(original);
  await page.evaluate(() => window.vditorEditorFixture.redo());
  await expect.poll(() => value(page)).toBe(firstEdit);
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => {
    const node = getSelection()?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    return element?.closest<HTMLTableCellElement>('td,th')?.cellIndex;
  })).toBe(1);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('cell');
  await page.keyboard.insertText('new');
  await expect(editor.locator('tbody td')).toHaveText(['改中文', 'new']);
  await expect(editor.locator('tbody tr')).toHaveCount(1);
  const edited = await value(page);
  expect(edited).toContain('改中文');
  expect(edited).toContain('new');
  await settleChanges(page, edited);
  await page.evaluate(() => window.vditorEditorFixture.undo());
  await expect.poll(() => value(page)).toBe(firstEdit);
  await expect(editor.locator('tbody td')).toHaveText(['改中文', 'cell']);
  await page.evaluate(() => window.vditorEditorFixture.undo());
  await expect.poll(() => value(page)).toBe(original);
  await page.evaluate(() => window.vditorEditorFixture.redo());
  await expect.poll(() => value(page)).toBe(firstEdit);
  await page.evaluate(() => window.vditorEditorFixture.redo());
  await expect.poll(() => value(page)).toBe(edited);
  await expect(editor.locator('tbody td')).toHaveText(['改中文', 'new']);
});

test('immediate Markdown reads and undo retain the latest input', async ({ page }) => {
  const original = 'Tail marker\n';
  const editor = await openEditor(page, original);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' 新增');
  const edited = 'Tail marker 新增\n';
  expect(await value(page)).toBe(edited);
  await page.evaluate(() => window.vditorEditorFixture.undo());
  await expect.poll(() => value(page)).toBe(original);
  await page.evaluate(() => window.vditorEditorFixture.redo());
  await expect.poll(() => value(page)).toBe(edited);
  await editor.press('ControlOrMeta+z');
  await expect.poll(() => value(page)).toBe(original);
  await editor.press('ControlOrMeta+y');
  await expect.poll(() => value(page)).toBe(edited);
});

test('Chromium composition commits inside emphasis and keeps continuous input', async ({ page, context }) => {
  const editor = await openEditor(page, 'Start **bold** end\n\nStable **other** paragraph.\n');
  await editor.locator('strong').first().click();
  await page.evaluate(() => {
    const text = document.querySelector('#fixture-editor strong')!.firstChild!;
    getSelection()!.collapse(text, 2);
  });
  const session = await context.newCDPSession(page);
  try {
    const beforeFirst = await page.evaluate(() => window.vditorEditorChanges.length);
    await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    await session.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
    expect(await page.evaluate(() => window.vditorEditorChanges.length)).toBe(beforeFirst);
    await session.send('Input.insertText', { text: '中文' });
    await page.keyboard.insertText('继续');
    const beforeSecond = await page.evaluate(() => window.vditorEditorChanges.length);
    await session.send('Input.imeSetComposition', { text: '第', selectionStart: 1, selectionEnd: 1 });
    await session.send('Input.imeSetComposition', { text: '第二次', selectionStart: 3, selectionEnd: 3 });
    expect(await page.evaluate(() => window.vditorEditorChanges.length)).toBe(beforeSecond);
    await session.send('Input.insertText', { text: '第二次' });
    await page.keyboard.insertText('输入');
    const expected = 'Start **bo中文继续第二次输入ld** end\n\nStable **other** paragraph.\n';
    expect(await value(page)).toBe(expected);
    await expect(editor.locator('strong')).toHaveText(['bo中文继续第二次输入ld', 'other']);
    await expect(editor.locator('p').last()).toHaveText('Stable **other** paragraph.');
    await settleChanges(page, expected);
  } finally { await session.detach(); }
});

test('selected text replacement keeps emphasis, undo and composition intact', async ({ page, context }) => {
  const original = 'Start **bold** end\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await replaceText(page, editor.locator('strong'), 'old', '新');
  const replaced = 'Start **b新** end\n\nTail marker\n';
  expect(await value(page)).toBe(replaced);
  await verifyUndoRedo(page, original, replaced);
  await selectText(editor.locator('strong'), 'b新');
  const session = await context.newCDPSession(page);
  try {
    const before = await page.evaluate(() => window.vditorEditorChanges.length);
    await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    await session.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
    expect(await page.evaluate(() => window.vditorEditorChanges.length)).toBe(before);
    await session.send('Input.insertText', { text: '中文' });
    await page.keyboard.insertText('继续');
    const composed = 'Start **中文继续** end\n\nTail marker\n';
    expect(await value(page)).toBe(composed);
    await expect(editor.locator('strong')).toHaveText('中文继续');
    await settleChanges(page, composed);
  } finally { await session.detach(); }
});

test('formatting selected literal HTML keeps text inert through history and reopening', async ({ page }, testInfo) => {
  const literal = '<img src="https://external.invalid/format" onerror="window.vditorHtmlExecutions += 1">';
  const original = 'Before \\' + literal + ' After\n\nTail marker\n';
  for (const command of ['bold', 'italic', 'link', 'code']) {
    await test.step(command, async () => {
      const editor = await openEditor(page, original);
      await selectText(editor.locator('p').filter({ hasText: 'Before' }), literal);
      const before = await editor.evaluate(element => ({ html: element.innerHTML, selected: getSelection()?.toString(),
        anchor: { name: getSelection()?.anchorNode?.parentElement?.outerHTML, offset: getSelection()?.anchorOffset },
        focus: { name: getSelection()?.focusNode?.parentElement?.outerHTML, offset: getSelection()?.focusOffset } }));
      await page.evaluate(command => window.vditorEditorFixture.command(command), command);
      await testInfo.attach(command + '-format.json', { body: JSON.stringify({ before, after: await editor.innerHTML(), markdown: await value(page) }, null, 2), contentType: 'application/json' });
      const edited = await value(page);
      expect(edited).not.toBe(original);
      if (command === 'bold') expect(edited).toContain('**\\' + literal + '**');
      if (command === 'italic') expect(edited).toContain('*\\' + literal + '*');
      const selector = command === 'bold' ? 'strong' : command === 'italic' ? 'em' : command === 'link' ? '[data-type="a"]' : '[data-type="code-block"] pre code';
      await expect.poll(() => renderedText(editor.locator(selector).first())).toBe(literal);
      await expect(editor.locator('img, script, [onerror]')).toHaveCount(0);
      await expect(editor).toContainText('Before');
      await expect(editor).toContainText('After');
      expect(await page.evaluate(() => window.vditorHtmlExecutions)).toBe(0);
      await verifyUndoRedo(page, original, edited);
      await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
      await expect.poll(() => renderedText(editor.locator(selector).first())).toBe(literal);
      await expect(editor.locator('img, script, [onerror]')).toHaveCount(0);
      await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' reopened');
      await expect.poll(() => renderedText(editor.locator(selector).first())).toBe(literal);
      await expect(editor.locator('img, script, [onerror]')).toHaveCount(0);
      expect(await value(page)).toContain('Tail marker reopened');
    });
  }
});

test('snapshots restore backward selections without changing live text nodes, input or undo', async ({ page }, testInfo) => {
  const original = 'Start **bold** end\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' edited');
  const edited = original.replace('Tail marker', 'Tail marker edited');
  await verifyUndoRedo(page, original, edited);
  const result = await editor.evaluate(element => {
    window.vditorNativeInputs = 0;
    element.addEventListener('input', () => window.vditorNativeInputs++);
    const paragraph = element.querySelector('p')!;
    const first = paragraph.firstChild as Text;
    const split = first.splitText(2);
    const last = paragraph.lastChild!;
    const selection = getSelection()!;
    selection.setBaseAndExtent(last, 3, split, 1);
    const selected = selection.toString();
    const nodes = () => Array.from(paragraph.childNodes, node => ({ type: node.nodeType, text: node.textContent }));
    const beforeNodes = nodes();
    const beforeHTML = element.innerHTML;
    const changes = window.vditorEditorChanges.length;
    const snapshot = window.vditorEditorFixture.capture();
    const capturedNodes = nodes();
    const capturedHTML = element.innerHTML;
    selection.removeAllRanges();
    window.vditorEditorFixture.restore(snapshot, true);
    const focusedHTML = element.innerHTML;
    const range = selection.getRangeAt(0);
    const focused = { text: selection.toString(), collapsed: selection.isCollapsed,
      backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
      active: document.activeElement === element };
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    window.vditorEditorFixture.restore(snapshot);
    const keptExternalFocus = document.activeElement === input;
    input.remove();
    return { selected, beforeNodes, capturedNodes, focused, keptExternalFocus, beforeHTML, capturedHTML, focusedHTML, restoredHTML: element.innerHTML, snapshot,
      nativeInputs: window.vditorNativeInputs, changesBefore: changes, changesAfter: window.vditorEditorChanges.length };
  });
  await testInfo.attach('snapshot-state.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  expect(result.capturedNodes).toEqual(result.beforeNodes);
  expect(result.focused).toEqual({ text: result.selected, collapsed: false, backward: true, active: true });
  expect(result.keptExternalFocus).toBe(true);
  expect(result.nativeInputs).toBe(0);
  expect(result.changesAfter).toBe(result.changesBefore);
  expect(await value(page)).toBe(edited);
  await verifyUndoRedo(page, original, edited);
});

test('rich snapshots retain source selections before and after chart, HTML and code blocks', async ({ page }) => {
  const original = '```echarts\n{"title":{"text":"Chart title"},"series":[]}\n```\n\n'
    + '```html source full info\n<div>Code payload</div>\n```\n\n'
    + '<img src="https://external.invalid/snapshot" onerror="window.vditorHtmlExecutions += 1">\n\n'
    + 'After **strong** paragraph\n\nTail marker\n';
  for (const target of [
    { selector: '[data-type="code-block"] pre code', text: 'Chart title' },
    { selector: 'p', text: 'After ' },
  ]) {
    await test.step(target.text, async () => {
      const editor = await openEditor(page, original);
      if (target.selector !== 'p') await editor.locator('pre.vditor-ir__preview').first().click();
      const result = await editor.evaluate((element, target) => {
        const block = Array.from(element.querySelectorAll(target.selector)).find(block => block.textContent!.includes(target.text))!;
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let text: Text | null;
        while ((text = walker.nextNode() as Text | null)) {
          if (text.data.includes(target.text)) break;
        }
        if (!text) throw new Error('Snapshot text was not found');
        const start = text.data.indexOf(target.text);
        const split = text.splitText(start + 2);
        const selection = getSelection()!;
        selection.setBaseAndExtent(split, target.text.length - 2, text, start);
        const selected = selection.toString();
        const liveNodes = Array.from(block.childNodes);
        const snapshot = window.vditorEditorFixture.capture();
        const keptNodes = liveNodes.every((node, index) => block.childNodes[index] === node);
        const changes = window.vditorEditorChanges.length;
        window.vditorEditorFixture.restore(snapshot, true);
        const range = selection.getRangeAt(0);
        return { selected, restored: selection.toString(), keptNodes,
          backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
          changesBefore: changes, changesAfter: window.vditorEditorChanges.length };
      }, target);
      expect(result).toEqual({ selected: target.text, restored: target.text, keptNodes: true,
        backward: true, changesBefore: result.changesBefore, changesAfter: result.changesBefore });
      expect(await value(page)).toBe(original);
      await expect(editor.locator('img, script, [onerror]')).toHaveCount(0);
      await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' edited');
      const edited = original.replace('Tail marker', 'Tail marker edited');
      expect(await value(page)).toBe(edited);
      await verifyUndoRedo(page, original, edited);
      await expect(editor.locator('img, script, [onerror]')).toHaveCount(0);
      expect(await page.evaluate(() => window.vditorHtmlExecutions)).toBe(0);
    });
  }
});

test('opening and replacing Markdown retain exact source without a user edit', async ({ page }) => {
  const original = '\ufeff---\r\ntitle: "中文😀"\r\ncustom: "001"\r\n---\r\n# Title\r\n\r\nLine one  \r\nLine two.\r\n\r\nTail marker';
  await openEditor(page, original);
  expect(await value(page)).toBe(original);
  const replacement = '---\ncustom: keep\n---\n\nA ` spaced ` value and NBSP: left\u00a0right.\n\nTail marker';
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), replacement);
  expect(await value(page)).toBe(replacement);
  await expect(page.locator('#fixture-editor')).not.toContainText('custom: keep');
});

test('body edits preserve frontmatter bytes and replacement clears the previous note history', async ({ page }) => {
  const prefix = '\ufeff---\r\ntitle: "Metadata only"\r\nflag: false\r\nid: "001"\r\n---\r\n';
  const original = prefix + '# Body title\r\n\r\nTail marker';
  const editor = await openEditor(page, original);
  await expect(editor).not.toContainText('Metadata only');
  await expect(editor).not.toContainText('flag: false');
  await expect(editor).not.toContainText('id: "001"');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' appended');
  const appended = original + ' appended';
  expect(await value(page)).toBe(appended);
  expect((await value(page)).slice(0, prefix.length)).toBe(prefix);
  await verifyUndoRedo(page, original, appended);
  const replacement = '---\ncustom: "002"\n---\n\nOther note\n';
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), replacement);
  expect(await value(page)).toBe(replacement);
  await page.evaluate(() => window.vditorEditorFixture.undo());
  expect(await value(page)).toBe(replacement);
  await expect(editor).not.toContainText('custom: "002"');
  await expect(editor).not.toContainText('Tail marker');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' changed');
  await verifyUndoRedo(page, replacement, replacement.replace('Other note', 'Other note changed'));
  await page.evaluate(() => window.vditorEditorFixture.undo());
  await page.evaluate(() => window.vditorEditorFixture.undo());
  expect(await value(page)).toBe(replacement);
});

test('NBSP survives appending and real edits inside prose and inline code', async ({ page }) => {
  const original = 'NBSP: left\u00a0right.\n\nInline `code\u00a0gap`.\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' appended');
  let expected = original.replace('Tail marker', 'Tail marker appended');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('p').filter({ hasText: 'NBSP:' }), 'left', 'edited');
  expected = expected.replace('left', 'edited');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('code').filter({ hasText: 'code\u00a0gap' }), 'gap', 'space');
  expected = expected.replace('gap', 'space');
  expect(await value(page)).toBe(expected);
  await settleChanges(page, expected);
});

test('complete code info survives appending and edits inside the code block', async ({ page }) => {
  const original = '```html source\n<button>Keep payload</button>\n```\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' appended');
  let expected = original.replace('Tail marker', 'Tail marker appended');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('[data-type="code-block-info"]'), 'html source', 'html source edited');
  expected = expected.replace('html source', 'html source edited');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('[data-type="code-block"] pre code').first(), 'Keep payload', 'Changed payload');
  expected = expected.replace('Keep payload', 'Changed payload');
  expect(await value(page)).toBe(expected);
  await settleChanges(page, expected);
});

test('reference titles and unused definitions survive appending and definition edits', async ({ page }) => {
  const original = '[Reference][later]\n\nTail marker\n\n[later]: https://example.test/path "Reference title"\n[unused]: /unused "Keep definition"\n';
  const editor = await openEditor(page, original);
  expect(await value(page)).toBe(original);
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' appended');
  let expected = original.replace('Tail marker', 'Tail marker appended');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('[data-type="link-ref-defs-block"]').filter({ hasText: 'Reference title' }), 'Reference title', 'Edited title');
  expected = expected.replace('Reference title', 'Edited title');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('[data-type="link-ref"]').first(), 'Reference', 'Changed reference');
  expected = expected.replace('[Reference]', '[Changed reference]');
  expect(await value(page)).toBe(expected);
  expect(referenceContent(await value(page))).toEqual({
    definitions: [
      { label: 'later', destination: 'https://example.test/path', title: 'Edited title' },
      { label: 'unused', destination: '/unused', title: 'Keep definition' },
    ],
    blocks: ['[Changed reference][later]', 'Tail marker appended'],
  });
  await settleChanges(page, expected);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), expected);
  await expect(editor.locator('[data-type="link-ref-defs-block"]').filter({ hasText: '[later]' })).toContainText('Edited title');
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' reopened');
  expect(referenceContent(await value(page))).toEqual({
    definitions: [
      { label: 'later', destination: 'https://example.test/path', title: 'Edited title' },
      { label: 'unused', destination: '/unused', title: 'Keep definition' },
    ],
    blocks: ['[Changed reference][later]', 'Tail marker appended reopened'],
  });
});

test('raw HTML stays editable without executing scripts or event handlers', async ({ page }) => {
  const original = '<script>window.vditorHtmlExecutions += 1</script>\n\n<button id="coral-html-event" onclick="window.vditorHtmlExecutions += 1">Run HTML</button>\n\n<svg onload="window.vditorHtmlExecutions += 1"></svg>\n\n<div><img src="https://external.invalid/block" onerror="window.vditorHtmlExecutions += 1"></div>\n\nBefore <img src="https://external.invalid/inline" onerror="window.vditorHtmlExecutions += 1"> After\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await expect(editor).toContainText('Run HTML');
  await expect(editor.locator('script, img, [onclick], [onload], [onerror]')).toHaveCount(0);
  expect(await page.evaluate(() => window.vditorHtmlExecutions)).toBe(0);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' appended');
  const expected = original.replace('Tail marker', 'Tail marker appended');
  expect(await value(page)).toBe(expected);
  await editor.locator('p').filter({ hasText: 'Run HTML' }).click();
  await replaceText(page, editor.locator('p').filter({ hasText: 'Run HTML' }), 'Run HTML', 'Edited HTML');
  expect(await value(page)).toBe(expected.replace('Run HTML', 'Edited HTML'));
  await expect(editor.locator('script, img, [onclick], [onload], [onerror]')).toHaveCount(0);
  expect(await page.evaluate(() => window.vditorHtmlExecutions)).toBe(0);
});

test('math source remains complete through edits without loading a renderer', async ({ page }) => {
  const original = 'Inline $x^2 + y_1$ formula.\n\n$$\n\\frac{a}{b}\n$$\n\nTail marker\n';
  const editor = await openEditor(page, original);
  expect(await value(page)).toBe(original);
  await expect(editor).toContainText('x^2 + y_1');
  await expect(editor).toContainText('\\frac{a}{b}');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' appended');
  let expected = original.replace('Tail marker', 'Tail marker appended');
  expect(await value(page)).toBe(expected);
  await replaceText(page, editor.locator('code[data-type="math-block"]'), '{a}', '{n}');
  expected = expected.replace('\\frac{a}{b}', '\\frac{n}{b}');
  expect(await value(page)).toBe(expected);
  await settleChanges(page, expected);
});

test('image references retain the destination, title and usage through edits', async ({ page }) => {
  const original = '![x][id]\n\nTail marker\n\n[id]: </fixture-image.svg?x=1&amp;y=2> "Image title"\n';
  const editor = await openEditor(page, original);
  expect(await value(page)).toBe(original);
  await expect(editor.locator('img')).toHaveAttribute('src', '/fixture-image.svg?x=1&y=2');
  await expect(editor.locator('img')).toHaveAttribute('title', 'Image title');
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' appended');
  const appended = original.replace('Tail marker', 'Tail marker appended');
  expect(await value(page)).toBe(appended);
  await verifyUndoRedo(page, original, appended);
  await replaceText(page, editor.locator('[data-type="link-ref-defs-block"]'), 'Image title', 'Edited image title');
  const edited = appended.replace('Image title', 'Edited image title');
  expect(await value(page)).toBe(edited);
  await verifyUndoRedo(page, appended, edited);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
  await expect(editor.locator('img')).toHaveAttribute('src', '/fixture-image.svg?x=1&y=2');
  await expect(editor.locator('img')).toHaveAttribute('title', 'Edited image title');
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' reopened');
  expect(referenceContent(await value(page))).toEqual({
    definitions: [{ label: 'id', destination: '</fixture-image.svg?x=1&amp;y=2>', title: 'Edited image title' }],
    blocks: ['![x][id]', 'Tail marker appended reopened'],
  });
});

test('hard breaks remain real line breaks through edits, history and reopening', async ({ page }) => {
  const cases = [
    { source: 'Line one  \nLine two\n\nTail marker\n', selector: 'p', first: 'Line one', before: 'Line two', after: 'Edited line', breaks: 1 },
    { source: 'A\\\n\\\nB\n\nTail marker\n', selector: 'p', first: 'A', before: 'B', after: 'Edited B', breaks: 2 },
    { source: '> A\\\n> B\n\nTail marker\n', selector: 'blockquote p', first: 'A', before: 'B', after: 'Edited B', breaks: 1 },
    { source: '- A\\\n  B\n\nTail marker\n', selector: 'li', first: 'A', before: 'B', after: 'Edited B', breaks: 1 },
  ];
  for (const scenario of cases) {
    await test.step(scenario.source, async () => {
      const editor = await openEditor(page, scenario.source);
      expect(await value(page)).toBe(scenario.source);
      const block = editor.locator(scenario.selector).filter({ hasText: new RegExp('^' + scenario.first) });
      await expect(block.locator('br')).toHaveCount(scenario.breaks);
      await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' appended');
      const appended = await value(page);
      expect(hardBreaks(appended)).toBe(scenario.breaks);
      expect(appended).toContain('Tail marker appended');
      await verifyUndoRedo(page, scenario.source, appended);
      await replaceText(page, block, scenario.before, scenario.after);
      const edited = await value(page);
      expect(edited).toBe(appended.replace(scenario.before, scenario.after));
      expect(hardBreaks(edited)).toBe(scenario.breaks);
      await expect(block.locator('br')).toHaveCount(scenario.breaks);
      await verifyUndoRedo(page, appended, edited);
      await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
      await expect(block.locator('br')).toHaveCount(scenario.breaks);
      await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' reopened');
      expect(hardBreaks(await value(page))).toBe(scenario.breaks);
      expect(await value(page)).toContain('Tail marker appended reopened');
    });
  }
});

test('Shift Enter creates a persistent break and ignores an empty trailing placeholder', async ({ page }, testInfo) => {
  const original = 'A\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await editor.evaluate(element => {
    window.vditorBreakEvents = [];
    const path = (node: Node | null) => {
      const result: number[] = [];
      while (node && node !== element) {
        const parent: ParentNode | null = node.parentNode;
        if (!parent) break;
        result.unshift(Array.from(parent.childNodes).indexOf(node as ChildNode));
        node = parent;
      }
      return result;
    };
    const record = (event: Event) => {
      const selection = getSelection()!;
      window.vditorBreakEvents.push({ type: event.type, inputType: (event as InputEvent).inputType ?? '', html: element.innerHTML,
        anchorPath: path(selection.anchorNode), anchorOffset: selection.anchorOffset,
        focusPath: path(selection.focusNode), focusOffset: selection.focusOffset });
    };
    element.addEventListener('beforeinput', record, true);
    element.addEventListener('input', record, true);
    element.addEventListener('keyup', record, true);
  });
  await editor.locator('p').filter({ hasText: /^A$/ }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Enter');
  expect(await value(page)).not.toMatch(/^A\\(?:\n|$)/);
  expect(hardBreaks(await value(page))).toBe(0);
  await page.keyboard.insertText('B');
  const edited = await value(page);
  await testInfo.attach('line-break-events.json', { body: JSON.stringify({ markdown: edited, events: await page.evaluate(() => window.vditorBreakEvents) }, null, 2), contentType: 'application/json' });
  expect(hardBreaks(edited), JSON.stringify(edited)).toBe(1);
  expect(edited).toContain('A\\\nB');
  await expect(editor.locator('p').filter({ hasText: /^A/ }).locator('br')).toHaveCount(1);
  await verifyUndoRedo(page, original, edited);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
  await expect(editor.locator('p').filter({ hasText: /^A/ }).locator('br')).toHaveCount(1);
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' reopened');
  expect(hardBreaks(await value(page))).toBe(1);
  await page.evaluate(() => window.vditorEditorFixture.setMarkdown(''));
  await page.keyboard.insertText('Empty note still accepts input');
  expect(await value(page)).toBe('Empty note still accepts input');
});

test('Wiki links keep their editable fields and table cell boundaries', async ({ page }, testInfo) => {
  const original = '| Name | Image |\n| --- | --- |\n| [[Target|中文]] | ![image](/fixture-image.svg) |\n\nTail marker\n';
  const editor = await openEditor(page, original);
  expect(await value(page)).toBe(original);
  await expect(editor.locator('tbody td')).toHaveCount(2);
  await expect(editor.locator('[data-coral-wiki]')).toHaveText('[[Target|中文]]');
  await expect(editor.locator('tbody td').last().locator('img')).toHaveAttribute('src', '/fixture-image.svg');
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' appended');
  const appended = await value(page);
  await verifyUndoRedo(page, original, appended);
  await replaceText(page, editor.locator('[data-coral-wiki]'), 'Target', 'Other');
  let edited = await value(page);
  expect(edited.match(/\[\[[^\]\n]*\]\]/g)).toEqual(['[[Other|中文]]']);
  await verifyUndoRedo(page, appended, edited);
  const targetEdit = edited;
  await replaceText(page, editor.locator('[data-coral-wiki]'), '中文', '新标签');
  edited = await value(page);
  expect(edited.match(/\[\[[^\]\n]*\]\]/g)).toEqual(['[[Other|新标签]]']);
  await verifyUndoRedo(page, targetEdit, edited);
  await expect(editor.locator('tbody td')).toHaveCount(2);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
  await expect(editor.locator('tbody td')).toHaveCount(2);
  await expect(editor.locator('tbody td').first()).toHaveText('[[Other|新标签]]');
  await expect(editor.locator('tbody td').last().locator('img')).toHaveAttribute('src', '/fixture-image.svg');
  await appendToBlock(page, editor.locator('tbody td').first(), ' ');
  const afterSpace = await editor.evaluate(element => { const selection = getSelection();
    const node = selection?.anchorNode; const parent = node instanceof Element ? node : node?.parentElement;
    return { html: element.innerHTML, cell: parent?.closest<HTMLTableCellElement>('td')?.cellIndex, offset: selection?.anchorOffset }; });
  await testInfo.attach('wiki-space.json', { body: JSON.stringify(afterSpace, null, 2), contentType: 'application/json' });
  expect(afterSpace.cell).toBe(0);
  await page.keyboard.type('[[New|', { delay: 20 });
  await page.keyboard.insertText('新');
  await page.keyboard.type(']]', { delay: 20 });
  const withNewLink = await value(page);
  await testInfo.attach('wiki-typed.json', { body: JSON.stringify({ markdown: withNewLink, html: await editor.innerHTML() }, null, 2), contentType: 'application/json' });
  expect(withNewLink.match(/\[\[[^\]\n]*\]\]/g)).toEqual(['[[Other|新标签]]', '[[New|新]]']);
  await expect(editor.locator('tbody td')).toHaveCount(2);
  await expect(editor.locator('tbody td').first()).toHaveText('[[Other|新标签]] [[New|新]]');
  await verifyUndoRedo(page, edited, withNewLink);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), withNewLink);
  await expect(editor.locator('tbody td')).toHaveCount(2);
  await expect(editor.locator('tbody td').first()).toHaveText('[[Other|新标签]] [[New|新]]');
  await expect(editor.locator('tbody td').last().locator('img')).toHaveAttribute('src', '/fixture-image.svg');
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' reopened');
  expect((await value(page)).match(/\[\[[^\]\n]*\]\]/g)).toEqual(['[[Other|新标签]]', '[[New|新]]']);
  expect(await value(page)).toContain('Tail marker appended reopened');
});

test('CJK punctuation emphasis keeps its content through table edits and reopening', async ({ page }) => {
  const prose = '这里是**“重点”**内容。 **参考答案：**不能。 这里是*“重点”*内容。';
  const original = '**参考答案：**不能。这里是**“重点”**内容。\n\n| Value |\n| --- |\n| ' + prose + ' |\n\n`这里是**“代码”**内容。`\n\nTail marker\n';
  const editor = await openEditor(page, original);
  const checkMarks = async () => {
    await expect(editor.locator('p').first().locator('strong')).toHaveText(['参考答案：', '“重点”']);
    await expect(editor.locator('td strong')).toHaveText(['“重点”', '参考答案：']);
    await expect(editor.locator('td em')).toHaveText('“重点”');
    await expect(editor.locator('code strong')).toHaveCount(0);
    expect(await editor.innerHTML()).not.toMatch(/coralcompat[0-9a-f]{32}/);
  };
  await checkMarks();
  expect(await value(page)).toBe(original);
  await replaceText(page, editor.locator('td strong').first(), '重点', '新重点🙂');
  const edited = await value(page);
  expect(edited).toContain(prose.replace('重点', '新重点🙂'));
  expect(edited).toContain('`这里是**“代码”**内容。`');
  await verifyUndoRedo(page, original, edited);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
  await expect(editor.locator('td strong')).toHaveText(['“新重点🙂”', '参考答案：']);
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' typed');
  await expect(editor.locator('td strong')).toHaveText(['“新重点🙂”', '参考答案：']);
  await expect(editor.locator('td em')).toHaveText('“重点”');
  expect(await value(page)).toContain('Tail marker typed');
});

test('Wiki preview clicks stay in the editor before and after snapshot restoration', async ({ page }) => {
  const original = '| Wiki |\n| --- |\n| [[Target|Label]] |\n\nTail marker\n';
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.mountVditorFixture));
  await page.evaluate(markdown => window.mountVditorFixture(markdown, true), original);
  const editor = page.locator('#fixture-editor .vditor-ir [contenteditable="true"]');
  const preview = editor.locator('[data-coral-wiki] .vditor-ir__preview a');
  await expect(preview).toHaveAttribute('href', '/fixture-wiki-target');
  await preview.click();
  await expect(page).toHaveURL(origin + '/');
  expect(await value(page)).toBe(original);
  await page.evaluate(() => {
    const snapshot = window.vditorEditorFixture.capture();
    window.vditorEditorFixture.restore(snapshot);
    getSelection()?.removeAllRanges();
  });
  await editor.press('ControlOrMeta+End');
  await expect(preview).toBeVisible();
  await preview.click();
  await expect(page).toHaveURL(origin + '/');
  await replaceText(page, editor.locator('[data-coral-wiki] .vditor-ir__marker'), 'Target', 'Other');
  expect(await value(page)).toContain('[[Other|Label]]');
  await expect(editor.locator('td')).toHaveCount(1);
});

test('rich snapshots keep runtime styles outside content and resolve relative images before loading', async ({ page }) => {
  const original = '- [ ] Pending task\n- [x] Done task\n\nInline $x^2$.\n\n![Relative](assets/pixel.svg)\n\n![Reference][pic]\n\n[pic]: assets/pixel.svg "Title"\n\n![Absolute](/fixture-image.svg)\n\n```html source\n<style style="">literal</style>\n```\n\nTail marker\n';
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.mountVditorFixture));
  await page.evaluate(markdown => window.mountVditorFixture(markdown, true), original);
  const editor = page.locator('#fixture-editor .vditor-ir [contenteditable="true"]');
  await expect(editor.locator('.katex')).toBeVisible();
  await expect(editor.locator('img')).toHaveCount(3);
  for (const image of await editor.locator('img').all()) await expect(image).toHaveAttribute('src', '/fixture-image.svg');
  expect(await value(page)).toBe(original);
  await expect(editor.locator('style')).toHaveCount(0);
  await page.evaluate(() => {
    const fixture = window.vditorEditorFixture;
    for (const element of fixture.element.querySelectorAll<HTMLElement>('input,.vditor-ir__preview')) element.style.cssText = '';
    const style = document.createElement('style');
    style.nonce = document.querySelector<HTMLMetaElement>('meta[name="editor-style-nonce"]')!.content;
    fixture.element.querySelector('.vditor-ir__preview')!.prepend(style);
    const snapshot = fixture.capture();
    const template = document.createElement('template');
    template.innerHTML = snapshot.html;
    if (template.content.querySelector('[style=""],style')) throw new Error('Snapshot retained runtime styles');
    fixture.restore(snapshot);
  });
  await expect(editor.locator('.katex')).toBeVisible();
  for (const image of await editor.locator('img').all()) await expect(image).toHaveAttribute('src', '/fixture-image.svg');
  expect(await value(page)).toBe(original);
  await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' typed');
  expect(await value(page)).toContain('<style style="">literal</style>');
  expect(await value(page)).toContain('![Relative](assets/pixel.svg)');
  expect(await value(page)).toContain('[pic]: assets/pixel.svg "Title"');
  const edited = await value(page);
  await verifyUndoRedo(page, original, edited);
  await page.evaluate(markdown => window.vditorEditorFixture.setMarkdown(markdown), edited);
  await expect(editor.locator('.katex')).toBeVisible();
  for (const image of await editor.locator('img').all()) await expect(image).toHaveAttribute('src', '/fixture-image.svg');
  expect(await value(page)).toBe(edited);
});

test('snapshot capture matches clone normalization for generated Unicode text partitions', async ({ page }) => {
  const editor = await openEditor(page, 'Snapshot host\n');
  const result = await editor.evaluate(element => {
    type Point = { path: number[]; offset: number };
    type Points = { anchor: Point; focus: Point };
    const fixture = window.vditorEditorFixture;
    const selection = getSelection()!;
    const cloneNode = Node.prototype.cloneNode;
    let captures = 0;
    let comparisons = 0;
    const capture = (label: string) => {
      const beforeHTML = element.innerHTML;
      const beforeTree = cloneNode.call(element, true);
      const nodes = () => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_ALL);
        const result: Node[] = [];
        while (walker.nextNode()) result.push(walker.currentNode);
        return result;
      };
      const beforeNodes = nodes();
      const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index));
      const beforeSelection = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset,
        ...ranges.flatMap(range => [range.startContainer, range.startOffset, range.endContainer, range.endOffset])];
      const snapshot = fixture.capture();
      const afterNodes = nodes();
      if (element.innerHTML !== beforeHTML || !element.isEqualNode(beforeTree) || beforeNodes.length !== afterNodes.length ||
          beforeNodes.some((node, index) => node !== afterNodes[index])) throw new Error(`${label}: live DOM changed`);
      if (selection.rangeCount !== ranges.length || ranges.some((range, index) => range !== selection.getRangeAt(index))) {
        throw new Error(`${label}: live ranges changed`);
      }
      const afterSelection = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset,
        ...ranges.flatMap(range => [range.startContainer, range.startOffset, range.endContainer, range.endOffset])];
      if (beforeSelection.some((value, index) => value !== afterSelection[index])) throw new Error(`${label}: live selection changed`);
      captures++;
      return snapshot;
    };
    const check = (label: string, html: string, points?: Points) => {
      const snapshot = capture(label);
      if (JSON.stringify({ html: snapshot.html, selection: snapshot.selection }) !== JSON.stringify({ html, selection: points })) {
        throw new Error(`${label}: literal oracle mismatch ${JSON.stringify(snapshot)}`);
      }
      const target = element.querySelector<HTMLElement>('p')!;
      const previousStyle = target.getAttribute('style');
      target.style.setProperty('--snapshot-probe', '1');
      target.style.removeProperty('--snapshot-probe');
      if (target.getAttribute('style') !== '') throw new Error(`${label}: cleanup trigger missing`);
      try {
        const cleaned = capture(`${label} cleanup`);
        if (JSON.stringify(snapshot) !== JSON.stringify(cleaned)) throw new Error(`${label}: cleanup changed snapshot`);
      } finally {
        if (previousStyle === null) target.removeAttribute('style');
        else target.style.cssText = previousStyle;
      }
      comparisons++;
    };
    const textPoint = (offset: number): Point => ({ path: [0, 0], offset });
    const outside = document.createTextNode('Outside');
    document.body.append(outside);
    try {
      const source = 'A\uD83D\uDE00e\u0301中';
      for (let partition = 0; partition < 32; partition++) {
        const cuts = [0, ...Array.from({ length: 5 }, (_, index) => index + 1).filter(cut => partition & (1 << (cut - 1))), 6];
        for (const includeEmpty of [false, true]) {
          const paragraph = document.createElement('p');
          const segments = cuts.slice(1).map((end, index) => ({ from: cuts[index], node: document.createTextNode(source.slice(cuts[index], end)) }));
          if (includeEmpty) paragraph.append(document.createTextNode(''));
          for (const { node } of segments) {
            paragraph.append(node);
            if (includeEmpty) paragraph.append(document.createTextNode(''));
          }
          element.replaceChildren(paragraph);
          const last = segments[segments.length - 1].node;
          for (const { from, node } of segments) {
            for (let offset = 0; offset <= node.length; offset++) {
              const label = `${partition}/${includeEmpty}/${from}/${offset}`;
              const point = textPoint(from + offset);
              selection.setBaseAndExtent(node, offset, node, offset);
              check(`${label} collapsed`, '<p>A😀é中</p>', { anchor: point, focus: point });
              selection.setBaseAndExtent(node, offset, last, last.length);
              check(`${label} forward`, '<p>A😀é中</p>', { anchor: point, focus: textPoint(6) });
              selection.setBaseAndExtent(last, last.length, node, offset);
              check(`${label} backward`, '<p>A😀é中</p>', { anchor: textPoint(6), focus: point });
            }
          }
        }
      }
      const paragraph = document.createElement('p');
      const a = document.createTextNode('A');
      const b = document.createTextNode('B');
      const emphasis = document.createElement('em');
      emphasis.textContent = 'X';
      paragraph.append(a, b, emphasis);
      element.replaceChildren(paragraph);
      selection.setBaseAndExtent(paragraph, 1, paragraph, 2);
      check('Element endpoints', '<p>AB<em>X</em></p>', { anchor: textPoint(1), focus: { path: [0], offset: 1 } });
      const empty = document.createTextNode('');
      paragraph.replaceChildren(empty, emphasis);
      selection.setBaseAndExtent(empty, 0, empty, 0);
      check('leading empty Text', '<p><em>X</em></p>', { anchor: { path: [0], offset: 0 }, focus: { path: [0], offset: 0 } });
      const bc = document.createTextNode('BC');
      paragraph.replaceChildren(a, empty, bc);
      selection.setBaseAndExtent(empty, 0, empty, 0);
      check('middle empty Text', '<p>ABC</p>', { anchor: textPoint(1), focus: textPoint(1) });
      paragraph.replaceChildren(a, document.createComment('c'), bc);
      selection.setBaseAndExtent(bc, 1, bc, 1);
      check('comment boundary', '<p>A<!--c-->BC</p>', { anchor: { path: [0, 2], offset: 1 }, focus: { path: [0, 2], offset: 1 } });
      paragraph.replaceChildren(document.createTextNode('X'));
      element.prepend(document.createTextNode(''));
      selection.setBaseAndExtent(paragraph.firstChild!, 1, paragraph.firstChild!, 1);
      check('empty ancestor sibling', '<p>X</p>', { anchor: textPoint(1), focus: textPoint(1) });
      selection.removeAllRanges();
      check('no range', '<p>X</p>');
      selection.setBaseAndExtent(paragraph.firstChild!, 0, outside, 1);
      check('outside endpoint', '<p>X</p>');
      selection.setBaseAndExtent(paragraph.firstChild!, 1, paragraph.firstChild!, 1);
      paragraph.style.cssText = '';
      check('existing empty style', '<p>X</p>', { anchor: textPoint(1), focus: textPoint(1) });
      paragraph.removeAttribute('style');
      const preview = document.createElement('div');
      preview.className = 'coral-editor-preview';
      const style = document.createElement('style');
      style.nonce = document.querySelector<HTMLMetaElement>('meta[name="editor-style-nonce"]')!.content;
      preview.append(style);
      element.append(preview);
      check('runtime preview style', '<p>X</p><div class="coral-editor-preview"></div>', { anchor: textPoint(1), focus: textPoint(1) });
      return { captures, comparisons };
    } finally {
      outside.remove();
    }
  });
  expect(result.comparisons).toBeGreaterThan(1_000);
  expect(result.captures).toBe(result.comparisons * 2);
});

test('direct Lute conversion keeps complete fields and caret offsets through three spins', async ({ page }) => {
  await openEditor(page, 'Probe host\n');
  const code = '[data-type="code-block-info"]';
  const references = '[data-type="link-ref-defs-block"]';
  const cases = [
    {
      source: '~~~html source &amp; literal\nx\n~~~\n', selector: code, offset: 7,
      fields: [{ kind: 'code-block-info', text: 'html source &amp; literal', carets: [7] }], images: [],
    },
    {
      source: '> ```python\tfull info\n> x\n> ```\n', selector: code, offset: 8,
      fields: [{ kind: 'code-block-info', text: 'python\tfull info', carets: [8] }], images: [],
    },
    {
      source: '[中文标签]\n\n[中文标签]: <https://example.test/中文> "Line one\nline two"\n', selector: references, offset: 12,
      fields: [{ kind: 'link-ref-defs-block', text: '[中文标签]: <https://example.test/中文> "Line one\nline two"\n', carets: [12] }], images: [],
    },
    {
      source: '![image][id]\n\n[id]: </fixture-image.svg?x=1&amp;y=2> \'Title with "quotes"\'\n', selector: references, offset: 14,
      fields: [{ kind: 'link-ref-defs-block', text: '[id]: </fixture-image.svg?x=1&amp;y=2> \'Title with "quotes"\'\n', carets: [14] }],
      images: [{ source: '/fixture-image.svg?x=1&y=2', title: 'Title with "quotes"' }],
    },
    {
      source: 'Note[^n].\n\n[^n]: /url "Footnote title"\n', selector: undefined, offset: 0,
      fields: [], images: [],
    },
    {
      source: '```coralcompatdeadbeefc0 user text\nx\n```\n\n[x]: https://coral.invalid/coralcompatold/r/0 "User title"\n', selector: code, offset: 3,
      fields: [
        { kind: 'code-block-info', text: 'coralcompatdeadbeefc0 user text', carets: [3] },
        { kind: 'link-ref-defs-block', text: '[x]: https://coral.invalid/coralcompatold/r/0 "User title"\n', carets: [] },
      ], images: [],
    },
  ];
  for (const scenario of cases) {
    await test.step(scenario.source, async () => {
      const snapshots = await page.evaluate(({ source, selector, offset }) =>
        window.vditorLuteFixture(source, selector ? { selector, offset } : undefined), scenario);
      expect(snapshots).toHaveLength(4);
      for (const snapshot of snapshots) {
        expect(snapshot.markdown).toBe(scenario.source);
        expect(snapshot.fields).toEqual(scenario.fields);
        expect(snapshot.images).toEqual(scenario.images);
        expect(snapshot.leakedTokens).toBe(false);
      }
    });
  }
});

test('dense protected fields retain Wiki labels, pipes, breaks, code info and references', async ({ page }) => {
  await openEditor(page, 'Probe host\n');
  const indexes = Array.from({ length: 24 }, (_, index) => index);
  const prose = indexes.map(index => '[[Target' + index + '|Label' + index + ']] and pipe\\|' + index + '\\\nBreak' + index).join('\n\n');
  const table = '| Wiki | Pipe |\n| --- | --- |\n' + indexes.map(index => '| [[Table' + index + '|Cell' + index + ']] | a' + index + '\\|b' + index + ' |').join('\n');
  const code = indexes.map(index => '```lang' + index + ' full info\nPayload' + index + '\n```').join('\n\n');
  const definitions = indexes.map(index => '[ref' + index + ']: /target' + index + ' "Title ' + index + '"\n').join('');
  const source = prose + '\n\n' + table + '\n\n' + code + '\n\n' + definitions;
  const snapshots = await page.evaluate(source => window.vditorLuteFixture(source), source);
  expect(snapshots).toHaveLength(4);
  for (const snapshot of snapshots) {
    expect(snapshot.leakedTokens).toBe(false);
    expect(snapshot.wiki).toEqual([
      ...indexes.map(index => '[[Target' + index + '|Label' + index + ']]'),
      ...indexes.map(index => '[[Table' + index + '|Cell' + index + ']]'),
    ]);
    expect(snapshot.tables).toEqual([[['Wiki', 'Pipe'], ...indexes.map(index => ['[[Table' + index + '|Cell' + index + ']]', 'a' + index + '|b' + index])]]);
    expect(hardBreaks(snapshot.markdown)).toBe(24);
    for (const index of indexes) expect(snapshot.markdown).toContain('pipe\\|' + index + '\\\nBreak' + index);
    expect(snapshot.fields.filter(field => field.kind === 'code-block-info').map(field => field.text))
      .toEqual(indexes.map(index => 'lang' + index + ' full info'));
    expect(snapshot.fields.filter(field => field.kind === 'link-ref-defs-block').map(field => field.text).join('')).toBe(definitions);
    expect(referenceContent(snapshot.markdown).definitions).toEqual(referenceContent(source).definitions);
    expect(snapshot.images).toEqual([]);
  }
});

test('code info round trips Unicode, punctuation, whitespace and backslashes through edits and history', async ({ page }) => {
  const cases = ['html source 参数😀 --strict', 'js title="a:b" path=C:\\notes', 'plain café +,-_=', 'rust braces={x}  two spaces'];
  for (const info of cases) {
    await test.step(info, async () => {
      const original = '```' + info + '\nKeep payload\n```\n\nTail marker\n';
      const editor = await openEditor(page, original);
      expect(await value(page)).toBe(original);
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.insertText(' appended');
      const appended = original.replace('Tail marker', 'Tail marker appended');
      expect(await value(page)).toBe(appended);
      await verifyUndoRedo(page, original, appended);
      await replaceText(page, editor.locator('[data-type="code-block-info"]'), info, info + ' edited');
      const edited = appended.replace(info, info + ' edited');
      expect(await value(page)).toBe(edited);
      await verifyUndoRedo(page, appended, edited);
      await page.evaluate(() => {
        window.vditorCopiedText = [];
        document.execCommand = command => {
          if (command === 'copy') {
            const textarea = document.activeElement as HTMLTextAreaElement;
            window.vditorCopiedText.push(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd));
          }
          return true;
        };
      });
      await editor.locator('pre.vditor-ir__preview').hover();
      await editor.locator('.vditor-copy__button').click();
      expect(await page.evaluate(() => window.vditorCopiedText)).toEqual(['Keep payload']);
    });
  }
});

test('reference titles round trip Unicode, punctuation, spaces and escapes through edits and history', async ({ page }) => {
  const cases = ['中文 😀 title', 'punctuation : / ? = &', 'two  spaces', 'backslash \\\\ and \\"quote\\"'];
  for (const title of cases) {
    await test.step(title, async () => {
      const original = '[Label][ref]\n\nTail marker\n\n[ref]: /target "' + title + '"\n[unused]: /spare "Keep"\n';
      const editor = await openEditor(page, original);
      expect(await value(page)).toBe(original);
      await appendToBlock(page, editor.locator('p').filter({ hasText: 'Tail marker' }), ' appended');
      const appended = original.replace('Tail marker', 'Tail marker appended');
      expect(await value(page)).toBe(appended);
      await verifyUndoRedo(page, original, appended);
      const reference = editor.locator('[data-type="link-ref-defs-block"]').filter({ hasText: '[ref]:' });
      await expect(reference).toHaveCount(1);
      await replaceText(page, reference, title, title + ' edited');
      const edited = appended.replace(title, title + ' edited');
      expect(await value(page)).toBe(edited);
      await verifyUndoRedo(page, appended, edited);
    });
  }
});

for (const modifier of ['Control', 'Meta'] as const) for (const digit of ['7', '8', '9']) {
  test(`delivered ${modifier}+Alt+${digit} preserves adapter IR input at generated Unicode selections with shared history`, async ({ page }) => {
    await enableDispatchProbe(page);
    const text = 'Alpha 中文😀 e\u0301 tail';
    const original = '---\nfixture: shortcut\n---\nOpening paragraph\n\n' + text + '\n';
    const editor = await openEditor(page, original);
    for (const point of [
      { name: 'end', anchor: text.length, focus: text.length },
      { name: 'forward', anchor: 6, focus: 10 },
      { name: 'backward', anchor: 10, focus: 6 },
    ]) {
      await page.evaluate(markdown => window.mountVditorFixture(markdown, undefined, false, true), original);
      const state = await editor.evaluate((root, { text, point, modifier, digit }) => {
        const paragraph = Array.from(root.querySelectorAll('p')).find(node => node.textContent === text)!;
        (root as HTMLElement).focus();
        getSelection()!.setBaseAndExtent(paragraph.firstChild!, point.anchor, paragraph.firstChild!, point.focus);
        const before = window.vditorEditorFixture.capture();
        const event = new KeyboardEvent('keydown', { key: digit, code: 'Digit' + digit, bubbles: true, cancelable: true,
          ctrlKey: modifier === 'Control', metaKey: modifier === 'Meta', altKey: true });
        root.dispatchEvent(event);
        return { before, after: window.vditorEditorFixture.capture(),
          mode: window.vditorProbeEngine.vditor.currentMode, nativeHistory: window.vditorProbeEngine.vditor.options.nativeHistory,
          markdown: window.vditorEditorFixture.getMarkdown(),
          delivered: event.target === root, selected: getSelection()!.toString(), focused: document.activeElement === root };
      }, { text, point, modifier, digit });
      expect(state.delivered, point.name).toBe(true);
      expect(state.mode, point.name).toBe('ir');
      expect(state.nativeHistory, point.name).toBe(false);
      await expect(editor).toBeVisible();
      expect(state.before.selection, point.name).toBeDefined();
      expect(state.after, point.name).toEqual(state.before);
      expect(state.markdown, point.name).toBe(original);
      expect(state.focused, point.name).toBe(true);
      const start = Math.min(point.anchor, point.focus);
      const end = Math.max(point.anchor, point.focus);
      expect(state.selected, point.name).toBe(text.slice(start, end));
      await page.keyboard.insertText('X');
      const editedText = text.slice(0, start) + 'X' + text.slice(end);
      await expect.poll(() => value(page), { message: point.name }).toBe(original.replace(text, editedText));
      await expect(editor.locator('p').filter({ hasText: 'Alpha' })).toHaveText(editedText);
    }
  });
}

test('unsupported raw editor modes reject before mounting and preserve active adapter input', async ({ page }) => {
  const original = 'Opening paragraph\n\nTail marker 中文😀\n';
  const editor = await openEditor(page, original);
  await editor.press('ControlOrMeta+End');
  const checks = await page.evaluate(async () => {
    const moduleUrl = '/static/vditor/index.js';
    const { default: Vditor } = await import(moduleUrl);
    const adapter = window.vditorEditorFixture;
    const root = adapter.element;
    const before = adapter.capture();
    const cases = [];
    for (const mode of ['sv', 'wysiwyg', 'unknown']) {
      const host = document.createElement('div');
      const retained = document.createElement('strong'); retained.textContent = 'Keep';
      host.append('External host ', retained);
      document.body.append(host);
      const originalHTML = host.outerHTML;
      const engine = new Vditor(host, { cdn: '/static/vditor', mode, cache: { enable: false }, toolbar: [], icon: '' });
      try {
        let error: string | undefined;
        try { await engine.ready; }
        catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
        cases.push({ mode, error, unchanged: host.outerHTML === originalHTML && host.lastElementChild === retained,
          connected: host.isConnected, editable: host.querySelectorAll('[contenteditable], textarea').length });
      } finally { engine.destroy(); host.remove(); }
    }
    return { cases, before, after: adapter.capture(), markdown: adapter.getMarkdown(),
      sameRoot: adapter.element === root && root.isConnected, focused: document.activeElement === root };
  });
  expect(checks.cases).toEqual(['sv', 'wysiwyg', 'unknown'].map(mode => ({ mode,
    error: 'Coral supports only IR editing mode', unchanged: true, connected: true, editable: 0 })));
  expect(checks.before.selection).toBeDefined();
  expect(checks.after).toEqual(checks.before);
  expect(checks.markdown).toBe(original);
  expect(checks.sameRoot).toBe(true);
  expect(checks.focused).toBe(true);
  await expect(editor).toBeVisible();
  await page.keyboard.insertText(' continued');
  await expect.poll(() => value(page)).toBe(original.replace('Tail marker 中文😀', 'Tail marker 中文😀 continued'));
  await expect(editor.locator('p').filter({ hasText: 'Tail marker' })).toHaveText('Tail marker 中文😀 continued');
});

test('IR lifecycle mounts one surface clears empty setValue and cancels pending input on destroy', async ({ page }) => {
  await enableDispatchProbe(page);
  const editor = await openEditor(page, 'Tail marker\n');
  const host = page.locator('#fixture-editor');
  await expect(host.locator('[contenteditable="true"]')).toHaveCount(1);
  await expect(host.locator('.vditor-ir [contenteditable="true"]')).toHaveCount(1);
  await expect(host.locator('.vditor-sv, .vditor-wysiwyg, textarea')).toHaveCount(0);
  expect(await page.evaluate(() => {
    const engine = window.vditorProbeEngine.vditor;
    return { mode: engine.currentMode, source: Object.hasOwn(engine, 'sv'), rich: Object.hasOwn(engine, 'wysiwyg') };
  })).toEqual({ mode: 'ir', source: false, rich: false });
  for (let repeat = 0; repeat < 2; repeat++) {
    await page.evaluate(() => window.vditorEditorFixture.setMarkdown(''));
    expect(await value(page)).toBe('');
    await expect(editor).toBeVisible();
    await expect(host.locator('[contenteditable="true"]')).toHaveCount(1);
  }
  await editor.focus();
  await page.keyboard.insertText('Restored 中文😀');
  await expect.poll(() => value(page)).toBe('Restored 中文😀');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' pending');
  const lifecycle = await page.evaluate(() => {
    const pending = window.vditorPendingTimeouts();
    const changes = window.vditorEditorChanges.length;
    window.vditorEditorFixture.destroy();
    return { pending, remaining: window.vditorPendingTimeouts(), changes };
  });
  expect(lifecycle.pending).toBeGreaterThan(0);
  expect(lifecycle.remaining).toBe(0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator('#fixture-editor [contenteditable]')).toHaveCount(0);
  expect(await page.evaluate(() => window.vditorEditorChanges.length)).toBe(lifecycle.changes);
  expect(await page.evaluate(() => window.vditorPendingTimeouts())).toBe(0);
  await page.evaluate(() => window.mountVditorFixture('Reopened\n'));
  await expect(editor).toBeVisible();
  await expect(host.locator('[contenteditable="true"]')).toHaveCount(1);
  await expect(host.locator('.vditor-sv, .vditor-wysiwyg, textarea')).toHaveCount(0);
  expect(await value(page)).toBe('Reopened\n');
});

test('Tab from the final table cell adds an editable row that survives undo and reopening', async ({ page }) => {
  const original = '| Name | Value |\n| --- | --- |\n| 中文🙂 | |\n\nTail marker\n';
  const editor = await openEditor(page, original);
  await editor.locator('tbody td').last().click();
  await page.keyboard.insertText('新值');
  await expect(editor.locator('tbody td')).toHaveText(['中文🙂', '新值']);
  const typed = await value(page);
  await verifyUndoRedo(page, original, typed);
  await page.keyboard.press('Tab');
  await expect(editor.locator('table tr')).toHaveCount(3);
  expect(await page.evaluate(() => {
    const node = getSelection()?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    const cell = element?.closest<HTMLTableCellElement>('td,th');
    return cell && { row: (cell.parentElement as HTMLTableRowElement).rowIndex, column: cell.cellIndex };
  })).toEqual({ row: 2, column: 0 });
  const added = await value(page);
  const rows = added.split('\n').filter(line => /^\|/.test(line)).filter((_line, index) => index !== 1)
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
  expect(rows).toEqual([['Name', 'Value'], ['中文🙂', '新值'], ['', '']]);
  await settleChanges(page, added);
  await verifyUndoRedo(page, typed, added);
  await expect(editor.locator('table tr')).toHaveCount(3);
  await page.evaluate(markdown => window.mountVditorFixture(markdown), added);
  await expect(editor.locator('table tr')).toHaveCount(3);
  expect(await value(page)).toBe(added);
  await editor.locator('tbody tr').last().locator('td').first().click();
  await page.keyboard.insertText('新行');
  await expect(editor.locator('tbody tr').last().locator('td')).toHaveText(['新行', '']);
  expect(await value(page)).toContain('新行');
});

test.describe('outline consumers', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(origin);
    await page.waitForFunction(() => Boolean(window.outlineFixture));
  });

  for (const heading of ['Repeated', '重复标题', 'Emoji 😀']) {
    test(`hidden outline omits unused conversion and preserves heading IDs for ir ${heading}`, async ({ page }) => {
      const markdown = `# ${heading}\n\nBody\n\n# ${heading}\n\nTail\n\n## Final\n`;
      await page.evaluate(options => window.outlineFixture.mount(options), { markdown });
      const initial = await page.evaluate(() => window.outlineFixture.snapshot());
      expect(initial.headingIds).toHaveLength(3);
      expect(new Set(initial.headingIds).size).toBe(3);
      expect(initial.headingIds.map(id => id.slice(id.lastIndexOf('_') + 1))).toEqual(['0', '2', '4']);
      expect(initial.display).toBe('none');
      const body = page.locator('.vditor-ir p').filter({ hasText: /^Body$/ });
      await body.click();
      await page.keyboard.press('End');
      await page.keyboard.insertText('!');
      await expect.poll(async () => (await page.evaluate(() => window.outlineFixture.snapshot())).value).toContain('Body!');
      const edited = await page.evaluate(() => window.outlineFixture.snapshot());
      expect(edited.headingIds).toEqual(initial.headingIds);
      expect(edited.calls).toEqual([]);
      expect(await page.evaluate(() => window.outlineFixture.render())).toBe('');
      await page.evaluate(value => window.outlineFixture.setMarkdown(value), 'Intro\n\n' + markdown);
      const moved = await page.evaluate(() => window.outlineFixture.snapshot());
      expect(moved.headingIds.map(id => id.slice(id.lastIndexOf('_') + 1))).toEqual(['1', '3', '5']);
      expect(new Set(moved.headingIds).size).toBe(3);
      expect(moved.calls).toEqual([]);
      expect(await page.evaluate(() => window.outlineFixture.render())).toBe('');
      expect((await page.evaluate(() => window.outlineFixture.snapshot())).headingIds).toEqual(moved.headingIds);
    });
  }

  for (const heading of ['Repeated', '重复标题', 'Emoji 😀_suffix']) {
    test(`outline ID writes are idempotent across heading edits and index changes for ${heading}`, async ({ page }) => {
      const markdown = Array.from({ length: 6 }, (_, index) => {
        const marker = '#'.repeat(index + 1);
        return `${marker} ${heading}\n\nBody ${index + 1}\n\n${marker} ${heading}\n\nTail ${index + 1}\n`;
      }).join('\n');
      await page.evaluate(options => window.outlineFixture.mount(options), { markdown });
      const initial = await page.evaluate(() => window.outlineFixture.snapshot());
      const initialIndices = ['0', '2', '4', '6', '8', '10', '12', '14', '16', '18', '20', '22'];
      expect(initial.headingIds.map(id => id.slice(id.lastIndexOf('_') + 1))).toEqual(initialIndices);
      expect(new Set(initial.headingIds).size).toBe(12);
      for (let repeat = 0; repeat < 3; repeat++) {
        const rendered = await page.evaluate(() => window.outlineFixture.renderObserved());
        expect(rendered.headingIds).toEqual(initial.headingIds);
        expect(rendered.changes).toEqual([]);
        expect(rendered.selectionUnchanged).toBe(true);
      }

      await page.locator('.vditor-ir [contenteditable="true"] > h1').first().click();
      await page.keyboard.press('End');
      await page.keyboard.insertText(' edited');
      const editedMarkdown = markdown.replace(`${heading}\n`, `${heading} edited\n`);
      await expect.poll(async () => (await page.evaluate(() => window.outlineFixture.snapshot())).value).toBe(editedMarkdown);
      const edited = await page.evaluate(() => window.outlineFixture.renderObserved());
      expect(edited.headingIds.map(id => id.slice(id.lastIndexOf('_') + 1))).toEqual(initialIndices);
      expect(new Set(edited.headingIds).size).toBe(12);
      expect(edited.changes).toEqual([]);
      expect(edited.selectionUnchanged).toBe(true);

      await page.evaluate(() => window.outlineFixture.toggle(true));
      const outline = page.locator('.vditor-outline');
      await expect(outline).toContainText(`${heading} edited`);
      expect(await outline.locator('[data-target-id]').evaluateAll(items => items.map(item => item.getAttribute('data-target-id')))).toEqual(edited.headingIds);
      const visible = await page.evaluate(() => window.outlineFixture.renderObserved());
      expect(visible.changes).toEqual([]);
      expect(visible.selectionUnchanged).toBe(true);

      await page.locator('.vditor-ir [contenteditable="true"]').evaluate(root => {
        const paragraph = document.createElement('p');
        paragraph.setAttribute('data-block', '0');
        paragraph.textContent = 'Intro';
        root.prepend(paragraph);
      });
      const moved = await page.evaluate(() => window.outlineFixture.renderObserved());
      expect(moved.headingIds.map(id => id.slice(id.lastIndexOf('_') + 1))).toEqual(['1', '3', '5', '7', '9', '11', '13', '15', '17', '19', '21', '23']);
      expect(new Set(moved.headingIds).size).toBe(12);
      expect(moved.changes).toHaveLength(12);
      expect(moved.changes.every(change => change.before !== change.after)).toBe(true);
      expect(moved.selectionUnchanged).toBe(true);
      expect((await page.evaluate(() => window.outlineFixture.renderObserved())).changes).toEqual([]);

      await page.locator('.vditor-ir [contenteditable="true"]').evaluate(root => root.firstElementChild!.remove());
      const restored = await page.evaluate(() => window.outlineFixture.renderObserved());
      expect(restored.headingIds).toEqual(edited.headingIds);
      expect(restored.changes).toHaveLength(12);
      expect(restored.changes.every(change => change.before !== change.after)).toBe(true);
      expect(restored.selectionUnchanged).toBe(true);
      expect((await page.evaluate(() => window.outlineFixture.renderObserved())).changes).toEqual([]);

      await page.evaluate(() => window.outlineFixture.showPreview());
      await expect(page.locator('.vditor-preview h1').first()).toHaveText(`${heading} edited`);
      const preview = await page.evaluate(() => window.outlineFixture.renderObserved());
      expect(preview.headingIds).toHaveLength(12);
      expect(new Set(preview.headingIds).size).toBe(12);
      expect(preview.changes).toEqual([]);
      expect(preview.selectionUnchanged).toBe(true);
    });
  }

  test('showing a hidden outline rebuilds current headings and keeps navigation', async ({ page }) => {
    await page.evaluate(() => window.outlineFixture.mount({ markdown: '# Old\n\nBody\n\n## Old child\n' }));
    await page.evaluate(() => window.outlineFixture.toggle(true));
    const outline = page.locator('.vditor-outline');
    await expect(outline).toBeVisible();
    await expect(outline.locator('[data-target-id]')).toHaveCount(2);
    await page.evaluate(() => window.outlineFixture.toggle(false));
    const markdown = '# New\n\n' + 'Long body.\n\n'.repeat(30) + '## New child\n';
    await page.evaluate(value => window.outlineFixture.setMarkdown(value), markdown);
    expect(await page.evaluate(() => window.outlineFixture.render())).toBe('');
    await page.evaluate(() => window.outlineFixture.toggle(true));
    await expect(outline).toContainText('New child');
    await expect(outline).not.toContainText('Old');
    await outline.locator('[data-target-id]').last().click();
    await expect.poll(async () => (await page.evaluate(() => window.outlineFixture.snapshot())).scrollTop).toBeGreaterThan(0);
    expect((await page.evaluate(() => window.outlineFixture.snapshot())).value).toBe(markdown);
  });

  test('a hidden outline still updates editable ToC blocks and restores an empty ToC', async ({ page }) => {
    const markdown = '[ToC]\n\n# First\n\n' + 'Body\n\n'.repeat(30) + '## Second\n';
    await page.evaluate(options => window.outlineFixture.mount(options), { markdown, toc: true });
    const toc = page.locator('.vditor-ir [data-type="toc-block"]');
    await expect(toc.locator('[data-target-id]')).toHaveCount(2);
    expect((await page.evaluate(() => window.outlineFixture.snapshot())).display).toBe('none');
    await page.locator('.vditor-ir h2').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' edited');
    await expect(toc).toContainText('Second edited');
    const linked = await toc.locator('[data-target-id]').evaluateAll(items => items.map(item => Boolean(document.getElementById(item.getAttribute('data-target-id')!))));
    expect(linked).toEqual([true, true]);
    expect((await page.evaluate(() => window.outlineFixture.snapshot())).calls.some(call => call.method === 'SpinVditorIRDOM')).toBe(true);
    expect(await page.evaluate(() => window.outlineFixture.render())).toContain('data-target-id');
    await page.evaluate(() => window.outlineFixture.setMarkdown('[ToC]\n\nBody\n'));
    await page.locator('.vditor-ir p').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('!');
    await expect(toc).toHaveText('[ToC]');
    await page.evaluate(() => window.outlineFixture.setMarkdown('# Remaining\n\nBody\n'));
    await expect(toc).toHaveCount(0);
    await page.evaluate(() => window.outlineFixture.resetCalls());
    expect(await page.evaluate(() => window.outlineFixture.render())).toBe('');
    expect((await page.evaluate(() => window.outlineFixture.snapshot())).calls).toEqual([]);
  });

  for (const externalToc of [false, true]) {
    test(`preview ToC stays current ${externalToc ? 'outside' : 'inside'} the preview content root`, async ({ page }) => {
      const markdown = (externalToc ? '' : '[ToC]\n\n') + '# Preview first\n\nBody\n\n## Preview second\n';
      await page.evaluate(options => window.outlineFixture.mount(options), { markdown, toc: true, externalToc });
      await page.evaluate(() => window.outlineFixture.showPreview());
      const toc = page.locator('.vditor-preview [data-type="toc-block"]');
      await expect(toc.locator('[data-target-id]')).toHaveCount(2);
      await expect(toc).toContainText('Preview second');
      const snapshot = await page.evaluate(() => window.outlineFixture.snapshot());
      expect(snapshot.display).toBe('none');
      expect(snapshot.calls.some(call => call.method === 'HTML2VditorDOM')).toBe(true);
      expect(await toc.locator('[data-target-id]').evaluateAll(items => items.map(item => Boolean(document.querySelector('.vditor-preview .vditor-reset')?.querySelector('[id="' + item.getAttribute('data-target-id') + '"]'))))).toEqual([true, true]);
      if (externalToc) {
        await expect(page.locator('.vditor-preview .vditor-reset [data-type="toc-block"]')).toHaveCount(0);
        await expect(page.locator('.fixture-external-toc')).toHaveCount(1);
      }
    });
  }

  test('live ToC remains a consumer when the preview hook removes its ToC', async ({ page }) => {
    await page.evaluate(() => window.outlineFixture.mount({ markdown: '[ToC]\n\n# Heading\n\nBody\n', toc: true, stripPreviewToc: true }));
    const liveToc = page.locator('.vditor-ir [data-type="toc-block"]');
    await expect(liveToc.locator('[data-target-id]')).toHaveCount(1);
    await page.evaluate(() => window.outlineFixture.showPreview());
    await expect(page.locator('.vditor-preview h1')).toHaveText('Heading');
    await expect(page.locator('.vditor-preview [data-type="toc-block"]')).toHaveCount(0);
    await page.evaluate(() => window.outlineFixture.insertAtBodyEnd('!'));
    await expect.poll(async () => (await page.evaluate(() => window.outlineFixture.snapshot())).value).toContain('Body!');
    await expect(liveToc.locator('[data-target-id]')).toHaveCount(1);
    await expect(liveToc).toContainText('Heading');
  });

  test('the standalone outline API still renders without an editor outline consumer', async ({ page }) => {
    await page.evaluate(() => window.outlineFixture.mount({ markdown: 'Body\n' }));
    const result = await page.evaluate(() => window.outlineFixture.renderStatic());
    expect(result.ids).toEqual(['static-alpha', 'static-beta']);
    expect(result.targets).toEqual(['static-alpha', 'static-beta']);
    expect(result.html).toContain('Alpha');
    expect(result.html).toContain('Beta');
  });

});

for (const opening of ['[', '&#91;', '&#x5b;', '&lbrack;']) {
  test(`generated Wiki opening ${opening} keeps source through repeated real Lute conversions`, async ({ page }) => {
    await openEditor(page, 'Probe host\n');
    const boundaries = ['', '<wbr>', '<!-- keep -->', '<span></span>', '<span><wbr></span>'];
    const labels = ['Target', 'Target|Label', '目标|中文🙂'];
    for (const boundary of boundaries) for (const label of labels) {
      const html = `<p data-block="0">Before ${opening}${boundary}[${label}]] after.</p>`;
      const expected = `Before [[${label}]] after.\n`;
      const snapshots = await page.evaluate(html => window.vditorLuteFixture('', undefined, html), html);
      expect(snapshots).toHaveLength(4);
      for (const [index, snapshot] of snapshots.entries()) {
        expect(snapshot.markdown, html).toBe(expected);
        expect(snapshot.leakedTokens, html).toBe(false);
        expect(snapshot.fields, html).toEqual([]);
        if (index > 0) expect(snapshot.wiki, html).toEqual([`[[${label}]]`]);
      }
    }
  });
}

test('compatibility absence checks keep CJK, code info, references and NBSP independent of Wiki syntax', async ({ page }) => {
  await openEditor(page, 'Probe host\n');
  const cases = Array.from({ length: 16 }, (_, index) => ({
    source: `Plain ${index} left\u00a0right and [ordinary link](https://example.test/${index}).\n\n`
      + `前**（中文${index}）**后 and \`code\u00a0gap\`.\n\n`
      + `\`\`\`lang${index} complete info 参数🙂\nx\n\`\`\`\n\n`
      + `[Reference][ref${index}]\n\n[ref${index}]: /target${index} "Title ${index}"\n`,
    fields: [
      { kind: 'code-block-info', text: `lang${index} complete info 参数🙂`, carets: [] },
      { kind: 'link-ref-defs-block', text: `[ref${index}]: /target${index} "Title ${index}"\n`, carets: [] },
    ],
  }));
  for (const example of cases) {
    const snapshots = await page.evaluate(source => window.vditorLuteFixture(source), example.source);
    for (const snapshot of snapshots) {
      expect(snapshot.markdown).toBe(example.source);
      expect(snapshot.fields).toEqual(example.fields);
      expect(snapshot.wiki).toEqual([]);
      expect(snapshot.leakedTokens).toBe(false);
    }
  }
});

test('Wiki wrappers and artificial preview spans retain established Lute conversion', async ({ page }) => {
  await openEditor(page, 'Probe host\n');
  const cases = [
    { html: '<p><span data-coral-wiki=""><code class="vditor-ir__marker">[[Target|Label]]</code></span></p>',
      expected: '[[Target|Label]]\n', wiki: ['[[Target|Label]]'] },
    { html: '<p><span data-coral-wiki=""><code class="vditor-ir__marker">broken text</code></span></p>',
      expected: 'broken text\n', wiki: [] },
  ];
  for (const example of cases) {
    const snapshots = await page.evaluate(html => window.vditorLuteFixture('', undefined, html), example.html);
    for (const [index, snapshot] of snapshots.entries()) {
      expect(snapshot.markdown).toBe(example.expected);
      expect(snapshot.leakedTokens).toBe(false);
      if (index > 0) expect(snapshot.wiki).toEqual(example.wiki);
    }
  }
  const preview = (content: string) => `<p>Before [<span class="vditor-ir__preview">${content}</span>[Target]] after.</p>`;
  const [first, second] = await page.evaluate(async ({ first, second }) => [
    await window.vditorLuteFixture('', undefined, first),
    await window.vditorLuteFixture('', undefined, second),
  ], { first: preview('unrelated preview A'), second: preview('<wbr><!-- note -->different preview B') });
  for (const [snapshots, expected] of [
    [first, 'Before [unrelated preview A[Target]] after.\n'],
    [second, 'Before [ note different preview B[Target]] after.\n'],
  ] as const) {
    for (const snapshot of snapshots) {
      expect(snapshot.markdown).toBe(expected);
      expect(snapshot.wiki).toEqual([]);
      expect(snapshot.leakedTokens).toBe(false);
    }
  }
});

test('native IR projection matches complete Lute for generated text and inline trees without changing its input', async ({ page }) => {
  await openEditor(page, 'Projection host\n');
  const cases: { html?: string; source?: string }[] = [
    { source: '' }, { source: 'Plain 中文😀 e\u0301 text.' },
    { source: 'A **formatted** paragraph with *emphasis*, ~~strike~~ and [a link](https://example.org). 中文😀' },
    { source: '## Heading **strong** *em* `x` [link](https://example.com/)' },
  ];
  const values = ['word', ' leading', 'trailing ', ' both ', '\u00a0gap\u00a0', '', '\n', '\n\n', '中文😀e\u0301'];
  for (const kind of ['strong', 'em', 's', 'code', 'a']) {
    for (const tag of ['strong', 'em', 's', 'del', 'code', 'span']) {
      for (const first of values) for (const last of values) {
        cases.push({ html: '<p>Before</p><p><span data-type="' + kind + '"><' + tag + '>' + first
          + '<span>middle</span>' + last + '</' + tag + '></span></p><p>After</p>' });
      }
    }
  }
  for (const html of [
    '<p></p>', '<p> </p>', '<p>\n</p>', '<p>\n\n</p>', '<p> leading</p>', '<p>trailing </p>',
    '<p> <wbr> text</p>', '<p> <wbr data-v-caret> text</p>', '<p> \n<wbr>\n </p>',
    '<p><span data-type="strong"><strong><wbr> leading </strong></span></p>',
    '<p><span data-type="strong"><strong> leading <wbr></strong></span></p>',
    '<p><span data-type="strong"><strong><wbr data-v-caret> leading </strong></span></p>',
  ]) {
    for (const neighbors of [[html, '<p>After</p>'], ['<p>Before</p>', html, '<p>After</p>'], ['<p>Before</p>', html]]) {
      cases.push({ html: neighbors.join('') });
    }
  }
  let whitespace = [''];
  for (let length = 0; length <= 3; length++) {
    for (const text of whitespace) {
      cases.push(...[
        '<p>' + text + '</p>',
        '<p>before</p><p>' + text + '</p><p>after</p>',
        '<p><span data-type="strong"><strong>' + text + '</strong></span></p>',
        '<h2 data-marker="#"><span data-type="heading-marker">## </span>' + text + '</h2>',
        '<p>a' + text + 'b</p>',
      ].map(html => ({ html })));
    }
    whitespace = whitespace.flatMap(prefix => [' ', '\n', '\u00a0', '\u2028'].map(value => prefix + value));
  }
  cases.push({ html: '<p>a' + ' '.repeat(4000) + 'b</p>' });
  const results = await page.evaluate(cases => window.nativeIRFixture(cases), cases);
  expect(results).toHaveLength(cases.length);
  for (const result of results) {
    expect(result.projected, result.html).toBeDefined();
    expect(result.projected, result.html).toBe(result.expected);
    expect(result.actual, result.html).toBe(result.expected);
    expect(result.fullExports, result.html).toBe(0);
    expect(result.unchanged, result.html).toBe(true);
  }
});

test('raw text block contributions compose like complete Lute with one document trim', async ({ page }) => {
  await openEditor(page, 'Projection host\n');
  const cases: (NativeIRCase & { raw?: string[] })[] = [
    { html: '', raw: [] },
    { html: '<p></p><p> </p><p>\n</p>', raw: ['', '', '\n'] },
    { html: '<p> leading</p><p>trailing </p>', raw: [' leading', 'trailing '] },
    { html: '<p>Before</p><p> leading</p><p>trailing </p><p>After</p>', raw: ['Before', ' leading', 'trailing ', 'After'] },
    { html: '<p>first\nlast\n</p><p>After</p>', raw: ['first\nlast\n', 'After'] },
    { html: '<p><span data-type="strong"><strong> leading </strong></span></p>', raw: ['\u200b leading \u200b'] },
    { html: '<h2 data-marker="#"><span data-type="heading-marker">## </span></h2>', raw: ['## '] },
    { html: '<h6 data-marker="#"><wbr>\u200b<span data-type="heading-marker">###### </span> Heading </h6>', raw: ['######  Heading '] },
    { html: '<p>left<wbr>right</p><p>中文<wbr data-v-caret>😀e\u0301</p>', raw: ['leftright', '中文😀e\u0301'] },
  ];
  const values = ['', ' leading', 'trailing ', '中文😀e\u0301', '\u00a0edge\u00a0', '\n'];
  const inline = [
    (value: string) => value,
    ...['strong', 'em', 's', 'code', 'a'].map(kind => (value: string) => '<span data-type="' + kind + '"><span>' + value + '</span></span>'),
    (value: string) => '<span data-type="strong"><strong>' + value + '</strong></span>',
    (value: string) => '<span data-type="em"><em>' + value + '</em></span>',
  ];
  const contexts = [
    ['', '<p>After</p>'], ['<p>Before</p>', '<p>After</p>'], ['<p>Before</p>', ''],
    ['<p></p><p>Before</p><p></p>', '<p></p><p>After</p><p></p>'],
  ];
  for (const level of [0, 1, 2, 3, 4, 5, 6]) for (const value of values) for (const wrap of inline) {
    const body = wrap(value);
    const block = level === 0 ? '<p>' + body + '</p>'
      : '<h' + level + ' data-marker="#"><span data-type="heading-marker">' + '#'.repeat(level) + ' </span>' + body + '</h' + level + '>';
    for (const [before, after] of contexts) cases.push({ html: before + block + after });
  }
  for (const source of [
    'Plain 中文😀 e\u0301 text.',
    'A **formatted** paragraph with *emphasis*, ~~strike~~ and [a link](https://example.org). 中文😀',
    '## Heading **strong** *em* `x` [link](https://example.com/)',
  ]) {
    cases.push({ source }, { source: 'Before\n\n' + source + '\n\nAfter\n' });
  }
  const results = await page.evaluate(cases => window.nativeIRFixture(cases), cases);
  expect(results).toHaveLength(cases.length);
  for (const [index, result] of results.entries()) {
    expect(result.textBlocks, result.html).not.toContain(undefined);
    if (cases[index].raw) expect(result.textBlocks, result.html).toEqual(cases[index].raw);
    expect(result.composed, result.html).toBe(result.expected);
    expect(result.projected, result.html).toBe(result.expected);
    expect(result.actual, result.html).toBe(result.expected);
    expect(result.fullExports, result.html).toBe(0);
    expect(result.unchanged, result.html).toBe(true);
  }
});

function generatedIRBoundaryCases(): NativeIRBoundaryCase[] {
  const cases: NativeIRBoundaryCase[] = [];
  const surround = (body: string) => '<p>Before</p>' + body + '<p>After</p>';
  const classTokens = [
    'vditor-ir__node', 'vditor-ir__node--expand', 'vditor-ir__marker', 'vditor-ir__marker--bi',
    'vditor-ir__marker--bracket', 'vditor-ir__marker--paren', 'vditor-ir__marker--link',
    'vditor-ir__marker--title', 'vditor-ir__marker--heading', 'vditor-ir__marker--pre', 'vditor-ir__link',
  ];
  const classSpaces = [
    '\t', '\n', '\v', '\f', '\r', ' ', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004',
    '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff',
  ];
  const allowedClasses = ['', ...classTokens, classTokens[0] + ' ' + classTokens[0], ...classSpaces.map(space => space.repeat(3)),
    ...classSpaces.map(space => space + classTokens.join(space) + space)];
  const refusedClasses = ['other', 'vditor-ir__preview', 'vditor-ir__node--expanded', 'vditor-ir__marker--',
    'vditor-ir__nodevditor-ir__link', 'vditor-ir__node other vditor-ir__link'];
  for (const separator of ['\u0085', '\u180e', '\u200b', '\u2060', '\u001c', '\u001f']) {
    refusedClasses.push(separator, separator + classTokens[0], classTokens[0] + separator,
      classTokens[0] + separator + classTokens[1]);
  }
  const classWrappers = [
    (attributes: string) => '<p ' + attributes + '>Body 中文😀</p>',
    (attributes: string) => '<p><span data-type="strong" ' + attributes + '><strong>Body 中文😀</strong></span></p>',
    (attributes: string) => '<h2 data-marker="#" ' + attributes + '><span data-type="heading-marker">## </span>Body 中文😀</h2>',
  ];
  for (const [supported, values] of [[true, allowedClasses], [false, refusedClasses]] as const) {
    for (const value of values) for (const wrap of classWrappers) {
      cases.push({ group: 'attributes', supported, html: surround(wrap('class="' + value + '"')) });
    }
  }
  const table = (attributes: string) => '<table ' + attributes + '><thead><tr><th>Header</th></tr></thead>'
    + '<tbody><tr><td>Cell</td></tr></tbody></table>';
  const attributeLayouts = [
    { attributes: ['data-block="0"', 'class="vditor-ir__node"', 'data-newline="1"'], wrap: classWrappers[0] },
    { attributes: ['class="vditor-ir__node"', 'data-newline="1"', 'data-type="strong"'],
      wrap: (attributes: string) => '<p><span ' + attributes + '><strong>Body</strong></span></p>' },
    { attributes: ['id="heading"', 'data-block="0"', 'data-marker="#"', 'class="vditor-ir__node"'],
      wrap: (attributes: string) => '<h2 ' + attributes + '><span data-type="heading-marker">## </span>Heading</h2>' },
    { attributes: ['data-block="0"', 'data-type="table"'], wrap: table },
  ];
  for (const { attributes, wrap } of attributeLayouts) {
    for (let offset = 0; offset < attributes.length; offset++) {
      const ordered = [...attributes.slice(offset), ...attributes.slice(0, offset)];
      cases.push({ group: 'attributes', supported: true, html: surround(wrap(ordered.join(' '))) });
      for (let position = 0; position <= ordered.length; position++) {
        const invalid = [...ordered.slice(0, position), 'title="unexpected"', ...ordered.slice(position)];
        cases.push({ group: 'attributes', supported: false, html: surround(wrap(invalid.join(' '))) });
      }
    }
  }
  for (const attributes of ['id="paragraph"', 'data-block="1"', 'data-newline="0"', 'data-type="heading-marker"']) {
    cases.push({ group: 'attributes', supported: false, html: surround(classWrappers[0](attributes)) });
  }
  for (const attributes of ['', 'data-block="0"', 'data-type="table"']) {
    cases.push({ group: 'attributes', supported: true, html: surround(table(attributes)) });
  }
  for (const attributes of ['class=""', 'data-block="1"', 'data-type="other"', 'data-newline="1"']) {
    cases.push({ group: 'attributes', supported: false, html: surround(table(attributes)) });
  }
  const markerAttributes = ['', 'data-v-caret', 'data-v-=""', 'DATA-V-CARET="one"',
    'title="unused" data-v-caret="one" class="other"', 'data-v-first="one" data-other="unused" data-v-last="two"',
    'data-other="unused" data-v-last=""'];
  const textPairs = [['', 'Alpha'], ['Alpha', ''], ['Alpha', 'Beta'], ['', ''],
    ['\u200b', '\u200bAlpha'], ['left ', ' right'], ['中文', '😀e\u0301']];
  for (const attributes of markerAttributes) for (const [left, right] of textPairs) {
    const body = left + '<wbr ' + attributes + '>' + right;
    for (const block of ['<p>' + body + '</p>', '<p><span data-type="strong"><strong>' + body + '</strong></span></p>']) {
      cases.push({ group: 'children', supported: true, html: surround(block) });
    }
  }
  for (const body of ['left\t<wbr>\nright', 'left\t<wbr><wbr>\nright', 'left\t\u200b<wbr>\u200b\nright',
    'left  <wbr>  \nright', '<wbr>Alpha<wbr><wbr>Beta<wbr>']) {
    cases.push({ group: 'children', supported: true, html: surround('<p>' + body + '</p>') });
  }
  for (const body of ['left\t<wbr data-v-caret>\nright', 'Alpha<!-- retained -->Beta',
    ...['data-other="keep"', 'class="other"', 'title="keep"', 'data-v=""', 'data-x-v-caret=""']
      .map(attributes => 'Alpha<wbr ' + attributes + '>Beta')]) {
    cases.push({ group: 'children', supported: false, html: surround('<p>' + body + '</p>') });
  }
  const namespaceTargets = [
    { html: '<p>Body</p>', selector: 'p:nth-of-type(2)', supported: false },
    { html: '<p><span data-type="strong"><strong>Body</strong></span></p>', selector: 'span', supported: false },
    { html: '<p><span data-type="strong"><strong>Body</strong></span></p>', selector: 'strong', supported: false },
    { html: '<h2 data-marker="#"><span data-type="heading-marker">## </span>Heading</h2>', selector: 'h2', supported: false },
    { html: '<h2 data-marker="#"><span data-type="heading-marker">## </span>Heading</h2>', selector: 'h2 > span', supported: false },
    ...['table', 'thead', 'tbody', 'tr', 'th', 'td'].map(selector => ({ html: table(''), selector, supported: false })),
    { html: '<p>Alpha<wbr>Beta</p>', selector: 'wbr', supported: true },
    { html: '<p>Alpha<wbr title="unused" data-v-caret>Beta</p>', selector: 'wbr', supported: true },
    { html: '<p>Alpha<wbr data-other="keep">Beta</p>', selector: 'wbr', supported: false },
    { html: table('').replace('Cell', 'Alpha<wbr>Beta'), selector: 'wbr', supported: false },
  ];
  for (const uri of ['http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML', 'urn:coral-fixture']) {
    for (const target of namespaceTargets) {
      cases.push({ group: 'namespace', supported: target.supported, html: surround(target.html),
        namespace: { selector: target.selector, uri },
        expectedProjection: target.supported ? 'Before\n\nAlphaBeta\n\nAfter\n' : undefined });
    }
  }
  return cases;
}

for (const group of ['attributes', 'children', 'namespace'] as const) {
  test(`generated IR ${group === 'namespace' ? 'synthetic namespace' : group} boundaries preserve exact projection, refusal and DOM`, async ({ page }) => {
    await openEditor(page, 'Projection host\n');
    const cases = generatedIRBoundaryCases().filter(example => example.group === group);
    const results = await page.evaluate(cases => window.nativeIRFixture(cases), cases);
    expect(results).toHaveLength(cases.length);
    for (const [index, result] of results.entries()) {
      const example = cases[index];
      const label = JSON.stringify(example);
      if (example.supported) {
        const expected = example.namespace ? example.expectedProjection : result.expected;
        expect(expected, label).toBeDefined();
        expect(result.projected, label).toBe(expected);
      } else {
        expect(result.projected, label).toBeUndefined();
        expect(result.textBlocks, label).toContain(undefined);
        expect(result.composed, label).toBeUndefined();
      }
      if (!example.namespace) {
        expect(result.actual, label).toBe(result.expected);
        expect(result.fullExports, label).toBe(example.supported ? 0 : 1);
      }
      expect(result.unchanged, label).toBe(true);
    }
  });
}

test('unsupported IR retains complete conversion and known formatting-space boundaries', async ({ page }) => {
  await openEditor(page, 'Projection host\n');
  const cases = [
    ...['Setext\n===', '> Quote', '- First\n- Second', '|**A**|B|\n|-|-|\n|one|two|',
      '```rust\nlet x=1;\n```', 'Foot[^x]\n\n[^x]: definition', '[[Target|Label]]', 'line one  \nline two'].map(source => ({ source })),
    ...['<p>Before<br>After</p>', '<p data-render="2">Hidden</p>', '<p title="unexpected">Titled</p>',
      '<p><span class="katex">Math</span></p>', '<p>    code</p>', '<p>‸    code</p>', '<p>  <wbr>  code</p>',
      '<p>&#13;return</p>', '<p><span data-type="strong" data-render="2">Hidden</span></p>',
      '<h2 data-marker="#"><span data-type="heading-marker"># </span>Wrong level</h2>'].map(html => ({ html })),
  ];
  const results = await page.evaluate(cases => window.nativeIRFixture(cases), cases);
  for (const result of results) {
    expect(result.projected, result.html).toBeUndefined();
    expect(result.textBlocks, result.html).toContain(undefined);
    expect(result.composed, result.html).toBeUndefined();
    expect(result.fullExports, result.html).toBe(1);
    expect(result.unchanged, result.html).toBe(true);
  }
  const [spaces] = await page.evaluate(() => window.nativeIRFixture([
    { html: '<p><span data-type="strong"><strong> leading </strong></span></p>' },
  ]));
  expect(spaces.projected).toBe(' leading \n');
  expect(spaces.actual).toBe(' leading \n');
});

test('generated plain tables keep complete-document Lute spacing and Unicode widths without full export', async ({ page }) => {
  await openEditor(page, 'Projection host\n');
  const values = ['Alpha', '中文', '😀', 'e\u0301', 'left\u00a0right', 'a\u200bb', '', 'x y'];
  const contexts = [
    ['', ''], ['<p>Before</p>', '<p>After</p>'], ['<p></p>', '<p></p>'],
    ['<p>before\n</p>', '<p>\nnext</p>'],
    ['<h2 data-marker="#"><span data-type="heading-marker">## </span>Heading</h2>', '<p>After</p>'],
  ];
  const cases: { html: string }[] = [];
  for (const columns of [1, 2, 3]) for (const bodyRows of [0, 1, 3]) for (let index = 0; index < values.length; index++) {
    const rows = Array.from({ length: bodyRows + 1 }, (_, row) => Array.from({ length: columns }, (_, col) => values[(index + row + col) % values.length]));
    const table = '<table data-block="0" data-type="table"><thead><tr>'
      + rows[0].map(value => '<th>' + value + '</th>').join('') + '</tr></thead><tbody>'
      + rows.slice(1).map(row => '<tr>' + row.map(value => '<td>' + value + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
    for (const [before, after] of contexts) cases.push({ html: before + table + after });
    cases.push({ html: table + table });
  }
  for (const cell of ['a<wbr>b', 'a<wbr data-v-caret> <wbr data-v-caret>b', 'a<wbr> <wbr>b']) {
    cases.push({ html: '<p>Before</p><table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>' + cell + '</td></tr></tbody></table><p>After</p>' });
  }
  const results = await page.evaluate(cases => window.nativeIRFixture(cases), cases);
  expect(results).toHaveLength(cases.length);
  for (const result of results) {
    expect(result.projected, result.html).toBeDefined();
    expect(result.textBlocks, result.html).toContain(undefined);
    expect(result.composed, result.html).toBeUndefined();
    expect(result.projected, result.html).toBe(result.expected);
    expect(result.actual, result.html).toBe(result.expected);
    expect(result.fullExports, result.html).toBe(0);
    expect(result.unchanged, result.html).toBe(true);
  }
});

test('table structure and rich cells keep complete conversion', async ({ page }) => {
  await openEditor(page, 'Projection host\n');
  const table = '<table data-block="0" data-type="table"><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>中文</td><td>cell</td></tr></tbody></table>';
  const cases = [
    table.replace('<table ', '<table title="other" '),
    table.replace('data-type="table"', 'data-type="other"'),
    table.replace('<thead>', '<thead title="other">'),
    table.replace('<tbody>', '<tbody class="other">'),
    table.replace('<tr>', '<tr hidden>'),
    table.replace('<th>', '<th colspan="2">'),
    table.replace('<td>', '<td align="center">'),
    table.replace('<td>中文', '<td><span data-type="strong"><strong>**中文**</strong></span>'),
    table.replace('<td>中文', '<td>中<!--comment-->文'),
    table.replace('<td>中文', '<td>中<br>文'),
    table.replace('<td>cell</td>', ''),
    table.replace('<td>cell</td>', '<td>cell</td><td>extra</td>'),
    table.replace('<th>Name</th><th>Value</th>', ''),
    table.replace('<thead>', '<caption>caption</caption><thead>'),
    table.replace('<td>中文', '<td>[[Target]]'),
    table.replace('<td>中文', '<td> leading'),
    table.replace('<td>中文', '<td>pipe|value'),
  ].map(html => ({ html: '<p>Before</p>' + html + '<p>After</p>' }));
  const results = await page.evaluate(cases => window.nativeIRFixture(cases), cases);
  for (const result of results) {
    expect(result.projected, result.html).toBeUndefined();
    expect(result.fullExports, result.html).toBe(1);
    expect(result.unchanged, result.html).toBe(true);
  }
});

test('empty-record model reads avoid full unit scans', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const results = await editor.evaluate(root => {
    const fixture = window.irDocumentFixture;
    const selection = getSelection()!;
    const results: { blocks: number; point: string; clones: number; actual: DocumentCheck }[] = [];
    for (const blocks of [16, 128]) {
      root.innerHTML = Array.from({ length: blocks }, (_, index) => `<p>Block ${index} 😀</p>`).join('');
      selection.removeAllRanges();
      fixture.start();
      if (!fixture.read().accepted) throw new Error('Initial document read was refused');
      const first = root.firstChild!.firstChild!;
      const last = root.lastChild!.firstChild!;
      for (const { point, select, clones } of [
        { point: 'last block', select: () => selection.setBaseAndExtent(last, 2, last, 2), clones: 1 },
        { point: 'first to last', select: () => selection.setBaseAndExtent(first, 1, last, 3), clones: 2 },
        { point: 'last to first', select: () => selection.setBaseAndExtent(last, 3, first, 1), clones: 2 },
        { point: 'root boundary', select: () => selection.setBaseAndExtent(root, blocks, root, 0), clones: 0 },
        { point: 'no selection', select: () => selection.removeAllRanges(), clones: 0 },
      ]) {
        select();
        results.push({ blocks, point, clones, actual: fixture.read(true) });
      }
      fixture.destroy();
    }
    return results;
  });
  for (const { blocks, point, clones, actual } of results) {
    expect(actual, `${blocks} blocks, ${point}`).toMatchObject({
      accepted: true, hadBefore: true, sourceChanged: false, displayChanged: false,
      freshState: true, beforeIsPrevious: true, sourceIsBefore: true, displayIsBefore: true,
      sourceRanges: 0, displayRanges: 0, rootClones: 0, rootHTMLReads: 0, rootChildReads: 0,
      blockClones: clones, unitListReads: 0, nodeListReads: 0, fullIndexMaps: 0,
    });
  }
});

test('dirty model reads share the retained node index for source and display patches', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const results = await editor.evaluate(root => {
    const fixture = window.irDocumentFixture;
    const results: { blocks: number; change: string; actual: DocumentCheck }[] = [];
    getSelection()!.removeAllRanges();
    for (const blocks of [16, 128]) {
      root.innerHTML = Array.from({ length: blocks }, (_, index) => `<p>Block ${index} 😀</p>`).join('');
      fixture.start();
      const read = (change: string) => results.push({ blocks, change, actual: fixture.read(true) });
      read('initial');
      (root.firstChild!.firstChild as Text).appendData('中');
      read('dirty first block');
      const middle = root.children[blocks / 2];
      const replacement = middle.cloneNode(true) as Element;
      replacement.textContent = 'Replacement é';
      middle.replaceWith(replacement);
      read('root replacement');
      root.append(root.firstChild!);
      read('root reorder');
      fixture.destroy();
    }
    return results;
  });
  for (const { blocks, change, actual } of results) {
    expect(actual, `${blocks} blocks, ${change}`).toMatchObject({
      accepted: true, hadBefore: change !== 'initial', sourceChanged: true, displayChanged: true,
      rootClones: 0, rootHTMLReads: 0, fullIndexMaps: 1,
    });
    expect(actual.unitListReads, `${blocks} blocks, ${change}`).toBeLessThanOrEqual(2 * blocks);
  }
});

test('empty-record model reads preserve queue ordering node identity and lifecycle boundaries', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(async root => {
    const fixture = window.irDocumentFixture;
    const selection = getSelection()!;
    root.replaceChildren();
    selection.setBaseAndExtent(root, 0, root, 0);
    fixture.start();
    const firstEmpty = fixture.read();
    const repeatedEmpty = fixture.read();
    root.innerHTML = '<p>A</p><p>B</p><p>C</p>';
    const populated = fixture.read();
    const first = root.firstChild!.firstChild as Text;
    const last = root.lastChild!.firstChild as Text;
    first.appendData('😀');
    await Promise.resolve();
    last.appendData('中');
    selection.setBaseAndExtent(last, 2, first, 3);
    const bothQueues = fixture.read();
    const cleanAfterQueues = fixture.read();
    const split = first.splitText(1);
    const marker = document.createElement('wbr');
    split.before(marker);
    marker.remove();
    selection.setBaseAndExtent(split, 1, split, 1);
    const temporaryMarker = fixture.read();
    selection.setBaseAndExtent(split, 2, first, 0);
    const cleanAfterMarker = fixture.read();
    const replacement = root.children[1].cloneNode(true);
    root.children[1].replaceWith(replacement);
    selection.setBaseAndExtent(replacement.firstChild!, 1, replacement.firstChild!, 1);
    const identicalReplacement = fixture.read();
    (replacement.firstChild as Text).appendData('x');
    const editedReplacement = fixture.read();
    selection.setBaseAndExtent(replacement.firstChild!, 2, last, 1);
    const cleanAfterReplacement = fixture.read();
    root.append(replacement);
    const movedReplacement = fixture.read();
    selection.setBaseAndExtent(replacement.firstChild!, 1, replacement.firstChild!, 1);
    const cleanAfterMove = fixture.read();
    const destroyedReadRefused = fixture.destroy();
    fixture.start();
    const restarted = fixture.read();
    const cleanAfterRestart = fixture.read();
    const restartedDestroyRefused = fixture.destroy();
    return { firstEmpty, repeatedEmpty, populated, bothQueues, cleanAfterQueues, temporaryMarker, cleanAfterMarker,
      identicalReplacement, editedReplacement, cleanAfterReplacement, movedReplacement, cleanAfterMove,
      destroyedReadRefused, restarted, cleanAfterRestart, restartedDestroyRefused };
  });
  expect(checks.firstEmpty).toMatchObject({ accepted: true, hadBefore: false, rawSource: '', markdown: '\n', freshState: true });
  expect(checks.repeatedEmpty).toMatchObject({ accepted: true, hadBefore: true, rawSource: '', markdown: '\n',
    sourceIsBefore: true, displayIsBefore: true, rootChildReads: 0, blockClones: 0 });
  expect(checks.populated).toMatchObject({ accepted: true, hadBefore: true, markdown: 'A\n\nB\n\nC\n' });
  expect(checks.bothQueues).toMatchObject({ accepted: true, markdown: 'A😀\n\nB\n\nC中\n', sourceChanged: true,
    selection: { anchor: { path: [2, 0], offset: 2 }, focus: { path: [0, 0], offset: 3 } } });
  expect(checks.temporaryMarker).toMatchObject({ accepted: true, sourceChanged: false, displayChanged: false,
    selection: { anchor: { path: [0, 0], offset: 2 }, focus: { path: [0, 0], offset: 2 } } });
  expect(checks.cleanAfterMarker.selection).toEqual({ anchor: { path: [0, 0], offset: 3 }, focus: { path: [0, 0], offset: 0 } });
  expect(checks.identicalReplacement).toMatchObject({ accepted: true, sourceChanged: false, displayChanged: false,
    selection: { anchor: { path: [1, 0], offset: 1 }, focus: { path: [1, 0], offset: 1 } } });
  expect(checks.editedReplacement).toMatchObject({ accepted: true, sourceChanged: true, markdown: 'A😀\n\nBx\n\nC中\n' });
  expect(checks.cleanAfterReplacement.selection).toEqual({ anchor: { path: [1, 0], offset: 2 }, focus: { path: [2, 0], offset: 1 } });
  expect(checks.movedReplacement).toMatchObject({ accepted: true, markdown: 'A😀\n\nC中\n\nBx\n' });
  expect(checks.cleanAfterMove.selection).toEqual({ anchor: { path: [2, 0], offset: 1 }, focus: { path: [2, 0], offset: 1 } });
  expect(checks.restarted).toMatchObject({ accepted: true, hadBefore: false, markdown: 'A😀\n\nC中\n\nBx\n' });
  for (const clean of [checks.repeatedEmpty, checks.cleanAfterQueues, checks.cleanAfterMarker, checks.cleanAfterReplacement,
    checks.cleanAfterMove, checks.cleanAfterRestart]) {
    expect(clean).toMatchObject({ accepted: true, freshState: true, beforeIsPrevious: true,
      sourceChanged: false, displayChanged: false, sourceIsBefore: true, displayIsBefore: true, sourceRanges: 0, displayRanges: 0 });
  }
  expect(checks.destroyedReadRefused).toBe(true);
  expect(checks.restartedDestroyRefused).toBe(true);
});

test('document units reconcile mutations and selections with complete source and snapshot oracles', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  await editor.evaluate(async root => {
    root.innerHTML = '<p>First</p><p>Middle</p><p>Last</p>';
    const fixture = window.irDocumentFixture;
    const selection = getSelection()!;
    const caret = (node: Node, offset = 0) => selection.setBaseAndExtent(node, offset, node, offset);
    const check = (label: string, expected: Partial<DocumentCheck> = {}) => {
      let result: DocumentCheck;
      try { result = fixture.read(); }
      catch (error) { throw new Error(`${label}: ${String(error)}`); }
      for (const [key, value] of Object.entries({ accepted: true, rootClones: 0, rootHTMLReads: 0, ...expected })) {
        if (result[key as keyof DocumentCheck] !== value) throw new Error(`${label}: ${JSON.stringify(result)}`);
      }
      return result;
    };
    fixture.start();
    caret(root.firstChild!.firstChild!, 1);
    check('initial', { markdown: 'First\n\nMiddle\n\nLast\n', hadBefore: false });
    const first = root.firstChild!.firstChild as Text;
    first.insertData(1, 'X');
    check('synchronous text mutation', { rootChildReads: 0, blockClones: 1, sourceChanged: true });
    (root.lastChild!.firstChild as Text).appendData('Z');
    await Promise.resolve();
    check('callback delivered mutation', { rootChildReads: 0, blockClones: 2, sourceChanged: true });
    const second = first.splitText(2);
    caret(second, 1);
    check('same HTML splitText', { rootChildReads: 0, blockClones: 1, sourceChanged: false, displayChanged: false });
    const empty = document.createTextNode('');
    root.firstChild!.insertBefore(empty, first);
    caret(empty);
    check('empty Text point', { rootChildReads: 0, sourceChanged: false, displayChanged: false });
    selection.setBaseAndExtent(root.firstChild!, 1, root.firstChild!, 2);
    check('Element boundaries', { rootChildReads: 0, sourceChanged: false, displayChanged: false });
    caret(root, 1);
    check('root point', { rootChildReads: 0, blockClones: 0 });
    selection.setBaseAndExtent(root.lastChild!.firstChild!, 3, second, 1);
    check('backward across blocks', { rootChildReads: 0, blockClones: 2, sourceChanged: false, displayChanged: false });
    const template = document.createElement('template');
    template.innerHTML = window.nativeIRFixture([{ source: '*Move*\n' }])[0].html;
    const span = template.content.querySelector('span[data-type="em"]')!;
    root.firstChild!.appendChild(span);
    check('insert inline', { rootChildReads: 0 });
    root.children[1].append(span);
    check('move inline across blocks', { rootChildReads: 0, sourceChanged: true });
    root.children[1].outerHTML = '<p>Replaced😀</p>';
    caret(root.children[1].firstChild!, 2);
    check('root block replacement', { rootChildReads: 0, blockClones: 1, sourceChanged: true });
    const added = document.createElement('p');
    added.textContent = 'Added';
    root.prepend(added);
    caret(added.firstChild!, 1);
    check('root insertion', { rootChildReads: 0, blockClones: 1 });
    root.append(added);
    check('root move', { rootChildReads: 0, blockClones: 1 });
    (root.firstChild!.firstChild as Text).appendData('one');
    (root.lastChild!.firstChild as Text).appendData('two');
    check('disjoint changes', { rootChildReads: 0, sourceRanges: 2, displayRanges: 2 });
    root.children[1].replaceChildren(document.createElement('img'));
    (root.firstChild!.firstChild as Text).appendData('valid');
    check('atomic refusal', { accepted: false });
    root.children[1].textContent = 'Recovered';
    check('fresh baseline after refusal', { hadBefore: false });
    (root.children[0] as HTMLElement).style.setProperty('--document-probe', '1');
    (root.children[0] as HTMLElement).style.removeProperty('--document-probe');
    check('empty style refusal', { accepted: false });
    root.children[0].removeAttribute('style');
    check('empty style recovery', { hadBefore: false });
    root.children[0].setAttribute('class', 'vditor-ir__node--expand');
    check('display only mutation', { rootChildReads: 0, sourceChanged: false, displayChanged: true });
    root.prepend(document.createTextNode(''));
    check('root Text refusal', { accepted: false });
    root.firstChild!.remove();
    check('root Text recovery', { hadBefore: false });
    selection.removeAllRanges();
    check('no selection', { rootChildReads: 0, blockClones: 0 });
    const outside = document.createTextNode('Outside');
    document.body.append(outside);
    try {
      selection.setBaseAndExtent(root.children[0].firstChild!, 0, outside, 1);
      check('outside selection', { rootChildReads: 0, blockClones: 0 });
    } finally { outside.remove(); }
    fixture.destroy();
  });
});

test('document units preserve raw boundaries and patches through generated block schedules', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(async root => {
    const fixture = window.irDocumentFixture;
    getSelection()!.removeAllRanges();
    let checks = 0;
    const read = (label: string, expected: Partial<DocumentCheck> = {}) => {
      const actual = fixture.read();
      checks++;
      for (const [key, value] of Object.entries({ accepted: true, rootClones: 0, rootHTMLReads: 0, ...expected })) {
        if (actual[key as keyof DocumentCheck] !== value) throw new Error(`${label}: ${JSON.stringify(actual)}`);
      }
      return actual;
    };
    for (const example of [
      { html: '<p></p><p>A</p>', raw: '\n\nA\n\n', moved: 'A\n\n\n', count: 1 },
      { html: '<p></p><p></p><p>A</p>', raw: '\n\n\nA\n\n', moved: 'A\n\n\n\n', count: 2 },
    ]) {
      root.innerHTML = example.html;
      fixture.start();
      read('empty prefix', { rawSource: example.raw, markdown: 'A\n', hadBefore: false });
      const empty = Array.from(root.children).slice(0, example.count);
      root.append(...empty);
      read('empty suffix', { rawSource: example.moved, markdown: 'A\n', rootChildReads: 0 });
      root.prepend(...empty);
      read('restored empty prefix', { rawSource: example.raw, markdown: 'A\n', rootChildReads: 0 });
      root.replaceChildren();
      read('all blocks removed', { rawSource: '', markdown: '\n', rootChildReads: 0 });
      fixture.destroy();
    }
    root.innerHTML = '<p> leading</p><p>A</p>';
    fixture.start();
    read('trimmed leading boundary', { rawSource: ' leading\n\nA\n\n', markdown: 'leading\n\nA\n' });
    const prefix = document.createElement('p');
    prefix.textContent = 'B';
    root.prepend(prefix);
    read('unchanged block becomes interior', { rawSource: 'B\n\n leading\n\nA\n\n', markdown: 'B\n\n leading\n\nA\n', rootChildReads: 0 });
    prefix.remove();
    read('unchanged block becomes leading', { rawSource: ' leading\n\nA\n\n', markdown: 'leading\n\nA\n', rootChildReads: 0 });
    fixture.destroy();
    root.innerHTML = '<p>A</p><p>Middle</p><p>Last</p>';
    fixture.start();
    read('separate range baseline', { rawSource: 'A\n\nMiddle\n\nLast\n\n' });
    root.children[0].textContent = 'A-long';
    root.children[2].textContent = 'Z';
    read('separate growth and shrink', { rawSource: 'A-long\n\nMiddle\n\nZ\n\n', sourceRanges: 2, displayRanges: 2, rootChildReads: 0 });
    root.children[0].textContent = 'A';
    root.children[2].textContent = 'Last';
    read('reverse separate growth and shrink', { rawSource: 'A\n\nMiddle\n\nLast\n\n', sourceRanges: 2, displayRanges: 2, rootChildReads: 0 });
    fixture.destroy();
    const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const table = '<table data-block="0" data-type="table"><thead><tr><th>中😀</th><th></th></tr></thead><tbody><tr><td>é</td><td>Value</td></tr></tbody></table>';
    const documents = [
      '<p>A😀</p><h2 data-marker="#"><span data-type="heading-marker">## </span>Title</h2><p>中é</p>',
      '<p>Same</p><p>Same</p><p>Same</p>',
      '<p></p><p>A</p><p></p>',
      '<p></p>' + table + '<p>Tail</p>',
      table + '<p>A😀</p>' + table,
    ];
    for (const html of documents) for (const order of permutations) for (const delivered of [false, true]) {
      root.innerHTML = html;
      fixture.start();
      read('schedule baseline', { hadBefore: false });
      const nodes = Array.from(root.children);
      root.append(...order.map(index => nodes[index]));
      if (delivered) await Promise.resolve();
      const reordered = read('permutation', { rootChildReads: 0, hadBefore: true });
      for (let position = 0; position <= 3; position++) {
        const inserted = document.createElement('p');
        inserted.textContent = position % 2 ? '' : ' Added😀 ';
        root.insertBefore(inserted, root.children[position] ?? null);
        if (delivered) await Promise.resolve();
        read('insert at each boundary', { rootChildReads: 0 });
        inserted.remove();
        if (delivered) await Promise.resolve();
        read('remove insertion', { rawSource: reordered.rawSource, rootChildReads: 0 });
      }
      for (let position = 0; position < 3; position++) {
        const removed = root.children[position];
        removed.remove();
        if (delivered) await Promise.resolve();
        read('remove at each position', { rootChildReads: 0 });
        root.insertBefore(removed, root.children[position] ?? null);
        if (delivered) await Promise.resolve();
        read('restore removed block', { rawSource: reordered.rawSource, rootChildReads: 0 });
      }
      root.children[1].replaceWith(root.children[1].cloneNode(true));
      if (delivered) await Promise.resolve();
      read('identical node replacement', { rootChildReads: 0, sourceChanged: false, displayChanged: false });
      const displayBlock = root.querySelector('p, h2')!;
      displayBlock.classList.add('vditor-ir__node--expand');
      if (delivered) await Promise.resolve();
      read('display-only schedule', { rootChildReads: 0, sourceChanged: false, displayChanged: true });
      displayBlock.removeAttribute('class');
      read('display-only reversal', { rootChildReads: 0, sourceChanged: false, displayChanged: true });
      fixture.destroy();
    }
    return checks;
  });
  expect(checks).toBe(1154);
});

test('document table units preserve cell widths structure selections and refusal recovery', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(async root => {
    const fixture = window.irDocumentFixture;
    const selection = getSelection()!;
    let checks = 0;
    for (const value of ['', 'Alpha', '中文', '😀', 'e\u0301', 'a\u200bb', 'left\u00a0right']) {
      for (const context of ['alone', 'before', 'after', 'both']) {
        root.innerHTML = (context === 'before' || context === 'both' ? '<p>Before</p>' : '')
          + '<table data-block="0" data-type="table"><thead><tr><th>Key</th><th></th></tr></thead><tbody><tr><td></td><td>Value</td></tr></tbody></table>'
          + (context === 'after' || context === 'both' ? '<p>After</p>' : '');
        const table = root.querySelector('table')!;
        const head = table.querySelector('th')!;
        const cell = table.querySelector('td')!;
        cell.textContent = value;
        fixture.start();
        const read = (label: string, accepted = true) => {
          const actual = fixture.read();
          if (actual.accepted !== accepted || actual.rootClones || actual.rootHTMLReads) {
            throw new Error(`${context} ${JSON.stringify(value)} ${label}: ${JSON.stringify(actual)}`);
          }
          checks++;
          return actual;
        };
        selection.setBaseAndExtent(cell, 0, head.firstChild!, 1);
        read('initial');
        const text = document.createTextNode('A😀é中');
        cell.append(text);
        const split = text.splitText(2);
        selection.setBaseAndExtent(split, split.length, text, 1);
        read('split Unicode and wider column');
        selection.setBaseAndExtent(text, 1, split, split.length);
        read('forward selection');
        selection.setBaseAndExtent(table.tBodies[0], 1, table, 1);
        const selected = read('clean body selection');
        if (!selected.sourceIsBefore || !selected.displayIsBefore) throw new Error('Selection replaced document text');
        const empty = document.createTextNode('');
        const marker = document.createElement('wbr');
        cell.insertBefore(empty, text);
        cell.insertBefore(marker, text);
        selection.setBaseAndExtent(empty, 0, split, 1);
        read('empty text and bare caret');
        marker.setAttribute('data-v-caret', '');
        read('attributed caret');
        marker.remove();
        empty.remove();
        text.remove();
        split.remove();
        selection.setBaseAndExtent(table, 0, table.tBodies[0].rows[0], 1);
        read('restore cell and element selection');
        const row = table.tBodies[0].rows[0].cloneNode(true) as HTMLTableRowElement;
        row.cells[0].textContent = 'Longest new row';
        table.tBodies[0].append(row);
        await Promise.resolve();
        read('append body row');
        row.remove();
        read('remove body row');
        const column = Array.from(table.rows, row => row.lastElementChild!);
        column.forEach(cell => cell.remove());
        read('remove column');
        Array.from(table.rows).forEach((row, index) => row.append(column[index]));
        read('restore column');
        const cases = [
          () => { const node = document.createElement('strong'); node.textContent = 'Rich'; cell.append(node); return () => node.remove(); },
          () => { table.setAttribute('align', 'center'); return () => table.removeAttribute('align'); },
          ...['wbr', 'WBR'].flatMap(name => [false, true].map(attributed => () => {
            const node = document.createElementNS('http://www.w3.org/1999/xhtml', name);
            node.append(document.createTextNode('X'));
            if (attributed) node.setAttribute('data-v-caret', '');
            cell.append(node);
            return () => node.remove();
          })),
          () => {
            table.setAttributeNS('urn:coral-fixture', 'data-type', 'table');
            return () => table.removeAttributeNS('urn:coral-fixture', 'data-type');
          },
          () => {
            const node = document.createElement('wbr');
            node.setAttributeNS('urn:coral-fixture', 'data-v-caret', '');
            cell.append(node);
            return () => node.remove();
          },
          ...[false, true].map(attributed => () => {
            const marker = document.createElement('wbr');
            if (attributed) marker.setAttribute('data-v-caret', '');
            const before = document.createTextNode('\uD83D');
            const after = document.createTextNode('\uDE00');
            cell.append(before, marker, after);
            return () => { before.remove(); marker.remove(); after.remove(); };
          }),
          ...['\uD83D', '\uDE00'].map(value => () => {
            const node = document.createTextNode(value);
            cell.append(node);
            return () => node.remove();
          }),
        ];
        for (const [index, change] of cases.entries()) {
          const restore = change();
          read('refused boundary ' + index, false);
          restore();
          if (read('recovered boundary ' + index).hadBefore) throw new Error('Refusal retained an accepted base');
        }
        fixture.destroy();
      }
    }
    return checks;
  });
  expect(checks).toBe(980);
});

test('raw text runs keep Unicode boundaries before WBR and zero-width cleanup', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const schedules = await editor.evaluate(async root => {
    const fixture = window.irDocumentFixture;
    const selection = getSelection()!;
    type Part = string | { marker: 'bare' | 'attributed' };
    const cases: { label: string; parts: Part[]; accepted: boolean }[] = [
      { label: 'one paired Text', parts: ['A😀Z'], accepted: true },
      { label: 'pair split across adjacent Text', parts: ['A\uD83D', '\uDE00Z'], accepted: true },
      { label: 'pair split across empty Text', parts: ['A\uD83D', '', '\uDE00Z'], accepted: true },
      { label: 'zero-width beside paired scalar', parts: ['A\u200b😀Z'], accepted: true },
      { label: 'bare WBR before paired scalar', parts: ['A', { marker: 'bare' }, '😀Z'], accepted: true },
      { label: 'attributed WBR before paired scalar', parts: ['A', { marker: 'attributed' }, '😀Z'], accepted: true },
      { label: 'bare WBR splits pair', parts: ['A\uD83D', { marker: 'bare' }, '\uDE00Z'], accepted: false },
      { label: 'attributed WBR splits pair', parts: ['A\uD83D', { marker: 'attributed' }, '\uDE00Z'], accepted: false },
      { label: 'zero-width splits pair in one Text', parts: ['A\uD83D\u200b\uDE00Z'], accepted: false },
      { label: 'zero-width splits pair across Text', parts: ['A\uD83D', '\u200b', '\uDE00Z'], accepted: false },
      { label: 'isolated high surrogate', parts: ['A\uD83DZ'], accepted: false },
      { label: 'isolated low surrogate', parts: ['A\uDE00Z'], accepted: false },
    ];
    let schedules = 0;
    for (const kind of ['paragraph', 'heading', 'inline']) {
      for (const delivered of [false, true]) for (const example of cases) {
        const label = `${kind}/${delivered}/${example.label}`;
        const body = kind === 'heading'
          ? '<h1 data-block="0" data-marker="#"><span data-type="heading-marker"># </span></h1>'
          : kind === 'inline' ? '<p data-block="0"><span data-type="strong"><strong></strong></span></p>'
            : '<p data-block="0"></p>';
        root.innerHTML = '<p>Before</p>' + body + '<p>After</p>';
        const block = root.children[1];
        const field = kind === 'inline' ? block.querySelector('strong')! : block;
        const prefix = Array.from(field.childNodes);
        const setParts = (parts: Part[]) => {
          const nodes = parts.map(part => {
            if (typeof part === 'string') return document.createTextNode(part);
            const marker = document.createElement('wbr');
            if (part.marker === 'attributed') marker.setAttribute('data-v-caret', '');
            return marker;
          });
          field.replaceChildren(...prefix, ...nodes);
          return nodes.filter((node): node is Text => node.nodeType === Node.TEXT_NODE);
        };
        const expected = kind === 'heading' ? 'Before\n\n# A😀Z\n\nAfter\n' : 'Before\n\nA😀Z\n\nAfter\n';
        const read = (accepted: boolean, stage: string) => {
          const actual = fixture.read();
          if (actual.accepted !== accepted || actual.rootClones || actual.rootHTMLReads ||
            accepted && actual.markdown !== expected) throw new Error(`${label}/${stage}: ${JSON.stringify(actual)}`);
          return actual;
        };
        const initial = setParts(['A😀Z']);
        selection.setBaseAndExtent(initial[0], 1, initial[0], 1);
        fixture.start();
        if (read(true, 'baseline').hadBefore) throw new Error(label + ': baseline was retained');
        let texts = setParts(example.parts);
        selection.setBaseAndExtent(texts[0], 0, texts.at(-1)!, texts.at(-1)!.length);
        if (delivered) await Promise.resolve();
        const parsed = window.nativeIRFixture([{ html: root.innerHTML }])[0];
        if (example.accepted) {
          if (parsed.projected !== expected || parsed.expected !== expected || parsed.actual !== expected || parsed.fullExports !== 0 || !parsed.unchanged) {
            throw new Error(`${label}/parsed acceptance: ${JSON.stringify(parsed)}`);
          }
        } else if (parsed.projected !== undefined || parsed.textBlocks[1] !== undefined ||
          parsed.actual !== parsed.expected || parsed.fullExports !== 1 || !parsed.unchanged) {
          throw new Error(`${label}/parsed refusal: ${JSON.stringify(parsed)}`);
        }
        read(example.accepted, 'changed raw run');
        if (!example.accepted) {
          texts = setParts(['A\uD83D', '', '\uDE00Z']);
          selection.setBaseAndExtent(texts.at(-1)!, texts.at(-1)!.length, texts[0], 0);
          if (delivered) await Promise.resolve();
          if (read(true, 'recovery').hadBefore) throw new Error(label + ': refusal kept its accepted base');
        }
        const first = texts[0];
        const last = texts.at(-1)!;
        selection.setBaseAndExtent(first, 0, last, last.length);
        read(true, 'forward selection');
        selection.setBaseAndExtent(last, last.length, first, 0);
        read(true, 'backward selection');
        selection.setBaseAndExtent(first, first.length, first, first.length);
        read(true, 'Text endpoint');
        selection.setBaseAndExtent(field, prefix.length, field, field.childNodes.length);
        read(true, 'element endpoints');
        fixture.destroy();
        schedules++;
      }
    }
    return schedules;
  });
  expect(schedules).toBe(72);
});

test('document units preserve Unicode partitions at every paragraph position', async ({ page }) => {
  test.setTimeout(90_000);
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(root => {
    const fixture = window.irDocumentFixture;
    const selection = getSelection()!;
    const source = 'A😀é中';
    let checks = 0;
    for (let partition = 0; partition < 32; partition++) {
      const cuts = [0, ...Array.from({ length: 5 }, (_, index) => index + 1).filter(cut => partition & (1 << (cut - 1))), 6];
      for (const includeEmpty of [false, true]) {
        for (const position of [0, 1, 2]) {
          root.innerHTML = '<p>First</p><h2 data-marker="#"><span data-type="heading-marker">## </span>Title</h2><p>Middle</p><p>Last</p>';
          const paragraph = root.querySelectorAll('p')[position];
          const segments = cuts.slice(1).map((end, index) => ({ from: cuts[index], node: document.createTextNode(source.slice(cuts[index], end)) }));
          paragraph.replaceChildren();
          if (includeEmpty) paragraph.append(document.createTextNode(''));
          for (const { node } of segments) {
            paragraph.append(node);
            if (includeEmpty) paragraph.append(document.createTextNode(''));
          }
          fixture.start();
          const read = (changed: boolean, initial = false) => {
            const result = fixture.read();
            if (!result.accepted || result.rootClones || result.rootHTMLReads || !initial && result.rootChildReads ||
              !result.freshState || result.sourceChanged !== changed && !initial ||
              !initial && (!result.beforeIsPrevious || !changed && (!result.sourceIsBefore || !result.displayIsBefore))) {
              throw new Error(`${partition}/${includeEmpty}/${position}: ${JSON.stringify(result)}`);
            }
            checks++;
          };
          const last = segments.at(-1)!.node;
          selection.setBaseAndExtent(last, last.length, segments[0].node, 0);
          read(true, true);
          for (const { from, node } of segments) {
            for (let offset = 0; offset <= node.length; offset++) {
              if ((from + offset) % 2) selection.setBaseAndExtent(last, last.length, node, offset);
              else selection.setBaseAndExtent(node, offset, last, last.length);
              read(false);
            }
          }
          segments[0].node.insertData(0, 'x');
          read(true);
          segments[0].node.deleteData(0, 1);
          read(true);
        }
      }
    }
    fixture.destroy();
    return checks;
  });
  expect(checks).toBeGreaterThan(1_000);
});

test('document units follow real edits and native history in paragraphs and plain table cells', async ({ page }) => {
  const source = 'First **bold** text\n\n## Heading\n\n| Name | Value |\n| --- | --- |\n| 中文 | cell |\n\nMiddle *marked* text\n\nLast 中文😀 text\n';
  const editor = await openEditor(page, source);
  const canonical = await page.evaluate(source => window.nativeIRFixture([{ source }])[0].expected, source);
  await page.evaluate(source => window.vditorEditorFixture.setMarkdown(source), canonical);
  await page.evaluate(() => { window.irDocumentFixture.start(); window.irDocumentFixture.read(); });
  for (const target of [editor.locator('p').first(), editor.locator('td').first(), editor.locator('p').nth(1),
    editor.locator('td').last(), editor.locator('p').last()]) {
    await target.click();
    await page.keyboard.press('End');
    expect(await page.evaluate(() => window.irDocumentFixture.read())).toMatchObject({ accepted: true, rootClones: 0, rootHTMLReads: 0, rootChildReads: 0 });
    await page.keyboard.type('x');
    expect(await page.evaluate(() => window.irDocumentFixture.read())).toMatchObject({ accepted: true, sourceChanged: true, rootClones: 0, rootHTMLReads: 0, rootChildReads: 0 });
    await page.keyboard.press('Backspace');
    expect(await page.evaluate(() => window.irDocumentFixture.read())).toMatchObject({ accepted: true, sourceChanged: true, rootClones: 0, rootHTMLReads: 0, rootChildReads: 0 });
    expect(await value(page)).toBe(canonical);
  }
  await page.keyboard.type('q');
  await page.evaluate(() => window.irDocumentFixture.read());
  const edited = await value(page);
  await page.evaluate(() => window.vditorEditorFixture.undo());
  expect(await page.evaluate(() => window.irDocumentFixture.read())).toMatchObject({ accepted: true });
  expect(await value(page)).toBe(canonical);
  await page.evaluate(() => window.vditorEditorFixture.redo());
  expect(await page.evaluate(() => window.irDocumentFixture.read())).toMatchObject({ accepted: true });
  expect(await value(page)).toBe(edited);
  await page.evaluate(() => window.irDocumentFixture.destroy());
});

test('persistent adapter capture preserves committed bases and public string boundaries', async ({ page }) => {
  const editor = await openEditor(page, 'First😀\n\nSecond中文\n');
  const first = await editor.evaluate(root => {
    root.innerHTML = '<p>First😀</p><p>Second中文</p>';
    getSelection()!.setBaseAndExtent(root.lastChild!.firstChild!, 3, root.firstChild!.firstChild!, 2);
    window.displayCaptureFixture.start();
    return window.displayCaptureFixture.capture();
  });
  expect(first).toMatchObject({ kind: 'replace', displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  await editor.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  const next = await page.evaluate(() => {
    window.vditorEditorFixture.capture();
    window.vditorEditorFixture.getMarkdown();
    return window.displayCaptureFixture.capture();
  });
  expect(next).toMatchObject({ kind: 'patch', baseMatches: true, displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  const discarded = await editor.evaluate(root => {
    (root.firstChild!.firstChild as Text).replaceData(0, 1, 'Z');
    return window.displayCaptureFixture.capture(false);
  });
  expect(discarded).toMatchObject({ kind: 'patch', baseMatches: true, baseLengthMatches: true, rootClones: 0, rootHTMLReads: 0 });
  const mismatch = await editor.evaluate(root => {
    (root.lastChild!.firstChild as Text).replaceData(0, 1, 'Y');
    return window.displayCaptureFixture.capture();
  });
  expect(mismatch).toMatchObject({ kind: 'patch', baseMatches: false, baseLengthMatches: true,
    displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  expect(await page.evaluate(() => window.displayCaptureFixture.capture())).toMatchObject({
    kind: 'patch', baseMatches: true, displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0,
  });
});

test('persistent adapter capture uses replacement after fallback restore and Markdown reset', async ({ page }) => {
  const editor = await openEditor(page, 'First\n\nLast\n');
  const checks = await editor.evaluate(root => {
    const adapter = window.vditorEditorFixture;
    const fixture = window.displayCaptureFixture;
    getSelection()!.setBaseAndExtent(root.lastChild!.firstChild!, 2, root.firstChild!.firstChild!, 1);
    const saved = adapter.capture();
    fixture.start();
    const first = fixture.capture();
    root.innerHTML = '<p>Before</p><blockquote><p>Quoted</p></blockquote>';
    getSelection()!.setBaseAndExtent(root.firstChild!.firstChild!, 1, root.firstChild!.firstChild!, 1);
    const fallback = fixture.capture();
    root.innerHTML = '<p>Recovered😀</p><p>Last中文</p>';
    getSelection()!.setBaseAndExtent(root.lastChild!.firstChild!, 3, root.firstChild!.firstChild!, 2);
    const recovered = fixture.capture();
    (root.firstChild!.firstChild as Text).appendData('x');
    const resumed = fixture.capture();
    adapter.restore(saved, true);
    const restored = fixture.capture();
    const original = '\uFEFF---\r\ntitle: Reset\r\n---\r\n\r\nReset 中文😀\r\n';
    adapter.setMarkdown(original);
    const reset = fixture.capture();
    return { first, fallback, recovered, resumed, restored, reset, exactOriginal: adapter.getMarkdown() === original };
  });
  for (const name of ['first', 'recovered', 'restored', 'reset'] as const) {
    expect(checks[name], name).toMatchObject({ kind: 'replace', displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  }
  expect(checks.fallback).toMatchObject({ kind: 'fallback', rootClones: 1 });
  expect(checks.resumed).toMatchObject({ kind: 'patch', baseMatches: true, displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  expect(checks.exactOriginal).toBe(true);
});

test('public string capture creates no document observer until persistent capture is used', async ({ page }) => {
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.mountVditorFixture));
  const checks = await page.evaluate(async () => {
    const observed: Node[] = [];
    const disconnected: Node[] = [];
    const observerTargets = new WeakMap<MutationObserver, Set<Node>>();
    const observe = MutationObserver.prototype.observe;
    const disconnect = MutationObserver.prototype.disconnect;
    MutationObserver.prototype.observe = function(target, options) {
      if (options?.childList && options.attributes && options.characterData && options.subtree) {
        const targets = observerTargets.get(this) ?? new Set<Node>();
        targets.add(target);
        observerTargets.set(this, targets);
        observed.push(target);
      }
      return observe.call(this, target, options);
    };
    MutationObserver.prototype.disconnect = function() {
      disconnected.push(...(observerTargets.get(this) ?? []));
      observerTargets.delete(this);
      return disconnect.call(this);
    };
    try {
      await window.mountVditorFixture('Native\n');
      const adapter = window.vditorEditorFixture;
      const root = adapter.element;
      const starts = () => observed.filter(target => target === root).length;
      const stops = () => disconnected.filter(target => target === root).length;
      adapter.capture();
      adapter.getMarkdown();
      (root.firstChild!.firstChild as Text).appendData('x');
      adapter.capture();
      adapter.getMarkdown();
      root.focus();
      const paragraph = root.querySelector('p')!;
      getSelection()!.setBaseAndExtent(paragraph.firstChild!, 1, paragraph.firstChild!, 1);
      document.execCommand('insertText', false, ' typed');
      await Promise.resolve();
      const range = document.createRange();
      range.selectNodeContents(root.querySelector('p')!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      adapter.command('bold');
      adapter.undo();
      adapter.redo();
      await Promise.resolve();
      adapter.setMarkdown('Public reset\n');
      adapter.capture();
      adapter.getMarkdown();
      const publicOnlyStarts = starts();
      const publicOnlyStops = stops();
      window.displayCaptureFixture.start();
      const first = window.displayCaptureFixture.capture();
      const persistentStarts = starts();
      adapter.setMarkdown('Persistent reset\n');
      adapter.capture();
      adapter.getMarkdown();
      const startsAfterReset = starts();
      const stopsAfterReset = stops();
      const reset = window.displayCaptureFixture.capture();
      const finalStarts = starts();
      adapter.destroy();
      return { publicOnlyStarts, publicOnlyStops, persistentStarts, startsAfterReset, stopsAfterReset,
        finalStarts, finalStops: stops(), first, reset };
    } finally {
      MutationObserver.prototype.observe = observe;
      MutationObserver.prototype.disconnect = disconnect;
    }
  });
  expect(checks).toMatchObject({ publicOnlyStarts: 0, publicOnlyStops: 0, persistentStarts: 1,
    startsAfterReset: 1, stopsAfterReset: 1, finalStarts: 2, finalStops: 2 });
  expect(checks.first).toMatchObject({ kind: 'replace', rootClones: 0, rootHTMLReads: 0 });
  expect(checks.reset).toMatchObject({ kind: 'replace', rootClones: 0, rootHTMLReads: 0 });
});

test('input capture preserves exact originals and maps edited BOM frontmatter and newline bodies', async ({ page }) => {
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(() => {
    const adapter = window.vditorEditorFixture;
    const fixture = window.inputCaptureFixture;
    const editedLF = '\u00a0Changed\u00a0中😀\n\nLast';
    const editedCRLF = '\u00a0Changed\u00a0中😀\r\n\r\nLast';
    const editedCR = '\u00a0Changed\u00a0中😀\r\rLast';
    const examples = [
      { label: 'no final newline', original: 'A', edited: editedLF },
      { label: 'LF final newline', original: 'A\n', edited: editedLF + '\n' },
      { label: 'CRLF final newline', original: 'A\r\n', edited: editedCRLF + '\r\n' },
      { label: 'CR final newline', original: 'A\r', edited: editedCR + '\r' },
      { label: 'BOM without newline', original: '\uFEFFA', edited: '\uFEFF' + editedLF },
      { label: 'NBSP edges', original: '\u00a0A\u00a0\n', edited: editedLF + '\n' },
      { label: 'BOM frontmatter CRLF blanks', original: '\uFEFF---\r\ntitle: Note\r\n---\r\n \t\r\nA\r\n',
        edited: '\uFEFF---\r\ntitle: Note\r\n---\r\n \t\r\n' + editedCRLF + '\r\n' },
      { label: 'frontmatter first newline controls mixed body', original: '---\ntitle: Note\n---\n\nA\r\n\r\nB\r\n',
        edited: '---\ntitle: Note\n---\n\n' + editedLF + '\n' },
      { label: 'CR frontmatter controls body without final newline', original: '---\rtitle: Note\r---\r\t\rA\n\nB',
        edited: '---\rtitle: Note\r---\r\t\r' + editedCR },
      { label: 'mixed body exact recovery', original: 'A\r\n\r\nB\n\nC\r', edited: editedCRLF + '\r\n' },
    ];
    for (const example of examples) {
      adapter.setMarkdown(example.original);
      fixture.start();
      const saved = adapter.capture();
      const original = fixture.capture();
      if (original.markdown !== example.original || original.kind !== 'replace' || original.rootClones || original.rootHTMLReads ||
        original.sourceVersion === undefined) {
        throw new Error(example.label + ' original: ' + JSON.stringify(original));
      }
      adapter.element.innerHTML = '<p>\u00a0Changed\u00a0中😀</p><p>Last</p>';
      getSelection()!.setBaseAndExtent(adapter.element.lastChild!.firstChild!, 3, adapter.element.firstChild!.firstChild!, 2);
      const edited = fixture.capture();
      if (edited.markdown !== example.edited || edited.kind !== 'patch' || edited.rootClones || edited.rootHTMLReads ||
        edited.sourceVersion === undefined || edited.sourceVersion === original.sourceVersion) {
        throw new Error(example.label + ' edited: ' + JSON.stringify({ actual: edited, expected: example.edited }));
      }
      adapter.element.innerHTML = saved.html;
      const editedBack = fixture.capture();
      if (editedBack.markdown !== example.original || editedBack.kind !== 'patch' || !editedBack.baseMatches ||
        editedBack.sourceVersion === undefined || editedBack.sourceVersion === edited.sourceVersion) {
        throw new Error(example.label + ' edited back without reset: ' + JSON.stringify(editedBack));
      }
      adapter.restore(saved);
      const restored = fixture.capture();
      if (restored.markdown !== example.original || restored.kind !== 'replace' || restored.sourceVersion === undefined ||
        restored.sourceVersion === editedBack.sourceVersion) {
        throw new Error(example.label + ' restored: ' + JSON.stringify(restored));
      }
      const repeated = fixture.capture();
      if (repeated.markdown !== example.original || repeated.sourceVersion !== restored.sourceVersion || repeated.rawStringifications !== 0) {
        throw new Error(example.label + ' repeated after restore: ' + JSON.stringify(repeated));
      }
    }
    return examples.length;
  });
  expect(checks).toBe(10);
});

test('input capture matches complete Lute through accepted block and Unicode edit schedules', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(root => {
    const fixture = window.inputCaptureFixture;
    const adapter = window.vditorEditorFixture;
    const selection = getSelection()!;
    const documents = [
      '<p>First</p><h2 data-marker="#"><span data-type="heading-marker">## </span>Heading</h2><p>Middle</p><p>Last</p>',
      '<p>First</p><table><thead><tr><th>Key</th><th>Header</th></tr></thead><tbody><tr><td>中文😀</td><td></td></tr></tbody></table><p>Last</p>',
      '<p></p><p> leading </p><p> trailing </p><p></p>',
      window.nativeIRFixture([{ source: '** bold ** and *marked* and `code` and [link](note.md)\n\n尾部😀\n' }])[0].html,
      '<p>\u00a0A\u00a0</p><p>\u200b Edge \u200b</p><p>中😀é</p>',
    ];
    let checks = 0;
    for (const html of documents) {
      adapter.setMarkdown('Host\n');
      root.innerHTML = html;
      fixture.start();
      const read = (label: string) => {
        const actual = fixture.capture();
        const expected = window.nativeIRFixture([{ html: root.innerHTML }])[0].expected;
        if (actual.kind === 'fallback' || actual.markdown !== expected || actual.rootClones || actual.rootHTMLReads) {
          throw new Error(label + ': ' + JSON.stringify({ actual, expected }));
        }
        checks++;
      };
      selection.removeAllRanges();
      read('initial accepted root');
      const paragraphs = Array.from(root.querySelectorAll('p'));
      for (const paragraph of paragraphs) {
        const text = document.createTextNode('A😀é中');
        paragraph.append(text);
        const split = text.splitText(2);
        selection.setBaseAndExtent(split, split.length, text, 1);
        read('split Unicode insertion');
        adapter.getMarkdown();
        adapter.capture();
        text.insertData(0, 'x');
        read('public getters before capture');
        text.deleteData(0, 1);
        split.remove();
        text.remove();
        read('remove inserted Unicode');
      }
    }
    return checks;
  });
  expect(checks).toBeGreaterThan(30);
});

test('input and display captures share one witness across discarded captures and independent public reads', async ({ page }) => {
  const editor = await openEditor(page, 'First😀\n\nLast中文\n');
  const checks = await editor.evaluate(root => {
    const adapter = window.vditorEditorFixture;
    const input = window.inputCaptureFixture;
    const display = window.displayCaptureFixture;
    root.innerHTML = '<p>First😀</p><p>Last中文</p>';
    input.start();
    const first = input.capture();
    (root.firstChild!.firstChild as Text).appendData('x');
    adapter.getMarkdown();
    adapter.capture();
    adapter.getMarkdown();
    const afterPublicReads = display.capture();
    (root.firstChild!.firstChild as Text).replaceData(0, 1, 'Z');
    const discarded = input.capture(false);
    (root.lastChild!.firstChild as Text).replaceData(0, 1, 'Y');
    const afterDiscard = input.capture();
    const resumed = display.capture();
    return { first, afterPublicReads, discarded, afterDiscard, resumed };
  });
  expect(checks.first).toMatchObject({ kind: 'replace', displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  for (const name of ['afterPublicReads', 'discarded', 'resumed'] as const) {
    expect(checks[name], name).toMatchObject({ kind: 'patch', baseMatches: true, rootClones: 0, rootHTMLReads: 0 });
  }
  expect(checks.afterDiscard).toMatchObject({ kind: 'patch', baseMatches: false, baseLengthMatches: true,
    displayIsSupplied: true, markdown: 'Zirst😀x\n\nYast中文\n', rootClones: 0, rootHTMLReads: 0 });
});

test('input capture keeps unsupported documents complete and reenters after getter cleanup', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(root => {
    const adapter = window.vditorEditorFixture;
    const fixture = window.inputCaptureFixture;
    fixture.start();
    const first = fixture.capture();
    const unsupported = document.createElement('blockquote');
    const quote = document.createElement('p');
    quote.textContent = 'Quoted';
    unsupported.append(quote);
    root.append(unsupported);
    const inserted = fixture.capture();
    unsupported.remove();
    const removed = fixture.capture();
    (root.firstChild!.firstChild as Text).appendData('x');
    const afterRemoval = fixture.capture();
    const examples = [
      '> Quoted\n\nTail\n',
      '- First\n- Second\n',
      '| Header |\n| --- |\n| **Cell** |\n',
      'Text [ref][a] and [again][A].\n\nTail\n\n[a]: note.md\n[A]: other.md\n',
      'Text[^a].\n\nTail\n\n[^a]: Footnote\n',
      '[[Other|Label]]\n\nTail\n',
    ];
    for (const source of examples) {
      adapter.setMarkdown(source);
      const actual = fixture.capture();
      if (actual.kind !== 'fallback' || actual.markdown !== source || actual.rootClones !== 1 || !actual.rootHTMLReads) {
        throw new Error('Unsupported input did not keep complete fallback: ' + JSON.stringify({ source, actual }));
      }
    }
    adapter.setMarkdown('Clean\n');
    const clean = fixture.capture();
    const paragraph = root.firstElementChild as HTMLElement;
    paragraph.style.setProperty('--input-capture-probe', '1');
    paragraph.style.removeProperty('--input-capture-probe');
    if (paragraph.getAttribute('style') !== '') throw new Error('Empty style cleanup fixture was not established');
    const cleanup = fixture.capture();
    const recovered = fixture.capture();
    (paragraph.firstChild as Text).appendData('x');
    const resumed = fixture.capture();
    return { first, inserted, removed, afterRemoval, fallbackCount: examples.length, clean, cleanup, recovered, resumed };
  });
  expect(checks.fallbackCount).toBe(6);
  expect(checks.inserted).toMatchObject({ kind: 'fallback', markdown: 'Host\n\n> Quoted\n', rootClones: 1 });
  expect(checks.afterRemoval).toMatchObject({ kind: 'patch', baseMatches: true, markdown: 'Hostx\n', rootClones: 0, rootHTMLReads: 0 });
  expect(checks.cleanup).toMatchObject({ kind: 'fallback', markdown: 'Clean\n', rootClones: 1, emptyStylesAfterCapture: 0 });
  for (const name of ['first', 'removed', 'clean', 'recovered'] as const) {
    expect(checks[name], name).toMatchObject({ kind: 'replace', displayIsSupplied: true, rootClones: 0, rootHTMLReads: 0 });
  }
  expect(checks.removed.markdown).toBe('Host\n');
  expect(checks.resumed).toMatchObject({ kind: 'patch', baseMatches: true, markdown: 'Cleanx\n', rootClones: 0, rootHTMLReads: 0 });
});

test('transaction callbacks retain source-equal display and selection while string callbacks stay quiet', async ({ page }) => {
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(async () => {
    await window.mountVditorFixture('First\n\nLast\n', false, true);
    const adapter = window.vditorEditorFixture;
    const root = adapter.element;
    root.innerHTML = '<p>First</p><p>Last</p>';
    const signal = async () => {
      root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromDrop' }));
      await Promise.resolve();
      const captured = window.vditorInputTransactions.at(-1)!;
      const expected = adapter.capture();
      if (!captured || captured.html !== expected.html || JSON.stringify(captured.selection) !== JSON.stringify(expected.selection)) {
        throw new Error('Transaction callback did not commit current display and selection');
      }
      return captured;
    };
    getSelection()!.setBaseAndExtent(root.firstChild!.firstChild!, 1, root.firstChild!.firstChild!, 1);
    const first = await signal();
    root.firstElementChild!.classList.add('vditor-ir__node--expand');
    const displayOnly = await signal();
    getSelection()!.setBaseAndExtent(root.lastChild!.firstChild!, 3, root.firstChild!.firstChild!, 2);
    const selectionOnly = await signal();
    const beforeEdit = { transactions: window.vditorInputTransactions.length, changes: window.vditorEditorChanges.length };
    (root.lastChild!.firstChild as Text).appendData('x');
    const flushed = adapter.captureInput().markdown;
    const changed = await signal();
    return { first, displayOnly, selectionOnly, beforeEdit, flushed, changed,
      transactions: window.vditorInputTransactions.length, changes: window.vditorEditorChanges };
  });
  expect(checks.beforeEdit).toEqual({ transactions: 3, changes: 0 });
  expect(checks.transactions).toBe(4);
  expect(checks.displayOnly.markdown).toBe(checks.first.markdown);
  expect(checks.displayOnly.html).not.toBe(checks.first.html);
  expect(checks.selectionOnly.html).toBe(checks.displayOnly.html);
  expect(checks.selectionOnly.selection).toEqual({ anchor: { path: [1, 0], offset: 3 }, focus: { path: [0, 0], offset: 2 } });
  expect(checks.changed.markdown).toBe('First\n\nLastx\n');
  expect(checks.flushed).toBe(checks.changed.markdown);
  expect(checks.changes).toEqual(['First\n\nLastx\n']);
});

test('transaction capture follows real first middle and last typing with public Markdown callbacks', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const original = 'First\n\n## Heading\n\nMiddle **bold** text\n\nLast 中文😀\n';
  const editor = await openEditor(page, original);
  await page.evaluate(markdown => window.mountVditorFixture(markdown, false, true, true), original);
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  let expected = original;
  for (const [index, text] of ['First', 'Middle **bold** text', 'Last 中文😀'].entries()) {
    await editor.locator('p').nth(index).click();
    await page.keyboard.press('End');
    await page.evaluate(() => window.vendorDispatchProbe.start());
    await page.keyboard.type('x');
    expected = expected.replace(text, text + 'x');
    await expect.poll(() => page.evaluate(() => window.vditorInputTransactions.at(-1)?.markdown)).toBe(expected);
    await page.clock.runFor(1000);
    const work = await page.evaluate(() => window.vendorDispatchProbe.stop());
    expect(work).toMatchObject({ exports: 0, ordinary: 0 });
    expect(work.calls.length).toBeGreaterThan(0);
    for (const call of work.calls) {
      expect(call).toMatchObject({ reads: 1, publications: 1, ordinary: 0, rootReads: 0, exports: 0 });
    }
    await settleChanges(page, expected);
    const captured = await page.evaluate(() => {
      const last = window.vditorInputTransactions.at(-1)!;
      const current = window.vditorEditorFixture.capture();
      return { markdown: last.markdown, matchesDisplay: last.html === current.html,
        matchesSelection: JSON.stringify(last.selection) === JSON.stringify(current.selection) };
    });
    expect(captured).toEqual({ markdown: expected, matchesDisplay: true, matchesSelection: true });
  }
});

interface ParagraphKeyboardResult {
  retainedParagraph: boolean;
  retainedText: boolean;
  focused: boolean;
  collapsed: boolean;
  anchor: number | null;
  focus: number | null;
  text: string | null;
  markdown: string;
  complete: string;
  markers: number;
  nativeHistory: boolean;
  selectionCalls: { removeAllRanges: number; addRange: number };
  keydowns: { trusted: boolean; key: string }[];
  inputs: { trusted: boolean; inputType: string; oneOriginalText: boolean }[];
  transactionMatchesDisplay: boolean;
  transactionMatchesSelection: boolean;
  changes: string[];
}

interface KeyupHTMLRead {
  key: string;
  trusted: boolean;
  rootHTMLReads: number;
}

declare global {
  interface Window {
    paragraphKeyboardProbe: { stop(): ParagraphKeyboardResult; restore(): void };
    keyupHTMLProbe: { stop(): KeyupHTMLRead[]; restore(): void };
  }
}

async function prepareKeyupHTMLProbe(page: Page) {
  await page.evaluate(() => {
    const root = window.vditorEditorFixture.element;
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
    const rows: KeyupHTMLRead[] = [];
    let current: KeyupHTMLRead | undefined;
    const capture = (event: KeyboardEvent) => {
      current = { key: event.key, trusted: event.isTrusted, rootHTMLReads: 0 };
    };
    const bubble = () => {
      if (current) rows.push(current);
      current = undefined;
    };
    Object.defineProperty(Element.prototype, 'innerHTML', { ...descriptor, get() {
      if (this === root && current) current.rootHTMLReads++;
      return descriptor.get!.call(this);
    } });
    root.addEventListener('keyup', capture, true);
    root.addEventListener('keyup', bubble);
    const restore = () => {
      Object.defineProperty(Element.prototype, 'innerHTML', descriptor);
      root.removeEventListener('keyup', capture, true);
      root.removeEventListener('keyup', bubble);
    };
    window.keyupHTMLProbe = { restore, stop() { restore(); return rows; } };
  });
}

test('real deletion keyups keep source and carets without reading root HTML', async ({ page }, testInfo) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await openEditor(page, 'Host\n');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const results = [];
  try {
    for (const blocks of [1, 40]) {
      for (const rich of [false, true]) {
        for (const key of ['Backspace', 'Delete']) {
          const target = (rich ? '**bold** *emphasis* ~~strike~~ [link](https://example.org) ' : 'Plain ') + 'ProbeZ';
          const prefix = Array.from({ length: blocks - 1 }, (_, index) => `Paragraph ${index}`).join('\n\n');
          const source = (prefix ? prefix + '\n\n' : '') + target + '\n';
          const expected = source.replace('ProbeZ', key === 'Backspace' ? 'ProbZ' : 'Probe');
          await page.evaluate(source => window.mountVditorFixture(source, false, true, true), source);
          await page.clock.runFor(1000);
          const beforeCaret = await page.evaluate(() => {
            const root = window.vditorEditorFixture.element;
            const paragraph = Array.from(root.querySelectorAll('p')).find(node => node.textContent!.includes('ProbeZ'))!;
            paragraph.scrollIntoView();
            root.focus({ preventScroll: true });
            const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
            for (let node; (node = walker.nextNode());) {
              const text = node as Text;
              const index = text.data.indexOf('ProbeZ');
              if (index < 0) continue;
              const offset = index + 'Probe'.length;
              getSelection()!.setBaseAndExtent(text, offset, text, offset);
              const range = document.createRange();
              range.selectNodeContents(paragraph); range.setEnd(text, offset);
              return range.toString().length;
            }
            throw new Error('Deletion target was not found');
          });
          await prepareKeyupHTMLProbe(page);
          await page.keyboard.press(key);
          await page.clock.runFor(1000);
          const result = await page.evaluate(() => {
            const keyups = window.keyupHTMLProbe.stop();
            const root = window.vditorEditorFixture.element;
            const selection = getSelection()!;
            const paragraph = selection.anchorNode?.parentElement?.closest('p');
            const point = (node: Node | null, offset: number) => {
              if (!node || !paragraph?.contains(node)) return null;
              const range = document.createRange();
              range.selectNodeContents(paragraph); range.setEnd(node, offset);
              return range.toString().length;
            };
            const captured = window.vditorEditorFixture.capture();
            const transaction = window.vditorInputTransactions.at(-1)!;
            return { keyups, markdown: window.vditorEditorFixture.getMarkdown(),
              complete: window.nativeIRFixture([{ html: root.innerHTML }])[0].expected,
              focused: document.activeElement === root, collapsed: selection.isCollapsed,
              anchor: point(selection.anchorNode, selection.anchorOffset), focus: point(selection.focusNode, selection.focusOffset),
              transactionMatchesDisplay: transaction.html === captured.html,
              transactionMatchesSelection: JSON.stringify(transaction.selection) === JSON.stringify(captured.selection) };
          });
          results.push({ blocks, rich, key, ...result });
          expect(result).toMatchObject({ markdown: expected, complete: expected, focused: true, collapsed: true,
            anchor: beforeCaret - Number(key === 'Backspace'), focus: beforeCaret - Number(key === 'Backspace'),
            transactionMatchesDisplay: true, transactionMatchesSelection: true });
        }
      }
    }
    await testInfo.attach('deletion-keyup-work.json', { contentType: 'application/json', body: Buffer.from(JSON.stringify(results, null, 2)) });
    for (const result of results) expect(result.keyups, JSON.stringify({ blocks: result.blocks, rich: result.rich, key: result.key }))
      .toEqual([{ key: result.key, trusted: true, rootHTMLReads: 0 }]);
  } finally { await page.evaluate(() => window.keyupHTMLProbe?.restore()); }
});

test('empty paragraph deletion keyups keep the placeholder without reading root HTML', async ({ page }, testInfo) => {
  await openEditor(page, 'Host\n');
  const results = [];
  try {
    for (const text of ['', '\n']) {
      for (const key of ['Backspace', 'Delete']) {
        await page.evaluate(text => {
          const root = window.vditorEditorFixture.element;
          const paragraph = document.createElement('p');
          paragraph.setAttribute('data-block', '0');
          paragraph.textContent = text;
          root.replaceChildren(paragraph);
          root.setAttribute('placeholder', 'Type here');
          root.focus();
          getSelection()!.setBaseAndExtent(paragraph, 0, paragraph, 0);
        }, text);
        await prepareKeyupHTMLProbe(page);
        await page.keyboard.up(key);
        const result = await page.evaluate(() => {
          const keyups = window.keyupHTMLProbe.stop();
          const root = window.vditorEditorFixture.element;
          return { keyups, html: root.innerHTML, empty: root.matches(':empty'),
            placeholder: getComputedStyle(root, '::before').content };
        });
        results.push({ text, key, ...result });
        expect(result).toMatchObject({ html: '', empty: true, placeholder: '"Type here"' });
      }
    }
    await testInfo.attach('empty-paragraph-keyup-work.json', { contentType: 'application/json', body: Buffer.from(JSON.stringify(results, null, 2)) });
    for (const result of results) expect(result.keyups, JSON.stringify({ text: result.text, key: result.key }))
      .toEqual([{ key: result.key, trusted: true, rootHTMLReads: 0 }]);
  } finally { await page.evaluate(() => window.keyupHTMLProbe?.restore()); }
});

async function prepareParagraphKeyboardProbe(page: Page, offset: number) {
  await page.evaluate(offset => {
    const root = window.vditorEditorFixture.element;
    const paragraph = root.querySelector('p')!;
    const text = paragraph.firstChild!;
    if (paragraph.childNodes.length !== 1 || text.nodeType !== Node.TEXT_NODE) {
      throw new Error('Expected one Text node in the real Lute paragraph');
    }
    root.focus();
    getSelection()!.setBaseAndExtent(text, offset, text, offset);
    const selectionCalls = { removeAllRanges: 0, addRange: 0 };
    const removeAllRanges = Selection.prototype.removeAllRanges;
    const addRange = Selection.prototype.addRange;
    Selection.prototype.removeAllRanges = function(this: Selection, ...args: Parameters<Selection['removeAllRanges']>) {
      selectionCalls.removeAllRanges++;
      return Reflect.apply(removeAllRanges, this, args);
    };
    Selection.prototype.addRange = function(this: Selection, ...args: Parameters<Selection['addRange']>) {
      selectionCalls.addRange++;
      return Reflect.apply(addRange, this, args);
    };
    const keydowns: ParagraphKeyboardResult['keydowns'] = [];
    const keydown = (event: KeyboardEvent) => keydowns.push({ trusted: event.isTrusted, key: event.key });
    const inputs: ParagraphKeyboardResult['inputs'] = [];
    const input = (event: Event) => {
      const native = event as InputEvent;
      inputs.push({ trusted: native.isTrusted, inputType: native.inputType,
        oneOriginalText: paragraph.parentNode === root && paragraph.childNodes.length === 1 && paragraph.firstChild === text });
    };
    root.addEventListener('keydown', keydown, true);
    root.addEventListener('input', input, true);
    const restore = () => {
      Selection.prototype.removeAllRanges = removeAllRanges;
      Selection.prototype.addRange = addRange;
      root.removeEventListener('keydown', keydown, true);
      root.removeEventListener('input', input, true);
    };
    window.paragraphKeyboardProbe = {
      restore,
      stop() {
        restore();
        const current = root.querySelector('p')!;
        const selection = getSelection()!;
        const point = (node: Node | null, offset: number) => {
          if (!node || !current.contains(node)) return null;
          const prefix = document.createRange();
          prefix.selectNodeContents(current); prefix.setEnd(node, offset);
          return prefix.toString().length;
        };
        const capture = window.vditorEditorFixture.capture();
        const transaction = window.vditorInputTransactions.at(-1);
        const markdown = window.vditorEditorFixture.getMarkdown();
        return { retainedParagraph: current === paragraph, retainedText: current.childNodes.length === 1 && current.firstChild === text,
          focused: document.activeElement === root, collapsed: selection.isCollapsed,
          anchor: point(selection.anchorNode, selection.anchorOffset), focus: point(selection.focusNode, selection.focusOffset),
          text: current.textContent, markdown, complete: window.nativeIRFixture([{ html: root.innerHTML }])[0].expected,
          markers: root.querySelectorAll('wbr, .vditor-wbr').length,
          nativeHistory: window.vditorProbeEngine.vditor.options.nativeHistory, selectionCalls, keydowns, inputs,
          transactionMatchesDisplay: transaction?.markdown === markdown && transaction.html === capture.html,
          transactionMatchesSelection: JSON.stringify(transaction?.selection) === JSON.stringify(capture.selection),
          changes: window.vditorEditorChanges.slice() };
      },
    };
  }, offset);
}

for (const sharedHistory of [true, false]) {
  test(`real plain paragraph keys ${sharedHistory ? 'keep Unicode carets and eligible nodes with shared history' : 'keep native replacement for a middle insertion'}`, async ({ page }, testInfo) => {
    await enableDispatchProbe(page);
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await openEditor(page, 'Host\n');
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    const source = 'A中文😀e\u0301Z\n';
    const cases = [
      { label: 'insert/start', key: 'x', offset: 0, text: 'xA中文😀e\u0301Z', caret: 1, inputType: 'insertText', retain: false },
      { label: 'insert/middle', key: 'x', offset: 5, text: 'A中文😀xe\u0301Z', caret: 6, inputType: 'insertText', retain: true },
      { label: 'insert/end', key: 'x', offset: 8, text: 'A中文😀e\u0301Zx', caret: 9, inputType: 'insertText', retain: true },
      { label: 'backspace/first', key: 'Backspace', offset: 1, text: '中文😀e\u0301Z', caret: 0, inputType: 'deleteContentBackward', retain: true },
      { label: 'backspace/middle', key: 'Backspace', offset: 5, text: 'A中文e\u0301Z', caret: 3, inputType: 'deleteContentBackward', retain: true },
      { label: 'backspace/last', key: 'Backspace', offset: 8, text: 'A中文😀e\u0301', caret: 7, inputType: 'deleteContentBackward', retain: true },
      { label: 'delete/first', key: 'Delete', offset: 0, text: '中文😀e\u0301Z', caret: 0, inputType: 'deleteContentForward', retain: false },
      { label: 'delete/middle', key: 'Delete', offset: 3, text: 'A中文e\u0301Z', caret: 3, inputType: 'deleteContentForward', retain: true },
      { label: 'delete/last', key: 'Delete', offset: 7, text: 'A中文😀e\u0301', caret: 7, inputType: 'deleteContentForward', retain: true },
    ];
    const observed: { label: string; result: ParagraphKeyboardResult }[] = [];
    try {
      for (const example of sharedHistory ? cases : cases.filter(example => example.label === 'insert/middle')) {
        await page.evaluate(({ source, sharedHistory }) => window.mountVditorFixture(source, false, true, sharedHistory), { source, sharedHistory });
        await page.clock.runFor(1000);
        await prepareParagraphKeyboardProbe(page, example.offset);
        await page.keyboard.press(example.key);
        await page.clock.runFor(1000);
        const result = await page.evaluate(() => window.paragraphKeyboardProbe.stop());
        observed.push({ label: example.label, result });
        const expected = example.text + '\n';
        const retains = sharedHistory && example.retain;
        expect(result, example.label).toMatchObject({ retainedParagraph: retains, focused: true, collapsed: true,
          anchor: example.caret, focus: example.caret, text: example.text, markdown: expected, complete: expected,
          markers: 0, nativeHistory: !sharedHistory, transactionMatchesDisplay: true, changes: [expected] });
        expect(result.inputs, example.label).toHaveLength(1);
        expect(result.keydowns, example.label).toEqual([{ trusted: true, key: example.key }]);
        expect(result.inputs[0].inputType, example.label).toBe(example.inputType);
        if (sharedHistory) expect(result.transactionMatchesSelection, example.label).toBe(true);
        if (retains) {
          expect(result.inputs[0].trusted, example.label).toBe(true);
          expect(result.retainedText, example.label).toBe(true);
          expect(result.inputs[0].oneOriginalText, example.label).toBe(true);
          expect(result.selectionCalls, example.label).toEqual({ removeAllRanges: 0, addRange: 0 });
        } else {
          expect(result.selectionCalls.removeAllRanges, example.label).toBeGreaterThan(0);
          expect(result.selectionCalls.addRange, example.label).toBeGreaterThan(0);
        }
      }
    } finally {
      await page.evaluate(() => window.paragraphKeyboardProbe?.restore());
      await testInfo.attach('native-selection-calls', { contentType: 'application/json', body: Buffer.from(JSON.stringify(observed, null, 2)) });
    }
  });
}

test('real syntax-forming input still replaces the paragraph and repairs selection with shared history', async ({ page }, testInfo) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const editor = await openEditor(page, 'Host\n');
  await page.evaluate(() => window.mountVditorFixture('`code\n', false, true, true));
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await prepareParagraphKeyboardProbe(page, 5);
  try {
    await page.keyboard.press('`');
    await page.clock.runFor(1000);
    const result = await page.evaluate(() => window.paragraphKeyboardProbe.stop());
    await testInfo.attach('syntax-selection-calls', { contentType: 'application/json', body: Buffer.from(JSON.stringify(result, null, 2)) });
    expect(result).toMatchObject({ retainedParagraph: false, retainedText: false, focused: true, collapsed: true,
      markdown: '`code`\n', complete: '`code`\n', markers: 0, nativeHistory: false,
      transactionMatchesDisplay: true, transactionMatchesSelection: true });
    expect(result.inputs).toEqual([{ trusted: true, inputType: 'insertText', oneOriginalText: true }]);
    expect(result.keydowns).toEqual([{ trusted: true, key: '`' }]);
    expect(result.selectionCalls.removeAllRanges).toBeGreaterThan(0);
    expect(result.selectionCalls.addRange).toBeGreaterThan(0);
    await expect(editor.locator('code')).toHaveText('code');
  } finally { await page.evaluate(() => window.paragraphKeyboardProbe.restore()); }
});

test('generated local paragraph input keeps definitions and exact UTF-16 carets through real Lute', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await openEditor(page, 'Host\n');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const cases: ParagraphInputCase[] = [];
  const contexts = ['none', 'single', 'multiple'] as const;
  for (const inputType of ['insertText', 'deleteContentBackward', 'deleteContentForward']) {
    for (const text of ['Alpha', '中文', 'A😀e\u0301中Z', 'A & < B', 'closing ] text']) {
      for (let offset = 0; offset <= text.length; offset++) {
        if (offset > 0 && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset] ?? '')) continue;
        for (const split of [false, true]) {
          const parts = split ? [text.slice(0, offset), '', text.slice(offset)] : [text];
          const point = split ? { node: 2, offset: 0 } : { node: 0, offset };
          cases.push({ label: `${inputType}/${JSON.stringify(text)}/${offset}/${split ? 'split' : 'text'}`,
            text, parts, point, expectedOffset: offset, inputType,
            definitions: contexts[(offset + Number(split)) % contexts.length], path: 'local' });
        }
      }
      const parts = [text.slice(0, 1), '', text.slice(1)];
      for (const offset of [0, 1, 2, 3]) {
        cases.push({ label: `${inputType}/${JSON.stringify(text)}/paragraph/${offset}`, text, parts, point: { offset },
          expectedOffset: parts.slice(0, offset).join('').length, inputType, definitions: 'multiple', path: 'local' });
      }
    }
    cases.push({ label: `${inputType}/ordered list marker boundary`, text: '1. Item', point: { node: 0, offset: 2 },
      expectedOffset: 2, inputType, definitions: 'multiple', path: 'local' });
  }
  const results = await paragraphInputChecks(page, cases);
  expect(results).toHaveLength(cases.length);
  for (const [index, result] of results.entries()) {
    const example = cases[index];
    expect(result.calls, result.label).toHaveLength(1);
    expect(result.calls[0], result.label).toMatchObject({ targetIntact: true, definitionsAttached: true,
      nodes: ['P'], attributes: [['data-block', '0']], text: example.text,
      markerOffsets: [example.expectedOffset], markerAttributes: [[]] });
    expect(result.calls[0].childKinds.every(kind => kind === '#text' || kind === 'WBR'), result.label).toBe(true);
    expect(result.calls[0].html, result.label).not.toContain('defs-block');
    expect(result.calls[0].html, result.label).not.toContain('footnotes-block');
    expect(result, result.label).toMatchObject({ text: example.text, offset: example.expectedOffset,
      collapsed: true, originalReplaced: true, siblingsKept: true, definitionsKept: true, markers: 0 });
  }
});

test('generated local paragraph refusals retain the real legacy conversion with definition context', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await openEditor(page, 'Host\n');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const cases: ParagraphInputCase[] = [];
  for (const boundary of ['attribute', 'missing-block', 'wrong-block', 'namespaced-block', 'inline', 'comment', 'br', 'wbr', 'nested', 'selection', 'root'] as const) {
    cases.push({ label: boundary, text: 'Plain text', point: { node: 0, offset: boundary === 'root' ? 1 : 2 },
      inputType: 'insertText', boundary, definitions: 'multiple', path: 'legacy' });
  }
  for (const inputType of ['insertParagraph', 'insertReplacementText', 'insertCompositionText', 'historyUndo', undefined]) {
    cases.push({ label: 'event/' + inputType, text: 'Plain text', point: { node: 0, offset: 2 },
      inputType, definitions: 'single', path: 'legacy' });
  }
  cases.push({ label: 'composing event', text: 'Plain text', point: { node: 0, offset: 2 },
    inputType: 'insertText', composing: true, definitions: 'single', path: 'legacy' });
  for (const inputType of ['insertText', 'deleteContentBackward', 'deleteContentForward']) {
    for (const text of ['Opening [ marker', '[ref][key-a]', 'Foot[^note-a]', '[[Target]]']) {
      cases.push({ label: `${inputType}/${text}`, text, point: { node: 0, offset: 2 },
        inputType, definitions: 'multiple', path: 'legacy' });
    }
    for (const text of ['**bold**', '*italic*', '`code`', '~~deleted~~', '# Heading', '> Quote', '- Item', '1. Item', 'First\n\nSecond']) {
      cases.push({ label: `${inputType}/${text}`, text, point: { node: 0, offset: text === '1. Item' ? text.length : 2 },
        inputType, definitions: 'multiple', path: 'spin-decline' });
    }
  }
  const results = await paragraphInputChecks(page, cases);
  for (const [index, result] of results.entries()) {
    const example = cases[index];
    expect(result.calls, result.label).toHaveLength(example.path === 'legacy' ? 1 : 2);
    if (example.path === 'spin-decline') {
      expect(result.calls[0], result.label).toMatchObject({ targetIntact: true, definitionsAttached: true });
      expect(result.calls[0].html, result.label).not.toContain('defs-block');
      expect(result.calls[0].html, result.label).not.toContain('footnotes-block');
    }
    const legacy = result.calls.at(-1)!;
    expect(legacy.html, result.label).toContain('data-type="link-ref-defs-block"');
    expect(legacy.html, result.label).toContain('data-type="footnotes-block"');
    if (example.boundary !== 'root') expect(legacy.definitionsAttached, result.label).toBe(false);
    expect(result.originalReplaced, result.label).toBe(true);
  }
});

test('local paragraph input keeps expansion cleanup preview ToC captions and hints', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const result = await page.evaluate(() => {
    const engine = window.vditorProbeEngine.vditor;
    const root = window.vditorEditorFixture.element;
    const template = document.createElement('template');
    template.innerHTML = engine.lute.Md2VditorIRDOM('## Updated heading\n\nTarget\n\n![alt](/fixture-image.svg "Caption")\n\n```text\nCode\n```\n');
    root.replaceChildren(...template.content.childNodes);
    const target = Array.from(root.children).find(node => node.tagName === 'P' && node.textContent === 'Target')!;
    const heading = root.querySelector('h2')!;
    heading.classList.add('vditor-ir__node--expand');
    const toc = document.createElement('div'); toc.setAttribute('data-type', 'toc-block'); toc.textContent = 'Stale'; root.prepend(toc);
    const previews = Array.from(root.querySelectorAll('.vditor-ir__preview'));
    for (const preview of previews) preview.setAttribute('data-render', '2');
    const image = root.querySelector('[data-type="img"]')!;
    image.classList.remove('vditor-image'); image.removeAttribute('data-image-caption');
    const siblings = Array.from(root.children).filter(node => node !== target);
    const spin = engine.lute.SpinVditorIRDOM;
    const hint = engine.hint.render;
    const imageCaption = engine.options.preview.markdown.imageCaption;
    const calls: string[] = [];
    let hints = 0;
    engine.lute.SpinVditorIRDOM = function(html) { calls.push(html); return spin.call(this, html); };
    engine.hint.render = function(vditor) { hints++; return hint.call(this, vditor); };
    engine.options.preview.markdown.imageCaption = true;
    root.focus();
    getSelection()!.setBaseAndExtent(target.firstChild!, 3, target.firstChild!, 3);
    try {
      root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      return { calls, hints, targetReplaced: !target.isConnected, siblingsKept: siblings.every(node => node.parentNode === root),
        expansions: root.querySelectorAll('.vditor-ir__node--expand').length, toc: toc.textContent,
        tocTargets: Array.from(toc.querySelectorAll('[data-target-id]'), node => node.getAttribute('data-target-id')), headingId: heading.id,
        caption: image.getAttribute('data-image-caption'), previews: previews.map(node => node.getAttribute('data-render')) };
    } finally {
      engine.lute.SpinVditorIRDOM = spin; engine.hint.render = hint;
      engine.options.preview.markdown.imageCaption = imageCaption;
    }
  });
  expect(result.calls[0]).toBe('<p data-block="0">Tar<wbr>get</p>');
  expect(result).toMatchObject({ hints: 1, targetReplaced: true, siblingsKept: true, expansions: 0, caption: 'Caption' });
  expect(result.toc).toContain('Updated heading');
  expect(result.toc).not.toContain('Stale');
  expect(result.headingId).not.toBe('');
  expect(result.tocTargets).toEqual([result.headingId]);
  expect(result.previews.length).toBeGreaterThan(0);
  expect(result.previews.every(value => value === '1')).toBe(true);
});

for (const blocks of [1, 1600]) {
  test(`document transaction hook edits ${blocks} marked blocks without Markdown export`, async ({ page }) => {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    const markdown = Array.from({ length: blocks }, (_, index) => `Block ${index} **bold** tail`).join('\n\n') + '\n';
    await openEditor(page, markdown);
    await page.evaluate(async markdown => {
      window.vditorEditorFixture.destroy();
      const url = '/static/vditor/index.js';
      const { default: Vditor } = await import(url);
      const calls: { text: string | null; offset: number; focused: boolean }[] = [];
      let exports = 0;
      let rootReads = 0;
      let ordinary = 0;
      const engine = new Vditor(document.querySelector('#fixture-editor'), {
        cdn: '/static/vditor', mode: 'ir', value: markdown, nativeHistory: false,
        cache: { enable: false }, counter: { enable: false }, toolbar: [], icon: '',
        preview: { hljs: { enable: false }, markdown: { autoSpace: false, fixTermTypo: false } },
        input: () => { ordinary++; },
        dispatchIRTransaction: () => {
          const selection = getSelection()!;
          const prefix = document.createRange();
          prefix.selectNodeContents(engine.vditor.ir.element);
          prefix.setEnd(selection.anchorNode!, selection.anchorOffset);
          const text = prefix.toString();
          calls.push({ text, offset: text.length, focused: document.activeElement === engine.vditor.ir.element });
        },
      });
      await engine.ready;
      const root = engine.vditor.ir.element;
      const convert = engine.vditor.lute.VditorIRDOM2Md.bind(engine.vditor.lute);
      const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
      engine.vditor.lute.VditorIRDOM2Md = (html: string) => { exports++; return convert(html); };
      window.transactionOnlyFixture = {
        snapshot: () => ({ calls: calls.map(call => ({ ...call })), exports, rootReads, ordinary }),
        markdown: () => engine.getValue(),
        destroy: () => { engine.destroy(); },
      };
      await new Promise(resolve => setTimeout(resolve, 1000));
      calls.length = 0;
      exports = 0;
      ordinary = 0;
      Object.defineProperty(root, 'innerHTML', { configurable: true, get() {
        rootReads++;
        return innerHTML.get!.call(this);
      }, set(value) { innerHTML.set!.call(this, value); } });
      root.focus();
      const target = root.querySelector('p')!.firstChild!;
      getSelection()!.setBaseAndExtent(target, 3, target, 3);
    }, markdown);
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    await page.keyboard.insertText('x');
    await page.clock.runFor(1000);
    const typed = await page.evaluate(() => window.transactionOnlyFixture.snapshot());
    expect(typed.calls.length).toBeGreaterThan(0);
    for (const call of typed.calls) expect(call).toEqual({ text: 'Blox', offset: 4, focused: true });
    expect(typed).toMatchObject({ exports: 0, rootReads: 0, ordinary: 0 });
    const exported = await page.evaluate(() => ({ markdown: window.transactionOnlyFixture.markdown(),
      work: window.transactionOnlyFixture.snapshot() }));
    expect(exported.markdown).toBe(markdown.replace('Block 0 ', 'Bloxck 0 '));
    expect(exported.work).toMatchObject({ exports: 1, rootReads: 1, ordinary: 0 });
    expect(exported.work.calls).toEqual(typed.calls);
    await page.evaluate(() => window.transactionOnlyFixture.destroy());
  });
}

test('vendor transaction dispatch needs no Markdown result and checks all consumer gate combinations', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'A\n');
  const checks = await page.evaluate(async () => {
    await window.mountVditorFixture('A\n', false, true, true);
    const engine = window.vditorProbeEngine.vditor;
    const options = engine.options;
    const root = window.vditorEditorFixture.element;
    const saved = { hook: options.dispatchIRTransaction, input: options.input, nativeHistory: options.nativeHistory,
      counter: options.counter.enable, cache: options.cache.enable, devtools: engine.devtools };
    const ordinary: string[] = [];
    let hookCalls = 0;
    let cleanAtHook = false;
    const run = () => {
      window.vendorDispatchProbe.start();
      let body: string | undefined;
      let error: string | undefined;
      try { body = window.dispatchVendorInput(); }
      catch (failure) { error = (failure as Error).message; }
      return { body, error, ...window.vendorDispatchProbe.stop() };
    };
    try {
      options.input = body => { ordinary.push(body); };
      const paragraph = root.querySelector('p')!;
      paragraph.style.setProperty('--dispatch-probe', '1');
      paragraph.style.removeProperty('--dispatch-probe');
      options.dispatchIRTransaction = () => { hookCalls++; cleanAtHook = !root.querySelector('[style=""]'); };
      const handled = run();
      window.vditorEditorFixture.setMarkdown('');
      const empty = run();
      window.vditorEditorFixture.setMarkdown('A\n');
      options.dispatchIRTransaction = undefined;
      const absent = run();
      options.dispatchIRTransaction = () => { hookCalls++; throw new Error('dispatch failure'); };
      const failed = run();
      options.dispatchIRTransaction = () => { hookCalls++; };
      const gates = [];
      for (let mask = 1; mask < 16; mask++) {
        options.nativeHistory = Boolean(mask & 1);
        options.counter.enable = Boolean(mask & 2);
        options.cache.enable = Boolean(mask & 4);
        engine.devtools = mask & 8 ? {} : undefined;
        gates.push({ mask, ...run() });
      }
      return { handled, empty, absent, failed, gates, ordinary, hookCalls, cleanAtHook };
    } finally {
      options.dispatchIRTransaction = saved.hook;
      options.input = saved.input;
      options.nativeHistory = saved.nativeHistory;
      options.counter.enable = saved.counter;
      options.cache.enable = saved.cache;
      engine.devtools = saved.devtools;
    }
  });
  for (const result of [checks.handled, checks.empty]) {
    expect(result.body).toBeUndefined();
    expect(result).toMatchObject({ ordinary: 0, rootReads: 0, exports: 0 });
  }
  expect(checks.cleanAtHook).toBe(true);
  for (const result of [checks.absent, ...checks.gates]) {
    expect(result).toMatchObject({ body: 'A\n', ordinary: 1, rootReads: 1, exports: 1 });
  }
  expect(checks.failed).toMatchObject({ error: 'dispatch failure', ordinary: 0, rootReads: 0, exports: 0 });
  expect(checks.hookCalls).toBe(3);
  expect(checks.ordinary).toEqual(Array(16).fill('A\n'));
  expect(checks.gates.map(gate => gate.mask)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1));
});

test('delayed transaction exports current Markdown when its callback enables the cache', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await openEditor(page, 'A\n');
  await page.evaluate(() => window.mountVditorFixture('A\n', false, true, true));
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.evaluate(() => {
    const engine = window.vditorProbeEngine;
    const options = engine.vditor.options;
    const hook = options.dispatchIRTransaction;
    const cache = options.cache;
    const key = 'coral-transaction-cache-test';
    let calls = 0;
    const values: string[] = [];
    localStorage.removeItem(key);
    options.cache = { enable: false, id: key, after: value => { values.push(value); } };
    options.dispatchIRTransaction = () => { calls++; engine.enableCache(); };
    window.transactionCacheFixture = {
      snapshot: () => ({ calls, values: [...values], cached: localStorage.getItem(key) }),
      restore: () => { options.dispatchIRTransaction = hook; options.cache = cache; localStorage.removeItem(key); },
    };
    window.vendorDispatchProbe.start();
    window.scheduleVendorInput();
  });
  await page.clock.runFor(1000);
  const result = await page.evaluate(() => {
    const result = { ...window.transactionCacheFixture.snapshot(), work: window.vendorDispatchProbe.stop() };
    window.transactionCacheFixture.restore();
    return result;
  });
  expect(result).toMatchObject({ calls: 1, values: ['A\n'], cached: 'A\n' });
  expect(result.work).toMatchObject({ ordinary: 0, rootReads: 1, exports: 1 });
  expect(result.work.calls).toHaveLength(1);
});

test('vendor transaction keeps its callback when synchronous style cleanup removes the option', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'A\n');
  const result = await page.evaluate(async () => {
    await window.mountVditorFixture('A\n', false, true, true);
    const options = window.vditorProbeEngine.vditor.options;
    const saved = options.dispatchIRTransaction;
    let calls = 0;
    options.dispatchIRTransaction = () => { calls++; };
    customElements.define('transaction-style-probe', class extends HTMLElement {
      static observedAttributes = ['style'];
      attributeChangedCallback(_name: string, _before: string | null, after: string | null) {
        if (after === null) options.dispatchIRTransaction = undefined;
      }
    });
    const probe = document.createElement('transaction-style-probe');
    probe.style.setProperty('--transaction-probe', '1');
    probe.style.removeProperty('--transaction-probe');
    window.vditorEditorFixture.element.append(probe);
    window.vendorDispatchProbe.start();
    try {
      const body = window.dispatchVendorInput();
      return { calls, body, hook: typeof options.dispatchIRTransaction, work: window.vendorDispatchProbe.stop() };
    } finally {
      probe.remove();
      options.dispatchIRTransaction = saved;
    }
  });
  expect(result.calls).toBe(1);
  expect(result.body).toBeUndefined();
  expect(result.hook).toBe('undefined');
  expect(result.work).toMatchObject({ ordinary: 0, rootReads: 0, exports: 0 });
});

test('vendor transactions retain exact original source and reentrant edits without a body result', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(async () => {
    const examples = [
      { original: '\uFEFF---\r\ntitle: Note\r\n---\r\n \t\r\nA\r\n',
        edited: '\uFEFF---\r\ntitle: Note\r\n---\r\n \t\r\nChanged\r\n' },
      { original: '---\ntitle: Note\n---\n\nA\r\n\r\nB\r\n',
        edited: '---\ntitle: Note\n---\n\nChanged\n' },
      { original: '', edited: 'Changed' },
    ];
    const results = [];
    for (const example of examples) {
      await window.mountVditorFixture(example.original, false, true, true);
      const adapter = window.vditorEditorFixture;
      const originalHTML = adapter.element.innerHTML;
      window.vendorDispatchProbe.start();
      const unchanged = window.dispatchVendorInput();
      const originalSource = window.vditorInputTransactions.at(-1)!.markdown;
      adapter.element.innerHTML = '<p>Changed</p>';
      const edited = window.dispatchVendorInput();
      const editedSource = window.vditorInputTransactions.at(-1)!.markdown;
      adapter.element.innerHTML = originalHTML;
      const restored = window.dispatchVendorInput();
      const restoredSource = window.vditorInputTransactions.at(-1)!.markdown;
      const work = window.vendorDispatchProbe.stop();
      results.push({ example, unchanged, originalSource, edited, editedSource, restored, restoredSource, work });
    }
    await window.mountVditorFixture('Captured\n', false, true, true);
    window.vditorTransactionAction = () => {
      window.vditorTransactionAction = undefined;
      window.vditorEditorFixture.setMarkdown('Replacement\n');
    };
    const reentrantBody = window.dispatchVendorInput();
    return { results, reentrantBody, reentrantSource: window.vditorInputTransactions.at(-1)!.markdown,
      afterReentrant: window.vditorEditorFixture.getMarkdown() };
  });
  for (const result of checks.results) {
    expect(result.unchanged).toBeUndefined();
    expect(result.originalSource).toBe(result.example.original);
    expect(result.edited).toBeUndefined();
    expect(result.editedSource).toBe(result.example.edited);
    expect(result.restored).toBeUndefined();
    expect(result.restoredSource).toBe(result.example.original);
    expect(result.work.calls).toHaveLength(3);
    for (const call of result.work.calls) {
      expect(call).toMatchObject({ reads: 1, publications: 1, ordinary: 0, rootReads: 0, exports: 0 });
    }
  }
  expect(checks.reentrantBody).toBeUndefined();
  expect(checks).toMatchObject({ reentrantSource: 'Captured\n', afterReentrant: 'Replacement\n' });
});

test('vendor dispatch cleans empty styles before real rendering and retains complete fallback', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(async () => {
    let armed = false;
    let renders = 0;
    let dirtyRenders = 0;
    await window.mountVditorFixture('Inline $x$.\n\nA\n', { language() {
      if (armed) {
        renders++;
        const root = window.vditorEditorFixture.element;
        if (root.querySelector('[style=""]')) {
          dirtyRenders++;
          root.querySelector('p:last-child')!.textContent = 'WRONG';
        }
      }
      return 'en';
    } }, true, true);
    const root = window.vditorEditorFixture.element;
    const paragraph = root.querySelector<HTMLElement>('p:last-child')!;
    paragraph.style.setProperty('--dispatch-probe', '1');
    paragraph.style.removeProperty('--dispatch-probe');
    const emptyStyleBefore = paragraph.getAttribute('style');
    armed = true;
    window.dispatchVendorInput();
    const renderedSource = window.vditorInputTransactions.at(-1)!.markdown;
    const emptyStyleAfter = paragraph.getAttribute('style');
    await window.mountVditorFixture('Plain\n', false, true, true);
    const adapter = window.vditorEditorFixture;
    const plain = adapter.element.querySelector('p')!;
    window.vendorDispatchProbe.start();
    window.dispatchVendorInput();
    const first = window.vditorInputTransactions.at(-1)!.markdown;
    plain.setAttribute('data-unknown', 'probe');
    window.dispatchVendorInput();
    const unsupportedAttribute = window.vditorInputTransactions.at(-1)!.markdown;
    const unsupportedHTML = window.vditorInputTransactions.at(-1)!.html;
    plain.removeAttribute('data-unknown');
    window.dispatchVendorInput();
    const recovered = window.vditorInputTransactions.at(-1)!.markdown;
    const quote = document.createElement('blockquote');
    quote.innerHTML = '<p>Quoted</p>';
    adapter.element.append(quote);
    window.dispatchVendorInput();
    const quoted = window.vditorInputTransactions.at(-1)!.markdown;
    quote.remove();
    window.dispatchVendorInput();
    const unquoted = window.vditorInputTransactions.at(-1)!.markdown;
    (plain.firstChild as Text).appendData('x');
    window.dispatchVendorInput();
    const resumed = window.vditorInputTransactions.at(-1)!.markdown;
    const work = window.vendorDispatchProbe.stop();
    return { renderedSource, renders, dirtyRenders, emptyStyleBefore, emptyStyleAfter,
      first, unsupportedAttribute, unsupportedHTML, recovered, quoted, unquoted, resumed, work };
  });
  expect(checks).toMatchObject({ renderedSource: 'Inline $x$.\n\nA\n',
    dirtyRenders: 0, emptyStyleBefore: '', emptyStyleAfter: null, first: 'Plain\n', unsupportedAttribute: 'Plain\n',
    recovered: 'Plain\n', quoted: 'Plain\n\n> Quoted\n', unquoted: 'Plain\n', resumed: 'Plainx\n' });
  expect(checks.renders).toBeGreaterThan(0);
  expect(checks.unsupportedHTML).toContain('data-unknown="probe"');
  expect(checks.work.calls).toHaveLength(6);
  for (const index of [0, 2, 4, 5]) {
    expect(checks.work.calls[index]).toMatchObject({ reads: 1, publications: 1, ordinary: 0, rootReads: 0, exports: 0 });
  }
  for (const index of [1, 3]) {
    expect(checks.work.calls[index]).toMatchObject({ reads: 1, publications: 1, ordinary: 0 });
    expect(checks.work.calls[index].exports).toBeGreaterThan(0);
  }
});

test('real leading and trailing spaces use one shared capture per vendor dispatch', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const original = 'First\n\nLast\n';
  const editor = await openEditor(page, original);
  await page.evaluate(markdown => window.mountVditorFixture(markdown, false, true, true), original);
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  for (const edge of ['start', 'end'] as const) {
    const before = await editor.evaluate(root => root.innerHTML);
    await editor.locator('p').first().evaluate((paragraph, edge) => {
      paragraph.closest<HTMLElement>('[contenteditable="true"]')!.focus();
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.collapse(edge === 'start');
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }, edge);
    await page.evaluate(() => window.vendorDispatchProbe.start());
    await page.keyboard.insertText(' ');
    const result = await page.evaluate(() => ({ work: window.vendorDispatchProbe.stop(),
      changes: window.vditorEditorChanges, transaction: window.vditorInputTransactions.at(-1)!,
      html: window.vditorEditorFixture.element.innerHTML }));
    expect(result.html).not.toBe(before);
    expect(result.work).toMatchObject({ exports: 0, ordinary: 0, rootReads: 0 });
    expect(result.work.calls).toHaveLength(1);
    expect(result.work.calls[0]).toMatchObject({ reads: 1, publications: 1, ordinary: 0, rootReads: 0, exports: 0 });
    const expected = edge === 'start' ? original : 'First \n\nLast\n';
    expect(result.transaction.markdown).toBe(expected);
    expect(result.changes).toEqual(edge === 'start' ? [] : [expected]);
  }
});

test('input-disabled resets stay lazy and destroying shared input clears the vendor hook', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const editor = await openEditor(page, 'Host\n');
  const nativeOnly = await page.evaluate(async () => {
    await window.mountVditorFixture('Native\n');
    const native = typeof window.vditorProbeEngine.vditor.options.dispatchIRTransaction;
    await window.mountVditorFixture('No transactions\n', false, false, true);
    return { native, withoutTransactions: typeof window.vditorProbeEngine.vditor.options.dispatchIRTransaction };
  });
  expect(nativeOnly).toEqual({ native: 'undefined', withoutTransactions: 'undefined' });
  await page.evaluate(() => window.mountVditorFixture('Shared\n', false, true, true));
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.evaluate(() => {
    window.vendorDispatchProbe.start();
    window.vditorEditorFixture.setMarkdown('Reset\n');
  });
  await page.clock.runFor(1000);
  const reset = await page.evaluate(() => window.vendorDispatchProbe.stop());
  expect(reset).toMatchObject({ reads: 0, publications: 0, ordinary: 0, calls: [] });
  await page.evaluate(() => window.vendorDispatchProbe.start());
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' pending');
  const destroyed = await page.evaluate(() => {
    const publications = window.vditorInputTransactions.length;
    window.vditorEditorFixture.destroy();
    return { publications, hook: typeof window.vditorProbeEngine.vditor.options.dispatchIRTransaction,
      remaining: window.vditorPendingTimeouts() };
  });
  await page.clock.runFor(1000);
  const after = await page.evaluate(() => ({ publications: window.vditorInputTransactions.length,
    work: window.vendorDispatchProbe.stop(), history: window.vditorSharedHistoryCalls }));
  expect(destroyed).toMatchObject({ hook: 'undefined', remaining: 0 });
  expect(after.publications).toBe(destroyed.publications);
  expect(after.work.calls).toEqual([]);
  expect(after.history).toEqual({ undo: 0, redo: 0 });
  await expect(editor).toHaveCount(0);
});

test('legacy space input keeps its callback reference across synchronous style cleanup', async ({ page }) => {
  await enableDispatchProbe(page);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const editor = await openEditor(page, 'First\n');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  for (const edge of ['start', 'end'] as const) {
    await page.evaluate(() => window.mountVditorFixture('First\n'));
    await editor.locator('p').evaluate((paragraph, edge) => {
      const options = window.vditorProbeEngine.vditor.options;
      const counts = { old: 0, replacement: 0, cleanup: 0 };
      const probeWindow = window as typeof window & { legacySpaceCalls: typeof counts };
      probeWindow.legacySpaceCalls = counts;
      options.input = () => { counts.old++; };
      if (!customElements.get('dispatch-style-probe')) {
        customElements.define('dispatch-style-probe', class extends HTMLElement {
          static observedAttributes = ['style'];
          attributeChangedCallback(_name: string, _before: string | null, after: string | null) {
            if (after !== null) return;
            const current = (window as typeof probeWindow).legacySpaceCalls;
            current.cleanup++;
            window.vditorProbeEngine.vditor.options.input = () => { current.replacement++; };
          }
        });
      }
      const probe = document.createElement('dispatch-style-probe');
      probe.style.setProperty('--dispatch-probe', '1');
      probe.style.removeProperty('--dispatch-probe');
      paragraph.append(probe);
      paragraph.closest<HTMLElement>('[contenteditable="true"]')!.focus();
      const range = document.createRange();
      range.setStart(paragraph.firstChild!, edge === 'start' ? 0 : paragraph.firstChild!.textContent!.length);
      range.collapse(true);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }, edge);
    await page.keyboard.insertText(' ');
    const counts = await page.evaluate(() => (window as typeof window & {
      legacySpaceCalls: { old: number; replacement: number; cleanup: number };
    }).legacySpaceCalls);
    expect(counts).toEqual({ old: 1, replacement: 0, cleanup: 1 });
  }
});

test('empty-record input captures publish current Unicode selections without replacing source identity', async ({ page }) => {
  const editor = await openEditor(page, 'Host\n');
  const checks = await editor.evaluate(root => {
    const fixture = window.inputCaptureFixture;
    const selection = getSelection()!;
    root.innerHTML = '<p>A😀é中</p><p>Last中文</p>';
    const first = root.firstChild!.firstChild as Text;
    const tail = first.splitText(3);
    root.firstChild!.insertBefore(document.createTextNode(''), first);
    const last = root.lastChild!.firstChild!;
    selection.removeAllRanges();
    fixture.start();
    const initial = fixture.capture();
    const results: { capture: InputCaptureCheck; expected: InputCaptureCheck['selection'] }[] = [];
    for (let offset = 0; offset <= 6; offset++) {
      const node = offset <= 3 ? first : tail;
      const local = offset <= 3 ? offset : offset - 3;
      const start = { path: [0, 0], offset };
      const end = { path: [1, 0], offset: 3 };
      if (offset % 2) selection.setBaseAndExtent(last, 3, node, local);
      else selection.setBaseAndExtent(node, local, last, 3);
      results.push({ capture: fixture.capture(), expected: offset % 2 ? { anchor: end, focus: start } : { anchor: start, focus: end } });
    }
    selection.setBaseAndExtent(root, 2, root, 0);
    results.push({ capture: fixture.capture(), expected: { anchor: { path: [], offset: 2 }, focus: { path: [], offset: 0 } } });
    selection.removeAllRanges();
    results.push({ capture: fixture.capture(), expected: undefined });
    const outside = document.createTextNode('Outside');
    document.body.append(outside);
    try {
      selection.setBaseAndExtent(first, 1, outside, 1);
      results.push({ capture: fixture.capture(), expected: undefined });
    } finally { outside.remove(); }
    return { initial, results };
  });
  expect(checks.initial.sourceVersion).toEqual(expect.any(Number));
  for (const { capture, expected } of checks.results) {
    expect(capture).toMatchObject({ markdown: 'A😀é中\n\nLast中文\n', sourceVersion: checks.initial.sourceVersion,
      modelReads: 1, rawStringifications: 0, rootClones: 0, rootHTMLReads: 0, baseMatches: true,
      baseLengthMatches: true, displayIsSupplied: true });
    expect(capture.html).toBe(checks.initial.html);
    expect(capture.selection).toEqual(expected);
  }
});

test('source identity memo reuses only current immutable source across display and discarded captures', async ({ page }) => {
  const editor = await openEditor(page, 'First😀\n\nLast中文\n');
  const checks = await editor.evaluate(root => {
    const adapter = window.vditorEditorFixture;
    const fixture = window.inputCaptureFixture;
    root.innerHTML = '<p>First😀</p><p>Last中文</p>';
    getSelection()!.setBaseAndExtent(root.firstChild!.firstChild!, 2, root.firstChild!.firstChild!, 2);
    fixture.start();
    const first = fixture.capture();
    const repeated = fixture.capture();
    root.firstElementChild!.classList.add('vditor-ir__node--expand');
    const displayOnly = fixture.capture();
    getSelection()!.setBaseAndExtent(root.lastChild!.firstChild!, 3, root.firstChild!.firstChild!, 2);
    const selectionOnly = fixture.capture();
    (root.firstChild!.firstChild as Text).appendData('x');
    const consumedDisplay = window.displayCaptureFixture.capture();
    const consumedSource = fixture.capture();
    (root.lastChild!.firstChild as Text).appendData('x');
    const discarded = fixture.capture(false);
    const afterDiscard = fixture.capture();
    (root.firstChild!.firstChild as Text).appendData('y');
    const publicSource = adapter.getMarkdown();
    adapter.capture();
    const afterPublic = fixture.capture();
    (root.firstChild!.firstChild as Text).insertData(0, ' ');
    const trimmedSourceChange = fixture.capture();
    return { first, repeated, displayOnly, selectionOnly, consumedDisplay, consumedSource, discarded, afterDiscard,
      publicSource, afterPublic, trimmedSourceChange };
  });
  expect(checks.first.sourceVersion).toEqual(expect.any(Number));
  for (const capture of [checks.first, checks.repeated, checks.displayOnly, checks.selectionOnly]) {
    expect(capture.markdown).toBe('First😀\n\nLast中文\n');
    expect(capture.sourceVersion).toBe(checks.first.sourceVersion);
  }
  expect(checks.displayOnly.html).not.toBe(checks.first.html);
  expect(checks.selectionOnly.html).toBe(checks.displayOnly.html);
  expect(checks.selectionOnly.selection).toEqual({ anchor: { path: [1, 0], offset: 3 }, focus: { path: [0, 0], offset: 2 } });
  expect(checks.consumedSource.markdown).toBe('First😀x\n\nLast中文\n');
  expect(checks.consumedSource.sourceVersion).not.toBe(checks.first.sourceVersion);
  expect(checks.discarded.markdown).toBe('First😀x\n\nLast中文x\n');
  expect(checks.discarded.sourceVersion).not.toBe(checks.consumedSource.sourceVersion);
  expect(checks.afterDiscard).toMatchObject({ markdown: 'First😀x\n\nLast中文x\n', sourceVersion: checks.discarded.sourceVersion,
    baseMatches: false, displayIsSupplied: true });
  expect(checks.publicSource).toBe('First😀xy\n\nLast中文x\n');
  expect(checks.afterPublic.markdown).toBe(checks.publicSource);
  expect(checks.afterPublic.sourceVersion).not.toBe(checks.afterDiscard.sourceVersion);
  expect(checks.trimmedSourceChange.markdown).toBe(checks.publicSource);
  expect(checks.trimmedSourceChange.sourceVersion).not.toBe(checks.afterPublic.sourceVersion);
  for (const capture of [checks.first, checks.consumedSource, checks.discarded, checks.afterPublic, checks.trimmedSourceChange]) {
    expect(capture.sourceVersion).toEqual(expect.any(Number));
    expect(capture).toMatchObject({ modelReads: 1, rawStringifications: 0, rootClones: 0, rootHTMLReads: 0 });
  }
  for (const capture of [checks.repeated, checks.displayOnly, checks.selectionOnly, checks.afterDiscard]) {
    expect(capture).toMatchObject({ modelReads: 1, rawStringifications: 0, rootClones: 0, rootHTMLReads: 0 });
  }
});

test('source identity memo invalidates on input and display refusal and across empty import lifetimes', async ({ page }) => {
  const editor = await openEditor(page, 'Plain\n');
  const checks = await editor.evaluate(root => {
    const adapter = window.vditorEditorFixture;
    const fixture = window.inputCaptureFixture;
    root.innerHTML = '<p>Plain</p>';
    fixture.start();
    const first = fixture.capture();
    const quote = document.createElement('blockquote');
    quote.innerHTML = '<p>Quoted</p>';
    root.append(quote);
    const inputRefusal = fixture.capture();
    quote.remove();
    const inputReentry = fixture.capture();
    root.append(quote);
    const displayRefusal = window.displayCaptureFixture.capture();
    quote.remove();
    const displayReentry = fixture.capture();
    adapter.setMarkdown('');
    const emptySnapshot = adapter.capture();
    const empty = fixture.capture();
    adapter.setMarkdown('\uFEFF');
    const bom = fixture.capture();
    const repeatedBOM = fixture.capture();
    adapter.restore(emptySnapshot);
    const restoredEmpty = fixture.capture();
    const repeatedEmpty = fixture.capture();
    return { first, inputRefusal, inputReentry, displayRefusal, displayReentry, empty, bom, repeatedBOM, restoredEmpty, repeatedEmpty };
  });
  expect(checks.inputRefusal).toMatchObject({ kind: 'fallback', markdown: 'Plain\n\n> Quoted\n' });
  expect(checks.inputRefusal.sourceVersion).toBeUndefined();
  expect(checks.displayRefusal.kind).toBe('fallback');
  for (const capture of [checks.inputReentry, checks.displayReentry]) {
    expect(capture).toMatchObject({ kind: 'replace', markdown: 'Plain\n', modelReads: 1, rawStringifications: 0 });
    expect(capture.sourceVersion).toEqual(expect.any(Number));
  }
  expect(checks.inputReentry.sourceVersion).not.toBe(checks.first.sourceVersion);
  expect(checks.displayReentry.sourceVersion).not.toBe(checks.inputReentry.sourceVersion);
  expect(checks.empty.markdown).toBe('');
  expect(checks.bom.markdown).toBe('\uFEFF');
  expect(checks.restoredEmpty.markdown).toBe('');
  expect(checks.empty.sourceVersion).toEqual(expect.any(Number));
  expect(checks.bom.sourceVersion).toEqual(expect.any(Number));
  expect(checks.restoredEmpty.sourceVersion).toEqual(expect.any(Number));
  expect(checks.bom.sourceVersion).not.toBe(checks.empty.sourceVersion);
  expect(checks.restoredEmpty.sourceVersion).not.toBe(checks.bom.sourceVersion);
  expect(checks.restoredEmpty.sourceVersion).not.toBe(checks.empty.sourceVersion);
  expect(checks.repeatedBOM.sourceVersion).toBe(checks.bom.sourceVersion);
  expect(checks.repeatedEmpty.sourceVersion).toBe(checks.restoredEmpty.sourceVersion);
});

test('source identity memo keeps a reentrant same-body reset outside the published version', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(async () => {
    await window.mountVditorFixture('', false, true, true);
    window.vditorTransactionAction = () => {
      window.vditorTransactionAction = undefined;
      window.vditorEditorFixture.setMarkdown('\uFEFF');
    };
    const capturedBody = window.dispatchVendorInput();
    const published = window.vditorInputTransactions.at(-1)!;
    window.inputCaptureFixture.start();
    const next = window.inputCaptureFixture.capture();
    const repeated = window.inputCaptureFixture.capture();
    return { capturedBody, published, next, repeated };
  });
  expect(checks.capturedBody).toBeUndefined();
  expect(checks.published.markdown).toBe('');
  expect(checks.published.sourceVersion).toEqual(expect.any(Number));
  expect(checks.next.markdown).toBe('\uFEFF');
  expect(checks.next.sourceVersion).toEqual(expect.any(Number));
  expect(checks.next.sourceVersion).not.toBe(checks.published.sourceVersion);
  expect(checks.repeated.markdown).toBe('\uFEFF');
  expect(checks.repeated.sourceVersion).toBe(checks.next.sourceVersion);
});

test('structure snapshots retain complete editable grammar and exact source at export boundaries', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const original = '\uFEFF---\r\ntitle: "中文😀"\r\n---\r\n\r\n# Heading\r\n\r\n'
    + '- [ ] Task\r\n- List **bold**\r\n\r\n> Quote\r\n\r\n'
    + '```js full info\r\nconst value = "😀";\r\n```\r\n\r\n'
    + '$$\r\nx^2 + y^2\r\n$$\r\n\r\n| A | B |\r\n| --- | --- |\r\n| [[Note|标签]] | `x` |\r\n\r\n'
    + '<div>Raw HTML</div>\r\n\r\nTail 中文😀';
  const checks = await page.evaluate(async original => {
    await window.mountVditorStructureFixture(original);
    const adapter = window.vditorEditorFixture;
    const root = adapter.element;
    const target = Array.from(root.querySelectorAll('p')).find(node => node.textContent!.includes('Tail 中文😀'))!;
    const first = target.firstChild as Text;
    const tail = first.splitText(4);
    root.focus();
    getSelection()!.setBaseAndExtent(tail, tail.length, first, 0);
    const selected = getSelection()!.toString();
    const beforeNodes = Array.from(root.querySelectorAll('*'));
    const lute = window.vditorProbeEngine.vditor.lute;
    const convert = lute.VditorIRDOM2Md;
    let exports = 0;
    lute.VditorIRDOM2Md = function(html) { exports++; return convert.call(this, html); };
    try {
      const snapshot = adapter.captureStructure();
      const oracle = adapter.capture();
      const keptNodes = beforeNodes.every(node => root.contains(node));
      adapter.restoreStructure(snapshot, true);
      const afterRestore = exports;
      const selection = getSelection()!;
      const range = selection.getRangeAt(0);
      const restored = { text: selection.toString(), backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset };
      const grammar = ['ul', 'input[type="checkbox"]', 'blockquote', '[data-type="code-block"]', '[data-type="math-block"]', 'table', '[data-type="html-block"]']
        .map(selector => ({ selector, count: root.querySelectorAll(selector).length }));
      const activeTarget = Array.from(root.querySelectorAll('p')).find(node => node.textContent!.includes('Tail 中文😀'))!;
      (activeTarget.lastChild as Text).appendData(' edited');
      const edited = adapter.captureStructure();
      const beforeExports = exports;
      const oldValue = adapter.exportStructure(snapshot);
      const nextValue = adapter.exportStructure(edited);
      adapter.restoreStructure(edited);
      return { display: snapshot.display.toString(), oracle: oracle.html, selection: snapshot.selection, oracleSelection: oracle.selection,
        keptNodes, selected, restored, grammar, afterRestore, beforeExports, oldValue, nextValue, afterExports: exports,
        allEditable: Array.from(root.querySelectorAll('ul,blockquote,table,[data-type="code-block"]')).every(node => node.closest('[contenteditable="false"]') === null) };
    } finally { lute.VditorIRDOM2Md = convert; }
  }, original);
  expect(checks.display).toBe(checks.oracle);
  expect(checks.selection).toEqual(checks.oracleSelection);
  expect(checks.keptNodes).toBe(true);
  expect(checks.restored).toEqual({ text: checks.selected, backward: true });
  for (const grammar of checks.grammar) expect(grammar.count, grammar.selector).toBeGreaterThan(0);
  expect(checks.allEditable).toBe(true);
  expect(checks.afterRestore).toBe(0);
  expect(checks.beforeExports).toBe(0);
  expect(checks.oldValue).toBe(original);
  expect(checks.nextValue).toMatch(/^\uFEFF---\r\ntitle: "中文😀"\r\n---\r\n\r\n/);
  expect(checks.nextValue).not.toMatch(/(?<!\r)\n/);
  for (const value of ['# Heading', 'Task', 'List **bold**', '> Quote', '```js full info', 'const value = "😀";', 'x^2 + y^2', '[[Note|标签]]', '<div>Raw HTML</div>']) expect(checks.nextValue).toContain(value);
  expect(checks.nextValue).toMatch(/Tail 中文😀 edited$/);
  expect(checks.afterExports).toBe(2);
});

test('structure content ignores preview expansion ToC and image rendering but retains source edits', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(async () => {
    await window.mountVditorStructureFixture('- [ ] Task\n- List **bold**\n\n```js\nconst value = 1;\n```\n\nInline $x$.\n\n![Image](assets/pixel.svg "Caption")\n\n| A | B |\n| --- | --- |\n| Cell | Value |\n\nTail\n');
    const adapter = window.vditorEditorFixture;
    const root = adapter.element;
    const toc = document.createElement('div');
    toc.setAttribute('data-type', 'toc-block');
    toc.textContent = 'First outline';
    root.append(toc);
    const before = adapter.captureStructure();
    const preview = root.querySelector<HTMLElement>('.vditor-ir__preview')!;
    preview.replaceChildren(document.createTextNode('Rendered formula and runtime preview'));
    preview.dataset.render = '1';
    preview.classList.add('md-body', 'coral-editor-preview');
    preview.contentEditable = 'false';
    const inline = root.querySelector('[data-type="strong"]')!;
    inline.classList.add('vditor-ir__node--expand');
    toc.replaceChildren(document.createTextNode('New outline'));
    const image = root.querySelector<HTMLImageElement>('[data-type="img"] > img')!;
    image.src = '/fixture-image.svg';
    image.parentElement!.classList.add('vditor-image');
    image.parentElement!.setAttribute('data-image-caption', 'Caption');
    const displayed = adapter.captureStructure();
    inline.classList.remove('vditor-ir__node--expand');
    inline.classList.add('vditor-ir__node--hidden');
    root.focus();
    const tail = Array.from(root.querySelectorAll('p')).find(node => node.textContent === 'Tail')!.firstChild!;
    getSelection()!.setBaseAndExtent(tail, 2, tail, 2);
    const selected = adapter.captureStructure();
    const changes: { kind: string; changed: boolean; displayMatches: boolean }[] = [];
    let previous = selected;
    const edit = (kind: string, change: () => void) => {
      change();
      const next = adapter.captureStructure();
      changes.push({ kind, changed: !next.content.eq(previous.content), displayMatches: next.display.toString() === adapter.capture().html });
      previous = next;
    };
    edit('code', () => (root.querySelector('[data-type="code-block"] .vditor-ir__marker--pre code')!.firstChild as Text).appendData(' edited'));
    edit('table', () => (root.querySelector('td')!.firstChild as Text).appendData(' edited'));
    edit('list', () => root.querySelector('li')!.append(document.createTextNode(' edited')));
    edit('task', () => root.querySelector('input[type="checkbox"]')!.setAttribute('checked', 'checked'));
    edit('source marker', () => root.querySelector('[data-type="img"] .vditor-ir__marker--link')!.append(document.createTextNode('edited')));
    return { displayChanged: !before.display.eq(displayed.display), contentReused: before.content === displayed.content,
      selectionContentReused: displayed.content === selected.content, selection: selected.selection, changes };
  });
  expect(checks.displayChanged).toBe(true);
  expect(checks.contentReused).toBe(true);
  expect(checks.selectionContentReused).toBe(true);
  expect(checks.selection).toBeDefined();
  for (const change of checks.changes) expect(change, change.kind).toMatchObject({ changed: true, displayMatches: true });
});

test('structure input captures complete rich documents without whole-root clones or Markdown conversion', async ({ page }) => {
  await enableDispatchProbe(page);
  await openEditor(page, 'Host\n');
  const markdown = Array.from({ length: 1600 }, (_, index) => `- Item ${index} **bold** tail`).join('\n') + '\n';
  await page.evaluate(async markdown => {
    await window.mountVditorStructureFixture(markdown);
    const adapter = window.vditorEditorFixture;
    adapter.captureStructure();
    const root = adapter.element;
    const target = root.querySelector('li p')?.firstChild ?? root.querySelector('li')!.firstChild!;
    root.focus();
    getSelection()!.setBaseAndExtent(target, 3, target, 3);
    const lute = window.vditorProbeEngine.vditor.lute;
    const convert = lute.VditorIRDOM2Md;
    let exports = 0;
    lute.VditorIRDOM2Md = function(html) { exports++; return convert.call(this, html); };
    const clone = root.cloneNode;
    let clones = 0;
    root.cloneNode = function(deep) { clones++; return clone.call(this, deep); };
    const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
    let reads = 0;
    Object.defineProperty(root, 'innerHTML', { configurable: true, get() { reads++; return innerHTML.get!.call(this); }, set(value) { innerHTML.set!.call(this, value); } });
    window.transactionCacheFixture = {
      snapshot: () => ({ calls: exports, values: [String(clones), String(reads)], cached: null }),
      restore() { lute.VditorIRDOM2Md = convert; root.cloneNode = clone; delete (root as { innerHTML?: string }).innerHTML; },
    };
  }, markdown);
  await page.keyboard.insertText('x');
  await expect.poll(() => page.evaluate(() => window.vditorStructureTransactions.length)).toBeGreaterThan(0);
  const result = await page.evaluate(() => {
    const work = window.transactionCacheFixture.snapshot();
    window.transactionCacheFixture.restore();
    const adapter = window.vditorEditorFixture;
    const snapshot = adapter.captureStructure();
    return { work, events: window.vditorStructureTransactions.map(transaction => transaction.userEvent),
      markdown: adapter.exportStructure(snapshot), displayMatches: snapshot.display.toString() === adapter.capture().html };
  });
  expect(result.work).toEqual({ calls: 0, values: ['0', '0'], cached: null });
  expect(result.events).toContain('input.type');
  expect(result.markdown).toBe(markdown.replace('Item 0', 'Itexm 0'));
  expect(result.displayMatches).toBe(true);
});

test('structure snapshots normalize root text runs and reconcile reordered and removed blocks', async ({ page }) => {
  await openEditor(page, 'Host\n');
  const result = await page.evaluate(async () => {
    await window.mountVditorStructureFixture('One\n\n- List\n\n```js\ncode\n```\n\nTail\n');
    const adapter = window.vditorEditorFixture;
    const root = adapter.element;
    adapter.captureStructure();
    const first = root.firstElementChild!;
    root.append(first);
    root.children[1].remove();
    const inserted = document.createElement('p');
    inserted.setAttribute('data-block', '0');
    inserted.textContent = 'Inserted 中文😀';
    root.prepend(inserted);
    const reordered = adapter.captureStructure();
    const reorderedMatches = reordered.display.toString() === adapter.capture().html;
    root.prepend(document.createTextNode('root '), document.createTextNode('中文😀'));
    root.focus();
    getSelection()!.setBaseAndExtent(root.childNodes[1], 2, root.firstChild!, 2);
    const fallback = adapter.captureStructure();
    const oracle = adapter.capture();
    adapter.restoreStructure(fallback, true);
    return { reorderedMatches, fallbackMatches: fallback.display.toString() === oracle.html,
      selectionMatches: JSON.stringify(fallback.selection) === JSON.stringify(oracle.selection), restoredSelection: getSelection()!.toString() };
  });
  expect(result).toEqual({ reorderedMatches: true, fallbackMatches: true, selectionMatches: true, restoredSelection: 'ot 中文' });
});

test('structure selections match literal UTF-16 oracles across generated Unicode text partitions', async ({ page }) => {
  await openEditor(page, 'Host\n');
  const checks = await page.evaluate(async () => {
    await window.mountVditorStructureFixture('Host\n');
    const adapter = window.vditorEditorFixture;
    const root = adapter.element;
    const source = 'A😀é中';
    const selection = getSelection()!;
    root.focus();
    let checks = 0;
    for (let partition = 0; partition < 32; partition++) {
      const cuts = [0, ...Array.from({ length: 5 }, (_, index) => index + 1).filter(cut => partition & (1 << (cut - 1))), 6];
      for (const includeEmpty of [false, true]) {
        const paragraph = document.createElement('p');
        paragraph.setAttribute('data-block', '0');
        const segments = cuts.slice(1).map((to, index) => ({ from: cuts[index], node: document.createTextNode(source.slice(cuts[index], to)) }));
        for (const segment of segments) {
          if (includeEmpty) paragraph.append(document.createTextNode(''));
          paragraph.append(segment.node);
        }
        root.replaceChildren(paragraph);
        const last = segments.at(-1)!.node;
        const point = (offset: number) => ({ path: [0, 0], offset });
        for (const { from, node } of segments) {
          for (let offset = 0; offset <= node.length; offset++) {
            for (const direction of ['collapsed', 'forward', 'backward']) {
              const anchor = direction === 'backward' ? last : node;
              const anchorOffset = direction === 'backward' ? last.length : offset;
              const focus = direction === 'forward' ? last : node;
              const focusOffset = direction === 'forward' ? last.length : offset;
              selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
              const beforeNodes = Array.from(paragraph.childNodes);
              const snapshot = adapter.captureStructure();
              const expected = { anchor: point(direction === 'backward' ? 6 : from + offset), focus: point(direction === 'forward' ? 6 : from + offset) };
              if (snapshot.display.toString() !== '<p data-block="0">A😀é中</p>' || JSON.stringify(snapshot.selection) !== JSON.stringify(expected)) {
                throw new Error(`Literal selection mismatch at ${partition}/${includeEmpty}/${from}/${offset}/${direction}`);
              }
              if (selection.anchorNode !== anchor || selection.anchorOffset !== anchorOffset || selection.focusNode !== focus || selection.focusOffset !== focusOffset
                || beforeNodes.some((node, index) => paragraph.childNodes[index] !== node)) throw new Error('Capture changed the active DOM or selection');
              checks++;
            }
          }
        }
      }
    }
    return checks;
  });
  expect(checks).toBeGreaterThan(1000);
});
