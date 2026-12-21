import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfig } from '../native-http.js';
import { resourceUri } from './src/content.js';
import { VaultRegistry } from './src/vault.js';
import { startNativeMcp } from '../native-mcp.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
const trashIds = (root: string) => existsSync(join(root, '.trash')) ? readdirSync(join(root, '.trash')).sort() : [];

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'coral-language-operations-'));
  const root = join(directory, 'notes');
  mkdirSync(join(root, 'docs/assets'), { recursive: true });
  mkdirSync(join(root, 'archive'));
  const registry = new VaultRegistry(fixtureConfig({ data_dir: join(directory, 'data'), vaults: { notes: { path: root } } }));
  let server: ReturnType<typeof startNativeMcp> | undefined;
  const native = () => server ??= startNativeMcp(registry.config);
  const relocate: Awaited<ReturnType<typeof startNativeMcp>>['relocate'] = async (name, args) => (await native()).relocate(name, args);
  cleanup.push(async () => {
    try { await (await server)?.close(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  const id = randomUUID();
  const paths = { zh: 'docs/缓存 空格.md', en: 'docs/缓存 空格.en.md' };
  const raw = {
    zh: `---\r\ntitle: 缓存原理\r\ncoral_note_id: ${id}\r\ncoral_language: zh\r\ncoral_primary: true\r\ncustom: [ a, b ]\r\n---\r\n# 缓存原理\r\n![图片](assets/pixel.png)\r\n`,
    en: `---\r\ntitle: Cache mechanics\r\ncoral_note_id: ${id}\r\ncoral_language: en\r\ncoral_primary: false\r\n---\r\n# Cache mechanics\r\n![Image](assets/pixel.png)\r\n`,
  };
  for (const language of ['zh', 'en'] as const) writeFileSync(join(root, paths[language]), raw[language]);
  writeFileSync(join(root, 'docs/assets/pixel.png'), Buffer.from([1, 2, 3]));
  const uri = (path: string) => resourceUri('notes', path);
  const zh = registry.document(uri(paths.zh)), en = registry.document(uri(paths.en));
  return { root, registry, paths, raw, uri, zh, en, native, relocate };
}

test('moving either language moves the whole note and maintains links and images for both versions', async () => {
  const { root, registry, paths, raw, uri, en, relocate } = fixture();
  writeFileSync(join(root, 'source.md'), `[中文](docs/${encodeURIComponent('缓存 空格')}.md) [English](docs/${encodeURIComponent('缓存 空格')}.en.md)\n[[docs/缓存 空格.en|English]]\n`);
  const result = await relocate('move_document', { uri: en.uri, directory: 'archive', version: en.version, update_links: true, note_version: registry.noteLanguages(en.uri).signature });
  assert.equal(result.uri, uri('archive/缓存 空格.en.md'));
  for (const language of ['zh', 'en'] as const) {
    assert.ok(!existsSync(join(root, paths[language])));
    assert.equal(readFileSync(join(root, paths[language].replace('docs/', 'archive/')), 'utf8'), raw[language].replace('assets/pixel.png', '../docs/assets/pixel.png'));
  }
  assert.equal(registry.noteLanguages(result.uri).primary.uri, uri('archive/缓存 空格.md'));
  assert.equal(registry.notes('notes').filter(doc => doc.metadata.coral_note_id).length, 1);
  const source = readFileSync(join(root, 'source.md'), 'utf8');
  assert.ok(source.includes(`(archive/${encodeURIComponent('缓存 空格')}.md)`));
  assert.ok(source.includes(`(archive/${encodeURIComponent('缓存 空格')}.en.md)`));
  assert.ok(source.includes('[[archive/缓存 空格.en|English]]'));
});

test('grouped rename uses the primary filename and preserves bytes without link maintenance', async () => {
  const { root, registry, paths, raw, uri, en, relocate } = fixture();
  const renamed = await relocate('rename_document', { uri: en.uri, name: '新名称.md', version: en.version });
  assert.equal(renamed.uri, uri('docs/新名称.en.md'));
  assert.equal(readFileSync(join(root, 'docs/新名称.md'), 'utf8'), raw.zh);
  assert.equal(readFileSync(join(root, 'docs/新名称.en.md'), 'utf8'), raw.en);
  assert.ok(!existsSync(join(root, paths.zh)));
  assert.ok(!existsSync(join(root, paths.en)));
  assert.equal(registry.noteLanguages(renamed.uri).primary.uri, uri('docs/新名称.md'));
  assert.equal(Object.hasOwn(renamed, 'operation_id'), false);
  const moved = await relocate('move_document', { uri: renamed.uri, directory: 'archive', version: renamed.version });
  assert.equal(moved.uri, uri('archive/新名称.en.md'));
  assert.equal(readFileSync(join(root, 'archive/新名称.md'), 'utf8'), raw.zh);
  assert.equal(readFileSync(join(root, 'archive/新名称.en.md'), 'utf8'), raw.en);
  assert.equal(Object.hasOwn(moved, 'operation_id'), false);
});

test('grouped rename and move check all destinations before changing either language', async () => {
  const { root, paths, raw, zh, relocate } = fixture();
  writeFileSync(join(root, 'docs/new.en.md'), 'Existing English note');
  await assert.rejects(() => relocate('rename_document', { uri: zh.uri, name: 'new.md', version: zh.version, update_links: true }), /同名/);
  assert.ok(!existsSync(join(root, 'docs/new.md')));
  writeFileSync(join(root, 'archive/缓存 空格.en.md'), 'Existing English note');
  await assert.rejects(() => relocate('move_document', { uri: zh.uri, directory: 'archive', version: zh.version }), /同名/);
  assert.ok(!existsSync(join(root, 'archive/缓存 空格.md')));
  for (const language of ['zh', 'en'] as const) assert.equal(readFileSync(join(root, paths[language]), 'utf8'), raw[language]);
});

test('a stale note version protects the other language during rename, move and deletion', async () => {
  const { root, paths, raw, zh, en, native, relocate } = fixture();
  const service = await native();
  const noteVersion = (await service.call<{ note_version: string }>('read_document', { uri: zh.uri })).note_version;
  await (await native()).write('update_document', { uri: en.uri, content: '# Updated by another agent', version: en.version });
  await assert.rejects(() => relocate('rename_document', { uri: zh.uri, name: 'new.md', version: zh.version, note_version: noteVersion }), /语言版本已变化/);
  await assert.rejects(() => relocate('move_document', { uri: zh.uri, directory: 'archive', version: zh.version, note_version: noteVersion }), /语言版本已变化/);
  await assert.rejects(() => service.call('delete_document', { uri: zh.uri, version: zh.version, note_version: noteVersion }), /语言版本已变化/);
  assert.equal(readFileSync(join(root, paths.zh), 'utf8'), raw.zh);
  assert.ok(readFileSync(join(root, paths.en), 'utf8').includes('# Updated by another agent'));
  assert.deepEqual((await service.call<{ items: unknown[] }>('list_trash', { vault_id: 'notes' })).items, []);
  assert.deepEqual(trashIds(root), []);
});

test('deleting a language recycles one complete note and restore refuses any member collision', async () => {
  const { root, registry, paths, raw, en, native } = fixture();
  const service = await native();
  const noteVersion = (await service.call<{ note_version: string }>('read_document', { uri: en.uri })).note_version;
  await service.call('delete_document', { uri: en.uri, version: en.version, note_version: noteVersion });
  for (const path of Object.values(paths)) assert.ok(!existsSync(join(root, path)));
  assert.equal(registry.notes('notes').length, 0);
  const listing = await service.call<{ items: { id: string; path: string; version: string }[] }>('list_trash', { vault_id: 'notes' });
  assert.equal(listing.items.length, 1);
  const [trash] = listing.items;
  assert.deepEqual(trashIds(root), [trash.id]);
  const batch = join(root, '.trash', trash.id);
  const recordBytes = readFileSync(join(batch, '.coral-trash.json'));
  const record = JSON.parse(recordBytes.toString());
  assert.equal(record.kind, 'file');
  assert.equal(record.path, paths.zh);
  assert.deepEqual(record.members.sort(), Object.values(paths).sort());
  for (const language of ['zh', 'en'] as const) assert.equal(readFileSync(join(batch, paths[language]), 'utf8'), raw[language]);
  assert.equal(trash.path, paths.zh);
  writeFileSync(join(root, paths.en), 'External file must survive');
  await assert.rejects(() => service.call('restore_trash', { vault_id: 'notes', entry_id: trash.id, version: trash.version }), /同名/);
  assert.ok(!existsSync(join(root, paths.zh)));
  assert.equal(readFileSync(join(root, paths.en), 'utf8'), 'External file must survive');
  assert.deepEqual(readFileSync(join(batch, '.coral-trash.json')), recordBytes);
  for (const language of ['zh', 'en'] as const) assert.equal(readFileSync(join(batch, paths[language]), 'utf8'), raw[language]);
  unlinkSync(join(root, paths.en));
  await service.call('restore_trash', { vault_id: 'notes', entry_id: trash.id, version: trash.version });
  for (const language of ['zh', 'en'] as const) assert.equal(readFileSync(join(root, paths[language]), 'utf8'), raw[language]);
  assert.equal(registry.notes('notes').length, 1);
  assert.deepEqual((await service.call<{ items: unknown[] }>('list_trash', { vault_id: 'notes' })).items, []);
  assert.deepEqual(trashIds(root), []);
});
