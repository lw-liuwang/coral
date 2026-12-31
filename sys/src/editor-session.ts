import type { Text } from '@codemirror/state';

export function splitEditorMarkdown(markdown: string) {
  const frontmatter = markdown.match(/^\uFEFF?---[\t ]*(?:\r\n|\n|\r)[\s\S]*?(?:\r\n|\n|\r)---[\t ]*(?:(?:\r\n|\n|\r)|$)/);
  let prefix = frontmatter?.[0] ?? (markdown.startsWith('\uFEFF') ? '\uFEFF' : '');
  if (frontmatter) prefix += markdown.slice(prefix.length).match(/^(?:[\t ]*(?:\r\n|\n|\r))*/)?.[0] ?? '';
  return { prefix, body: markdown.slice(prefix.length) };
}

export interface ImportContext {
  readonly original: string;
  readonly baseline: string;
}

export interface LiveSelection {
  anchor: { path: number[]; offset: number };
  focus: { path: number[]; offset: number };
}

export interface LiveSnapshot {
  readonly display: Text;
  readonly content: Text;
  readonly selection?: LiveSelection;
  readonly context: ImportContext;
}

export interface SourceSelection {
  readonly anchor: number;
  readonly head: number;
}

export interface SourceCheckpoint {
  readonly raw: string;
  readonly selection?: SourceSelection;
}

export interface SessionFrame {
  readonly live?: LiveSnapshot;
  readonly source?: SourceCheckpoint;
}

type InputKind = 'input.type' | 'delete.backward' | 'delete.forward';

interface InputGroup {
  kind: InputKind | 'input.compose';
  mode: 'live' | 'source';
  time: number;
}

function ownLive(snapshot: LiveSnapshot): LiveSnapshot {
  const point = ({ path, offset }: LiveSelection['anchor']) => {
    const ownedPath = Array.from(path);
    Object.freeze(ownedPath);
    return Object.freeze({ path: ownedPath, offset });
  };
  const selection = snapshot.selection && Object.freeze({
    anchor: point(snapshot.selection.anchor), focus: point(snapshot.selection.focus),
  });
  return Object.freeze({ display: snapshot.display, content: snapshot.content, selection,
    context: Object.freeze({ original: snapshot.context.original, baseline: snapshot.context.baseline }) });
}

function ownSource(raw: string, selection?: SourceSelection): SourceCheckpoint {
  return Object.freeze({ raw, selection: selection && Object.freeze({ anchor: selection.anchor, head: selection.head }) });
}

function samePoint(left: LiveSelection['anchor'], right: LiveSelection['anchor']) {
  return left.offset === right.offset && left.path.length === right.path.length && left.path.every((part, index) => part === right.path[index]);
}

function sameLiveSelection(left: LiveSelection | undefined, right: LiveSelection | undefined) {
  return left && right ? samePoint(left.anchor, right.anchor) && samePoint(left.focus, right.focus) : left === right;
}

function sameSourceSelection(left: SourceSelection | undefined, right: SourceSelection | undefined) {
  return left && right ? left.anchor === right.anchor && left.head === right.head : left === right;
}

function sameContext(left: ImportContext, right: ImportContext) {
  return left.original === right.original && left.baseline === right.baseline;
}

function inputKind(userEvent: string): InputKind | undefined {
  return userEvent === 'input.type' || userEvent === 'delete.backward' || userEvent === 'delete.forward' ? userEvent : undefined;
}

function liveInput(before: LiveSnapshot | undefined, after: LiveSnapshot, kind: InputKind) {
  const start = before?.selection, end = after.selection;
  if (!before || !start || !end || !sameContext(before.context, after.context)
    || !samePoint(start.anchor, start.focus) || !samePoint(end.anchor, end.focus)
    || start.anchor.path.length === 0 || start.anchor.path.length !== end.anchor.path.length
    || !start.anchor.path.every((part, index) => part === end.anchor.path[index])) return false;
  if (kind === 'input.type') return end.anchor.offset > start.anchor.offset;
  if (kind === 'delete.backward') return end.anchor.offset < start.anchor.offset;
  return end.anchor.offset === start.anchor.offset;
}

function sourceInput(before: SourceCheckpoint | undefined, after: SourceCheckpoint, kind: InputKind) {
  const start = before?.selection, end = after.selection;
  if (!before || !start || !end || start.anchor !== start.head || end.anchor !== end.head) return false;
  const from = start.anchor, to = end.anchor;
  const previous = before.raw.replace(/\r\n?/g, '\n'), next = after.raw.replace(/\r\n?/g, '\n');
  if (kind === 'input.type') return to > from && next.length - previous.length === to - from
    && previous.slice(0, from) === next.slice(0, from) && previous.slice(from) === next.slice(to);
  if (kind === 'delete.backward') return to < from && previous.length - next.length === from - to
    && previous.slice(0, to) === next.slice(0, to) && previous.slice(from) === next.slice(to);
  return to === from && next.length < previous.length && previous.slice(0, from) === next.slice(0, from)
    && previous.slice(from + previous.length - next.length) === next.slice(from);
}

