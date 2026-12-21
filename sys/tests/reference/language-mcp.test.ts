import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixtureConfig } from '../native-http.js';
import { VaultRegistry } from './src/vault.js';
import { reviewedWrite } from '../mcp-ci.js';
import { startNativeHttp } from '../native-http.js';

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coral-language-mcp-'));
  const config = fixtureConfig({ data_dir: root });
  const registry = new VaultRegistry(config);
  const client = new Client({ name: 'language-writing-agent', version: '1' });
  let server: Awaited<ReturnType<typeof startNativeHttp>> | undefined;
  t.after(async () => {
    try { await client.close(); }
    finally {
      try { await server?.close(); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
  server = await startNativeHttp(config);
  await client.connect(new StreamableHTTPClientTransport(new URL(server.base + '/mcp')));
  const refresh = () => call(client, 'refresh_vaults');
  return { registry, client, refresh };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name, arguments: args });
  assert.ok(!response.isError, JSON.stringify(response));
  assert.ok(response.structuredContent);
  return response.structuredContent as Record<string, unknown>;
}

async function write(client: Client, name: string, args: Record<string, unknown>) {
  const response = await reviewedWrite(client, name, args);
  assert.ok(!response.isError, JSON.stringify(response));
  assert.ok(response.structuredContent);
  return response.structuredContent as Record<string, unknown>;
}

async function readAll(client: Client, uri: string): Promise<Record<string, unknown> & { content: string; version: string }> {
  let content = '', offset = 0;
  let version: string | undefined;
  for (;;) {
    const chunk = await call(client, 'read_document', { uri, offset, max_chars: 100, ...(version ? { version } : {}) });
    version ??= String(chunk.version);
    assert.equal(chunk.version, version);
    content += String(chunk.content);
    if (chunk.next_offset === null) return { ...chunk, content, version };
    offset = Number(chunk.next_offset);
  }
}

test('MCP discovers and creates a language version without duplicating the logical note', async t => {
  const { registry, client, refresh } = await fixture(t);
  const source = registry.create('default', '缓存带宽', '# 缓存带宽\n\n同一笔记的原文。\n\n## 计算\n\n$2+2=4$\n\n```ts\nconst bytes = 4;\n```', { tags: ['reading'] }, 'cache', '课程');
  await refresh();
  const tools = (await client.listTools()).tools;
  const tool = tools.find(item => item.name === 'create_language_version')!;
  assert.ok(tool);
  assert.equal(tool.annotations?.readOnlyHint, false);
  assert.equal(tool.annotations?.destructiveHint, false);
  assert.ok(tool.inputSchema.required?.includes('version'));
  assert.ok(tool.inputSchema.required?.includes('content'));
  assert.match(client.getInstructions()!, /create_language_version/);
  const guide = await call(client, 'get_writing_guide', { topic: 'languages' });
  assert.match(String(guide.markdown), /^## 中英文版本/);
  assert.match(String(guide.markdown), /不运行翻译模型/);
  assert.match(String(guide.markdown), /source_language/);
  const complete = await call(client, 'get_writing_guide');
  assert.ok(String(complete.markdown).includes(String(guide.markdown).trim()));

  const before = await readAll(client, source.uri);
  const english = '# Cache bandwidth\n\nThe original note in English.\n\n## Calculation\n\n$2+2=4$\n\n```ts\nconst bytes = 4;\n```';
  const created = await write(client, 'create_language_version', { uri: source.uri, version: before.version, language: 'en', title: 'Cache bandwidth', content: english });
  assert.equal(created.language, 'en');
  assert.equal(created.note_uri, source.uri);
  assert.notEqual(created.uri, source.uri);
  assert.deepEqual((created.language_versions as { language: string }[]).map(item => item.language).sort(), ['en', 'zh']);
  const translated = await readAll(client, String(created.uri));
  assert.ok(translated.content.endsWith(english));
  assert.equal(translated.note_uri, source.uri);
  assert.equal(translated.language, 'en');
  const currentSource = await readAll(client, source.uri);
  assert.notEqual(currentSource.version, source.version, 'Establishing the group changes the source metadata version');
  assert.equal(registry.document(source.uri).body, source.body);
  assert.deepEqual(registry.document(source.uri).metadata.tags, ['reading']);
  assert.equal(registry.scan('default').documents.length, 2, 'Both language files remain on disk');
  const listing = await call(client, 'list_documents', { vault_id: 'default' });
  assert.equal(listing.total, 1);
  assert.equal((listing.documents as { uri: string }[])[0].uri, source.uri);
  const directory = await call(client, 'browse_directory', { vault_id: 'default', directory: '课程' });
  assert.equal(directory.total, 1);
  assert.equal((directory.entries as { uri: string }[])[0].uri, source.uri);
  const englishSearch = await call(client, 'search_documents', { query: 'Calculation', vault_id: 'default' });
  assert.equal(englishSearch.total, 0, 'The English alternative is not independently searched');
  const chineseSearch = await call(client, 'search_documents', { query: '缓存带宽', vault_id: 'default' });
  assert.equal(chineseSearch.total, 1);
  const hit = (chineseSearch.results as { uri: string; title: string; version: string; snippet: string }[])[0];
  assert.equal(hit.uri, source.uri);
  assert.equal(hit.title, source.title);
  assert.equal(hit.version, currentSource.version);
  assert.match(hit.snippet, /缓存带宽/);
  const sharedSearch = await call(client, 'search_documents', { query: 'bytes', vault_id: 'default', limit: 1 });
  assert.equal(sharedSearch.total, 1);
  assert.equal(sharedSearch.next_cursor, null);

  const sourceBytes = registry.document(source.uri).raw;
  const updated = await write(client, 'update_document', { uri: created.uri, version: created.version, content: '---\ntitle: Updated English title\n---\n# Updated English title\n\nRevised explanation.' });
  assert.equal(updated.language, 'en');
  assert.equal(updated.note_uri, source.uri);
  assert.equal(registry.document(source.uri).raw, sourceBytes, 'Editing English must not synchronize Chinese implicitly');
  const englishBytes = registry.document(String(created.uri)).raw;
  const duplicate = await reviewedWrite(client, 'create_language_version', { uri: source.uri, version: currentSource.version, language: 'en', content: 'Must not overwrite English' });
  assert.equal(duplicate.isError, true);
  assert.match(JSON.stringify(duplicate), /该笔记已有此语言版本，请打开后编辑/);
  assert.equal(registry.document(source.uri).raw, sourceBytes);
  assert.equal(registry.document(String(created.uri)).raw, englishBytes);
  assert.equal(registry.document(String(created.uri)).version, updated.version);
});

test('MCP preserves ordinary English filenames and rejects stale or invalid language creation', async t => {
  const { registry, client, refresh } = await fixture(t);
  const ordinary = registry.create('default', 'Ordinary English file', '# Separate note', {}, 'separate.en');
  const source = registry.create('default', 'English source', '# English source\n\nTechnical explanation.', {}, 'original');
  await refresh();
  const stale = await readAll(client, source.uri);
  await write(client, 'update_document', { uri: source.uri, content: '# English source\n\nChanged before translation.', version: stale.version });
  const changed = registry.document(source.uri);
  await refresh();
  const current = await readAll(client, source.uri);
  assert.equal(current.version, changed.version);
  const conflict = await reviewedWrite(client, 'create_language_version', { uri: source.uri, version: stale.version, language: 'zh', source_language: 'en', content: '# 中文版本' });
  assert.equal(conflict.isError, true);
  assert.match(JSON.stringify(conflict), /原文已被修改，请重新打开后再添加语言版本/);
  assert.equal(registry.scan('default').documents.length, 2);
  const invalid = await client.callTool({ name: 'create_language_version', arguments: { uri: source.uri, version: current.version, language: 'fr', content: '# Unsupported language' } });
  assert.equal(invalid.isError, true);
  assert.match(JSON.stringify(invalid), /请求参数无效：/);
  assert.equal(registry.document(source.uri).raw, changed.raw);
  assert.equal(registry.document(ordinary.uri).raw, ordinary.raw);
  const translated = await write(client, 'create_language_version', { uri: source.uri, version: current.version, source_language: 'en', language: 'zh', title: '中文版本', content: '# 中文版本\n\n技术说明。' });
  assert.equal(translated.language, 'zh');
  assert.equal(translated.note_uri, translated.uri);
  const originalEnglish = await call(client, 'read_document', { uri: source.uri });
  assert.equal(originalEnglish.language, 'en');
  assert.equal(originalEnglish.note_uri, translated.uri);
  const notes = await call(client, 'list_documents', { vault_id: 'default' });
  assert.equal(notes.total, 2);
  assert.ok((notes.documents as { uri: string }[]).some(item => item.uri === ordinary.uri));
  assert.ok((notes.documents as { uri: string }[]).some(item => item.uri === translated.uri));
  assert.ok(!(notes.documents as { uri: string }[]).some(item => item.uri === source.uri));
  assert.equal((await call(client, 'search_documents', { query: 'Changed before translation', vault_id: 'default' })).total, 0);
  assert.equal((await call(client, 'search_documents', { query: 'Separate note', vault_id: 'default' })).total, 1, 'Existing unpaired English notes keep their search behavior');
});

test('MCP note_version guards other-language changes before grouped operations', async t => {
  const { registry, client, refresh } = await fixture(t);
  const source = registry.create('default', 'Grouped note', '# Source', {}, 'grouped');
  await refresh();
  const before = await readAll(client, source.uri);
  const english = await write(client, 'create_language_version', { uri: source.uri, version: before.version, language: 'en', content: '# English' });
  const observed = await call(client, 'read_document', { uri: source.uri });
  await write(client, 'update_document', { uri: english.uri, version: english.version, content: '# Changed English' });
  mkdirSync(join(registry.vault('default').root, 'archive'));
  await refresh();
  const current = await call(client, 'read_document', { uri: source.uri });
  assert.equal(current.version, observed.version);
  assert.notEqual(current.note_version, observed.note_version);
  const sourceBytes = registry.document(source.uri).raw;
  const englishBytes = registry.document(String(english.uri)).raw;
  for (const [name, extra] of [
    ['move_document', { directory: 'archive' }],
    ['rename_document', { name: 'renamed.md' }],
    ['delete_document', {}],
  ] as const) {
    const response = await client.callTool({ name, arguments: { uri: source.uri, version: observed.version, note_version: observed.note_version, ...extra } });
    assert.equal(response.isError, true, name);
    assert.match(JSON.stringify(response), /笔记的语言版本已变化，请刷新后重试/, name);
  }
  assert.equal(registry.scan('default').documents.length, 2);
  assert.equal(registry.document(source.uri).relative, 'grouped.md');
  assert.equal(registry.document(source.uri).raw, sourceBytes);
  assert.equal(registry.document(String(english.uri)).raw, englishBytes);
  const latest = await call(client, 'read_document', { uri: source.uri });
  const moved = await call(client, 'move_document', { uri: source.uri, version: latest.version, note_version: latest.note_version, directory: 'archive' });
  assert.ok(String(moved.uri).includes('/archive/'));
  assert.ok(registry.scan('default').documents.every(doc => doc.relative.startsWith('archive/')));
});

for (const blockedName of ['blocked', '不可读 目录', 'opaque-😀']) {
  test(`MCP reads a safe file when unrelated language discovery is incomplete but refuses creation (${blockedName})`, { skip: process.platform === 'win32' ? 'Directory chmod does not deny enumeration on Windows' : false }, async t => {
    const { registry, client, refresh } = await fixture(t);
    const originalSource = registry.create('default', 'Readable source', '# Readable source', {}, 'readable');
    await refresh();
    const before = await readAll(client, originalSource.uri);
    const created = await write(client, 'create_language_version', { uri: originalSource.uri, version: before.version, language: 'en', content: '# Readable English' });
    const source = registry.document(originalSource.uri);
    const english = registry.document(String(created.uri));
    const observed = await call(client, 'read_document', { uri: source.uri });
    const blocked = join(registry.vault('default').root, blockedName);
    mkdirSync(blocked);
    const originalMode = statSync(blocked).mode & 0o7777;
    try {
      chmodSync(blocked, 0);
      assert.throws(() => readdirSync(blocked), { code: 'EACCES' });
      await refresh();
      const read = await call(client, 'read_document', { uri: source.uri });
      assert.equal(read.content, source.raw);
      assert.equal(read.version, source.version);
      assert.equal(read.version, observed.version);
      assert.equal(read.language_info_incomplete, true);
      assert.match(String(read.language_info_error), /目录/);
      assert.equal(read.note_uri, undefined);
      assert.equal(read.language_versions, undefined);
      const refused = await reviewedWrite(client, 'create_language_version', { uri: source.uri, version: observed.version, language: 'en', content: '# Translation' });
      assert.equal(refused.isError, true);
      assert.match(JSON.stringify(refused), /目录/);
      assert.equal(registry.document(source.uri).raw, source.raw);
      assert.equal(registry.document(english.uri).raw, english.raw);
    } finally {
      chmodSync(blocked, originalMode);
    }
    assert.equal(registry.scan('default').documents.length, 2);
  });
}
