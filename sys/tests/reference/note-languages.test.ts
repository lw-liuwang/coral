import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfig } from '../native-http.js';
import { resourceUri } from './src/content.js';
import { VaultRegistry, type DocumentLanguage } from './src/vault.js';
import { startNativeMcp } from '../native-mcp.js';

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'coral-languages-'));
  const registry = new VaultRegistry(fixtureConfig({ data_dir: directory }));
  let server: Awaited<ReturnType<typeof startNativeMcp>> | undefined;
  t.after(async () => {
    try { await server?.close(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  server = await startNativeMcp(registry.config);
  const { call, write } = server;
  const refresh = () => call('refresh_vaults');
  const update = async (uri: string, content: string, version: string) => {
    await write('update_document', { uri, content, version });
    return registry.document(uri);
  };
  const createLanguageVersion = async (uri: string, language: DocumentLanguage, content: string, version: string,
    options: { sourceLanguage?: DocumentLanguage; title?: string } = {}) => {
    await refresh();
    const result = await write('create_language_version', { uri, language, content, version,
      ...(options.sourceLanguage !== undefined ? { source_language: options.sourceLanguage } : {}), ...(options.title !== undefined ? { title: options.title } : {}) });
    return registry.document(String(result.uri));
  };
  return { registry, root: join(directory, 'obsdian/default'), server, refresh, createLanguageVersion, update };
}

test('a language version uses two ordinary files but one browsable note and keeps independent content', async t => {
  const { registry, root, createLanguageVersion } = await fixture(t);
  const original = registry.create('default', '缓存容量', '# 缓存容量\n\n中文内容。', { tags: ['cache'], paragraph_indent: '2em' }, 'cache', '课程 #1');
  const english = await createLanguageVersion(original.uri, 'en', '---\ntitle: Cache capacity\nowner: writer\n---\n# Cache capacity\n\nEnglish content.', original.version);
  const source = registry.document(original.uri);
  assert.equal(source.body, original.body);
  assert.deepEqual(source.metadata.tags, ['cache']);
  assert.equal(source.metadata.paragraph_indent, '2em');
  assert.notEqual(source.version, original.version);
  assert.equal(english.relative, '课程 #1/cache.en.md');
  assert.equal(english.metadata.owner, 'writer');
  assert.equal(english.metadata.paragraph_indent, '2em');
  assert.equal(english.metadata.coral_note_id, source.metadata.coral_note_id);
  assert.equal(english.metadata.coral_primary, false);
  assert.equal(source.metadata.coral_primary, true);
  assert.ok(existsSync(join(root, english.relative)));
  assert.equal(registry.scan('default').documents.length, 2);
  assert.equal(registry.notes('default').length, 1);
  assert.equal(registry.browse('default', '课程 #1').documents[0].uri, original.uri);
  assert.equal(registry.browse('default').directories[0].document_count, 1);
  const listed = registry.listDocuments('default');
  assert.equal(listed.total, 1);
  assert.equal(listed.documents[0].language_versions?.length, 2);
  assert.equal(registry.listVaults().vaults[0].document_count, 1);
  const read = registry.readDocument(english.uri);
  assert.equal(read.note_uri, original.uri);
  assert.equal(read.language, 'en');
  assert.equal(read.language_versions?.length, 2);
  assert.equal(read.content, english.raw);
  assert.equal(registry.download(english.uri).bytes.toString('utf8'), english.raw);
});

test('an English source can add Chinese explicitly and updates protect the language identity', async t => {
  const { registry, createLanguageVersion, update } = await fixture(t);
  const original = registry.create('default', 'English source', '# English source\n\nOriginal.', {}, 'source');
  const chinese = await createLanguageVersion(original.uri, 'zh', '# 中文版本\n\n解释。', original.version, { sourceLanguage: 'en', title: '中文版本' });
  const before = registry.noteLanguages(chinese.uri);
  assert.equal(before.versions.find(item => item.document.uri === original.uri)?.language, 'en');
  assert.equal(before.primary.uri, chinese.uri);
  assert.equal(registry.notes('default')[0].uri, chinese.uri);
  assert.equal(chinese.title, '中文版本');
  const updated = await update(chinese.uri, '---\ntitle: 更新的中文标题\n---\n# 中文版本\n\n改写。', chinese.version);
  assert.equal(updated.metadata.coral_note_id, chinese.metadata.coral_note_id);
  assert.equal(updated.metadata.coral_language, 'zh');
  assert.equal(registry.notes('default').length, 1);
  assert.notEqual(registry.noteLanguages(original.uri).signature, before.signature);
  assert.equal(registry.document(original.uri).body, original.body);
  await assert.rejects(() => update(updated.uri, '---\ncoral_language: en\n---\nWrong identity', updated.version), /关联字段/);
  await assert.rejects(() => update(updated.uri, 'old edit', chinese.version), /文档已被修改/);
});

test('language creation rejects stale sources, duplicate languages and collisions without overwriting', async t => {
  const { registry, root, createLanguageVersion, update } = await fixture(t);
  const original = registry.create('default', '原文', '# Original', {}, 'original');
  const latest = await update(original.uri, '# Changed', original.version);
  await assert.rejects(() => createLanguageVersion(original.uri, 'en', '# Stale', original.version), /原文已被修改/);
  assert.ok(!existsSync(join(root, 'original.en.md')));
  await assert.rejects(() => createLanguageVersion(original.uri, 'zh', '# Same language', latest.version), /必须与原文语言不同/);
  writeFileSync(join(root, 'original.en.md'), '# Unrelated existing English file');
  await assert.rejects(() => createLanguageVersion(original.uri, 'en', '# Translation', latest.version), /同名语言版本文件/);
  assert.equal(registry.document(latest.uri).raw, latest.raw);
  assert.equal(readFileSync(join(root, 'original.en.md'), 'utf8'), '# Unrelated existing English file');
  unlinkSync(join(root, 'original.en.md'));
  const english = await createLanguageVersion(original.uri, 'en', '# Translation', latest.version);
  const current = registry.document(original.uri);
  await assert.rejects(() => createLanguageVersion(current.uri, 'en', '# Duplicate', current.version), /已有此语言版本/);
  assert.equal(registry.document(english.uri).body, '# Translation');
});

test('ordinary language-like filenames are independent and ambiguous declarations never hide files', async t => {
  const { registry, root, server, refresh, createLanguageVersion } = await fixture(t);
  registry.create('default', 'One', '# One', {}, 'note');
  registry.create('default', 'Separate English', '# English', {}, 'note.en');
  assert.equal(registry.notes('default').length, 2);
  const source = registry.create('default', 'Grouped', '# Grouped', {}, 'grouped');
  const english = await createLanguageVersion(source.uri, 'en', '# English', source.version);
  writeFileSync(join(root, 'duplicate.md'), english.raw);
  assert.equal(registry.notes('default').length, 5);
  assert.ok(registry.notes('default').filter(doc => doc.metadata.coral_note_id).every(doc => /歧义/.test(doc.warning!)));
  await refresh();
  const response = await fetch(server.base + '/document?' + new URLSearchParams({ uri: source.uri }));
  const html = await response.text();
  assert.equal(response.status, 200, html);
  assert.equal(html.split('语言版本关联有歧义').length - 1, 1);
  await assert.rejects(() => createLanguageVersion(source.uri, 'en', '# More', registry.document(source.uri).version), /语言关联或 YAML 属性无效/);
});

test('manual rename and deletion leave surviving language versions discoverable', async t => {
  const { registry, root, createLanguageVersion } = await fixture(t);
  const source = registry.create('default', 'Grouped', '# Grouped', {}, 'grouped');
  const english = await createLanguageVersion(source.uri, 'en', '# English', source.version);
  renameSync(join(root, 'grouped.md'), join(root, 'renamed.md'));
  const renamedUri = resourceUri('default', 'renamed.md');
  assert.equal(registry.noteLanguages(english.uri).primary.uri, renamedUri);
  assert.equal(registry.notes('default').length, 1);
  unlinkSync(join(root, 'renamed.md'));
  assert.equal(registry.notes('default')[0].uri, english.uri);
  const recreated = await createLanguageVersion(english.uri, 'zh', '# 新中文版本', english.version);
  assert.equal(registry.notes('default').length, 1);
  assert.equal(registry.noteLanguages(recreated.uri).primary.uri, recreated.uri);
});

test('language discovery rejects a file changing while its family is scanned', async t => {
  const { registry, root, createLanguageVersion } = await fixture(t);
  const source = registry.create('default', 'Race', '# Race', {}, 'race');
  await createLanguageVersion(source.uri, 'en', '# English', source.version);
  const before = registry.document(source.uri);
  const realReaddir = fs.readdirSync;
  let changed = false;
  fs.readdirSync = ((path: fs.PathLike, ...args: unknown[]) => {
    if (!changed && String(path) === root) {
      changed = true;
      writeFileSync(join(root, 'race.md'), before.raw.replace('# Race', '# External write'));
    }
    return (realReaddir as (...args: unknown[]) => unknown)(path, ...args);
  }) as typeof fs.readdirSync;
  syncBuiltinESMExports();
  try { assert.throws(() => registry.noteLanguages(source.uri), /读取期间笔记内容发生变化/); }
  finally { fs.readdirSync = realReaddir; syncBuiltinESMExports(); }
});

test('an incomplete language inventory does not block physical reads', async t => {
  const { registry, root, createLanguageVersion } = await fixture(t);
  registry.create('default', 'Ordinary', '# Ordinary', {}, 'ordinary');
  const source = registry.create('default', 'Grouped', '# Grouped', {}, 'grouped');
  const english = await createLanguageVersion(source.uri, 'en', '# English', source.version);
  const blocked = join(root, 'unreadable');
  mkdirSync(blocked);
  const realReaddir = fs.readdirSync;
  fs.readdirSync = ((path: fs.PathLike, ...args: unknown[]) => {
    if (String(path) === blocked) throw Object.assign(new Error('access denied'), { code: 'EACCES' });
    return (realReaddir as (...args: unknown[]) => unknown)(path, ...args);
  }) as typeof fs.readdirSync;
  syncBuiltinESMExports();
  try {
    const read = registry.readDocument(english.uri);
    assert.equal(read.content, english.raw);
    assert.equal(read.language_info_incomplete, true);
    assert.equal(read.language_versions, undefined);
    assert.equal(read.note_uri, undefined);
    assert.match(read.language_info_error!, /无法读取/);
  } finally { fs.readdirSync = realReaddir; syncBuiltinESMExports(); }
});