export class EditorSession {
  private frame: SessionFrame;
  private saved: SessionFrame;
  private readonly past: SessionFrame[] = [];
  private readonly future: SessionFrame[] = [];
  private readonly materialized = new WeakMap<SessionFrame, string>();
  private group?: InputGroup;
  private sourceComposing = false;
  private sourceCompositionStartPending = false;

  constructor(initial: SourceCheckpoint, private readonly exportLive: (snapshot: LiveSnapshot) => string,
    private readonly now: () => number = Date.now) {
    this.frame = Object.freeze({ source: ownSource(initial.raw, initial.selection) });
    this.saved = this.frame;
  }

  current() { return this.frame; }

  materialize(frame = this.frame): string {
    const raw = this.knownSource(frame);
    if (raw !== undefined) return raw;
    if (!frame.live) throw new Error('Session frame has no content');
    const value = this.exportLive(frame.live);
    this.materialized.set(frame, value);
    return value;
  }

  attachLive(snapshot: LiveSnapshot) {
    this.replace({ ...this.frame, live: ownLive(snapshot) });
  }

  captureLiveSelection(snapshot: Pick<LiveSnapshot, 'display' | 'selection'>) {
    const live = this.frame.live;
    if (!live) return;
    const moved = !sameLiveSelection(live.selection, snapshot.selection);
    if (moved) this.closeGroup();
    if (!moved && live.display.eq(snapshot.display)) return;
    this.replace({ ...this.frame, live: ownLive({ ...live, display: snapshot.display, selection: snapshot.selection }) });
  }

  captureSourceSelection(selection: SourceSelection) {
    const source = this.frame.source;
    if (sameSourceSelection(source?.selection, selection)) return;
    if (this.group?.kind !== 'input.compose') this.closeGroup();
    this.replace({ ...this.frame, source: ownSource(this.materialize(), selection) });
  }

  commitLive(snapshot: LiveSnapshot, userEvent = 'input'): boolean {
    const live = this.frame.live;
    if (live && sameContext(live.context, snapshot.context) && live.content.eq(snapshot.content)) {
      this.captureLiveSelection(snapshot);
      return false;
    }
    const kind = inputKind(userEvent);
    const next = ownLive(snapshot);
    return this.commit({ live: next }, 'live', kind, Boolean(kind && liveInput(live, next, kind)));
  }

  commitSource(raw: string, selection?: SourceSelection, userEvent = 'input'): boolean {
    if (userEvent === 'input.type.compose.start') {
      if (!this.sourceCompositionStartPending) this.closeGroup();
      this.sourceCompositionStartPending = false;
    } else if (!this.sourceComposing && userEvent !== 'input.type.compose') this.sourceCompositionStartPending = false;
    if (raw === this.knownSource(this.frame)) {
      if (selection) this.captureSourceSelection(selection);
      return false;
    }
    const source = ownSource(raw, selection);
    const kind = this.sourceComposing && userEvent === 'input' || userEvent === 'input.type.compose.start' || userEvent === 'input.type.compose'
      ? 'input.compose' : inputKind(userEvent);
    return this.commit({ source }, 'source', kind, Boolean(kind && (kind === 'input.compose' || sourceInput(this.frame.source, source, kind))));
  }

  beginSourceComposition() { this.closeGroup(); this.sourceComposing = true; this.sourceCompositionStartPending = true; }

  endSourceComposition() { this.sourceComposing = false; }

  closeGroup() { this.group = undefined; }

  undo(): SessionFrame | undefined {
    this.closeGroup();
    const previous = this.past.pop();
    if (!previous) return undefined;
    this.future.push(this.frame);
    return this.frame = previous;
  }

  redo(): SessionFrame | undefined {
    this.closeGroup();
    const next = this.future.pop();
    if (!next) return undefined;
    this.past.push(this.frame);
    return this.frame = next;
  }

  markSaved(frame: SessionFrame) { this.saved = frame; }

  isDirty() {
    if (this.frame === this.saved) return false;
    const currentRaw = this.knownSource(this.frame), savedRaw = this.knownSource(this.saved);
    if (currentRaw !== undefined && savedRaw !== undefined) return currentRaw !== savedRaw;
    const live = this.frame.live, savedLive = this.saved.live;
    return !(live && savedLive && sameContext(live.context, savedLive.context) && live.content.eq(savedLive.content));
  }

  private knownSource(frame: SessionFrame) { return frame.source?.raw ?? this.materialized.get(frame); }

  private replace(next: SessionFrame) {
    const previous = this.frame;
    this.frame = Object.freeze(next);
    const raw = this.knownSource(previous);
    if (raw !== undefined && !next.source) this.materialized.set(this.frame, raw);
    if (this.saved === previous) this.saved = this.frame;
  }

  private commit(next: SessionFrame, mode: InputGroup['mode'], kind: InputGroup['kind'] | undefined, mayJoin: boolean) {
    const time = this.now();
    const joined = mayJoin && kind && this.group && this.group.mode === mode
      && (this.group.kind === kind || kind !== 'input.compose' && this.group.kind !== 'input.compose')
      && (kind === 'input.compose' || time >= this.group.time && time - this.group.time <= 500);
    if (!joined) this.past.push(this.frame);
    this.future.length = 0;
    this.frame = Object.freeze(next);
    this.group = kind ? { kind, mode, time } : undefined;
    return true;
  }
}
