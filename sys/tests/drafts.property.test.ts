import test from 'node:test';
import assert from 'node:assert/strict';
import { DraftStore, draftFingerprint, recoveryDrafts, type Draft, type DraftLocation, type DraftRecord } from '../src/drafts.js';

type Next = (bound: number) => number;
const seeded = (seed: number): Next => {
  let state = seed >>> 0;
  return bound => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
};
const pick = <T>(next: Next, values: readonly T[]) => values[next(values.length)];
const text = (next: Next) => Array.from({ length: next(6) }, () => pick(next,
  ['', 'a', '中文', '😀', 'é', 'e\u0301', '\ud800', '\u0000', '\n', '"', ':', '[,]'])).join('');
const draft = (next: Next): Draft => ({
  content: text(next), title: text(next), directory: text(next), version: text(next), updated: next(1000),
  language: pick(next, [undefined, 'zh', 'en']), sourceLanguage: pick(next, [undefined, 'zh', 'en']),
});
const location = (resource = 'coral://vault/default/note.md'): DraftLocation => ({
  editor: 'copied-editor-id', resource, vault: 'default', folder: 'original-folder', url: '/edit?draft=copied-editor-id',
});
const sameContent = (a: Draft, b: Draft) => a.content === b.content && a.title === b.title && a.directory === b.directory
  && (a.language ?? '') === (b.language ?? '') && (a.sourceLanguage ?? '') === (b.sourceLanguage ?? '');
const draftKey = (id: string) => 'coral:draft:v2:' + id;
const resolvedKey = (id: string) => 'coral:draft-resolved:' + id;

class MemoryStorage implements Storage {
  readonly values = new Map<string, string>();
  failWrites = false;
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(name: string) { return this.values.get(name) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(name: string) { this.values.delete(name); }
  setItem(name: string, value: string) {
    if (this.failWrites) throw new Error('Generated quota failure');
    this.values.set(name, value);
  }
}

// Snapshot identity excludes concurrency metadata, but includes every editable field.
test('draft fingerprint equality follows editable content for generated Unicode and metadata changes', () => {
  for (let seed = 1; seed <= 512; seed++) {
    const next = seeded(seed), original = draft(next);
    const candidates: Draft[] = [draft(next), { ...original },
      { ...original, version: original.version + 'new', updated: original.updated + 1000 },
      { ...original, language: original.language ?? '', sourceLanguage: original.sourceLanguage ?? '' }];
    for (const field of ['content', 'title', 'directory', 'language', 'sourceLanguage'] as const) {
      candidates.push({ ...original, [field]: (original[field] ?? '') + '\u0000changed' });
    }
    for (const candidate of candidates) {
      assert.equal(draftFingerprint(original) === draftFingerprint(candidate), sameContent(original, candidate),
        `seed=${seed}, original=${JSON.stringify(original)}, candidate=${JSON.stringify(candidate)}`);
    }
  }
});

// The model follows edges to target IDs; the implementation indexes IDs by writer.
function recoverableIDs(records: DraftRecord[]) {
  const vertices = new Map(records.map(record => [record.id, record]));
  const eligible = new Set(records.filter(record => record.state === 'active').map(record => record.id));
  for (const consumer of records) {
    for (const id of consumer.consumed) {
      const target = vertices.get(id);
      if (target?.writer && target.writer === consumer.writer) eligible.delete(id);
    }
  }
  return records.filter(record => eligible.has(record.id)).map(record => record.id);
}

test('recovery follows writer-owned graph edges under generated cycles, missing targets, and permutations', () => {
  for (let seed = 1; seed <= 256; seed++) {
    const next = seeded(seed), count = next(81);
    const records: DraftRecord[] = Array.from({ length: count }, (_, id) => ({
      ...draft(next), ...location(), format: 2, id: `record:${id}`, consumed: [],
      writer: pick(next, [undefined, '', 'first', 'second', '__proto__', 'constructor', 'writer:中文']),
      state: next(3) === 0 ? 'discarded' : 'active',
    }));
    for (const record of records) {
      record.consumed = Array.from({ length: next(9) }, () => `record:${next(count + 3)}`);
      Object.freeze(record.consumed);
      Object.freeze(record);
    }
    const original = JSON.stringify(records);
    for (let order = 0; order < 4; order++) {
      const permuted = records.slice();
      if (order === 1) permuted.reverse();
      if (order > 1) {
        for (let i = permuted.length - 1; i > 0; i--) {
          const j = next(i + 1);
          [permuted[i], permuted[j]] = [permuted[j], permuted[i]];
        }
      }
      Object.freeze(permuted);
      assert.deepEqual(recoveryDrafts(permuted).map(record => record.id), recoverableIDs(permuted),
        `seed=${seed}, order=${order}, graph=${original}`);
    }
    assert.equal(JSON.stringify(records), original, `recovery mutated graph at seed=${seed}`);
  }
});

test('markSaved resolves only identical active foreign snapshots in the same resource', () => {
  for (let seed = 1; seed <= 128; seed++) {
    const next = seeded(seed), storage = new MemoryStorage(), saved = draft(next);
    const store = new DraftStore(storage, location()), own = store.write(saved);
    const records: DraftRecord[] = [own];
    for (let id = 0; id < 24; id++) {
      const content = id < 12 ? { ...saved } : draft(next);
      const record: DraftRecord = { ...content, ...location(id % 4 === 0 ? 'coral://vault/default/other.md' : undefined),
        format: 2, id: `seed:${seed}:${id}`, writer: pick(next, [own.writer, undefined, '', 'foreign']),
        consumed: [], state: id % 3 === 0 ? 'discarded' : 'active', version: text(next), updated: next(1000) };
      records.push(record);
      storage.setItem(draftKey(record.id), JSON.stringify(record));
      if (next(4) === 0) storage.setItem(resolvedKey(record.id), '1');
    }
    const expected = new Map(storage.values);
    for (const record of records) {
      if (record.resource === own.resource && record.state === 'active' && record.writer !== own.writer && sameContent(record, saved)) {
        expected.set(resolvedKey(record.id), '1');
      }
    }
    store.markSaved({ ...saved, version: saved.version + 'new', updated: saved.updated + 1000 });
    assert.deepEqual([...storage.values].sort(), [...expected].sort(), `markSaved seed=${seed}`);
  }
});

interface Session {
  store: DraftStore;
  location: DraftLocation;
  writer?: string;
  owned?: string;
  updated: number;
}

// 217e2f3 replaced shared editor keys with writer ownership. A copied URL and a
// reload must never gain permission to delete snapshots left by earlier writers.
test('generated save, discard, recovery, migration, and reload traces preserve snapshot ownership', () => {
  const commands = ['write', 'recover', 'discard', 'undo', 'save', 'remove', 'clear', 'reload', 'migrate', 'legacy-update', 'failed-write'] as const;
  for (let seed = 1; seed <= 128; seed++) {
    const next = seeded(seed), storage = new MemoryStorage(), expected = new Map<string, string>();
    const sessions: Session[] = Array.from({ length: 3 }, (_, index) => {
      const place = Object.freeze(location(index === 2 ? 'coral://vault/default/other.md' : undefined));
      return { store: new DraftStore(storage, place), location: place, updated: 0 };
    });
    const trace: string[] = [];
    const legacyKey = 'coral:draft:new:default';
    const put = (key: string, value: string) => { storage.setItem(key, value); expected.set(key, value); };
    put(legacyKey, JSON.stringify(draft(next)));
    put('coral:drawer:v2:notes', 'closed');
    for (const writer of [undefined, 'external-writer']) {
      const record: DraftRecord = { ...draft(next), ...location(), format: 2, id: `initial:${writer ?? 'legacy'}`,
        writer, consumed: [], state: 'active' };
      put(draftKey(record.id), JSON.stringify(record));
    }
    const records = () => [...expected].filter(([name]) => name.startsWith('coral:draft:v2:'))
      .map(([, raw]) => JSON.parse(raw) as DraftRecord);
    const add = (actor: Session, result: DraftRecord, input: Draft, consumed: string[], undo: string | undefined,
      state: DraftRecord['state'], replaceOwn: boolean) => {
      assert.ok(result.writer);
      assert.equal(result.writer, actor.writer ?? result.writer);
      if (!actor.writer) assert.ok(!records().some(record => record.writer === result.writer), 'reload reused a writer');
      assert.ok(!expected.has(draftKey(result.id)), 'write reused a snapshot ID');
      assert.ok(result.updated > input.updated && result.updated > actor.updated, 'timestamps must advance');
      actor.writer = result.writer;
      actor.updated = result.updated;
      const wanted: DraftRecord = { ...input, ...actor.location, folder: input.directory || actor.location.folder,
        format: 2, id: result.id, writer: actor.writer, consumed, undo, state, updated: result.updated };
      const persisted = JSON.parse(JSON.stringify(wanted));
      assert.deepEqual(JSON.parse(JSON.stringify(result)), persisted);
      const raw = storage.getItem(draftKey(result.id));
      assert.ok(raw);
      assert.deepEqual(JSON.parse(raw), persisted);
      expected.set(draftKey(result.id), raw);
      if (state === 'active' && replaceOwn) {
        if (actor.owned) expected.delete(draftKey(actor.owned));
        actor.owned = result.id;
      }
    };
    const remove = (actor: Session, ids: string[]) => {
      for (const id of ids) {
        const raw = expected.get(draftKey(id));
        if (actor.writer && raw && (JSON.parse(raw) as DraftRecord).writer === actor.writer) {
          expected.delete(draftKey(id));
          expected.delete(resolvedKey(id));
        }
      }
      if (actor.owned && !expected.has(draftKey(actor.owned))) actor.owned = undefined;
    };
    try {
      for (let step = 0; step < 96; step++) {
        const session = next(sessions.length), actor = sessions[session];
        const command = step < commands.length ? commands[step] : pick(next, commands);
        const available = records(), targetIndex = next(available.length), target = available[targetIndex];
        trace.push(`${step}: session=${session} ${command} target=${targetIndex}`);
        if (command === 'reload') {
          sessions[session] = { store: new DraftStore(storage, actor.location), location: actor.location, updated: 0 };
        } else if (command === 'clear') {
          actor.store.clearOwn();
          remove(actor, actor.owned ? [actor.owned] : []);
        } else if (command === 'remove') {
          const ids = [target.id, ...available.filter(() => next(4) === 0).map(record => record.id), 'unknown'];
          actor.store.remove(ids);
          remove(actor, ids);
        } else if (command === 'save') {
          actor.store.markSaved(target);
          for (const record of available) {
            if (record.resource === actor.location.resource && record.state === 'active'
              && (!actor.writer || record.writer !== actor.writer) && sameContent(record, target)) {
              expected.set(resolvedKey(record.id), '1');
            }
          }
        } else if (command === 'legacy-update') {
          put(legacyKey, JSON.stringify(draft(next)));
        } else if (command === 'migrate') {
          const raw = expected.get(legacyKey)!, marker = 'coral:migrated-draft:' + legacyKey;
          const result = actor.store.migrate(legacyKey);
          if (expected.get(marker) === raw) assert.equal(result, undefined);
          else {
            assert.ok(result);
            add(actor, result, JSON.parse(raw) as Draft, [], undefined, 'active', false);
            expected.set(marker, raw);
          }
          assert.equal(actor.store.migrate(legacyKey), undefined, 'unchanged legacy bytes migrated twice');
        } else if (command === 'failed-write') {
          storage.failWrites = true;
          try { assert.throws(() => actor.store.write(draft(next)), /Generated quota failure/); }
          finally { storage.failWrites = false; }
        } else {
          const input = command === 'write' ? draft(next) : target;
          const consumed = command === 'write' ? [] : [target.id, ...target.consumed];
          const state = command === 'discard' ? 'discarded' : 'active';
          const replaceOwn = command !== 'undo';
          const undo = command === 'recover' ? target.id : undefined;
          const before = JSON.stringify(input);
          const result = actor.store.write(input, consumed, undo, state, replaceOwn);
          add(actor, result, input, consumed, undo, state, replaceOwn);
          assert.equal(JSON.stringify(input), before, 'write mutated its input snapshot');
          if (command !== 'write') {
            actor.store.remove(consumed);
            remove(actor, consumed);
          }
        }
        assert.deepEqual([...storage.values].sort(), [...expected].sort());
      }
    } catch (cause) {
      throw new Error(`draft trace seed=${seed}\n${trace.join('\n')}`, { cause });
    }
  }
});
