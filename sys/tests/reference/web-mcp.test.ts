import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createConfig } from './src/config.js';
import { VaultRegistry } from './src/vault.js';
import { reviewedWrite } from '../mcp-ci.js';
import { startNativeHttp } from '../native-http.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
const trashIds = (root: string) => existsSync(join(root, '.trash')) ? readdirSync(join(root, '.trash')).sort() : [];
async function fixture(resultsPerPage = 20) {
  const root = mkdtempSync(join(tmpdir(), 'coral-http-'));
  const project = join(root, 'project');
  mkdirSync(join(project, 'docs'), { recursive: true });
  const raw = '\uFEFF---\r\ntitle: Design\r\n---\r\n# Overview\r\n数据库索引设计\r\n';
  writeFileSync(join(project, 'docs/design.md'), raw);
  const config = createConfig({ data_dir: join(root, 'data'), vaults: { project: { path: project } }, search: { results_per_page: resultsPerPage } });
  const registry = new VaultRegistry(config);
  let server: Awaited<ReturnType<typeof startNativeHttp>> | undefined;
  const client = new Client({ name: 'fixture-reader', version: '1' });
  cleanup.push(async () => {
    try { await client.close(); }
    finally {
      try { await server?.close(); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
  server = await startNativeHttp(config);
  const base = server.base;
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  const refresh = () => callMcp(client, 'refresh_vaults');
  return { base, registry, client, refresh, root, project, raw };
}
async function readDocument(base: string, uri: string): Promise<{ uri: string; version: string }> {
  const response = await fetch(base + '/api/document?' + new URLSearchParams({ uri }));
  assert.equal(response.status, 200);
  return response.json();
}
const params = (data: Record<string, string>) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data), redirect: 'manual' as const });
const searchResultUris = (html: string) => [...html.matchAll(/<[^>]*\bclass="[^"]*\bresult-item\b[^"]*"[^>]*>/g)].map(match => {
  const uri = match[0].match(/\bdata-document-uri="([^"]+)"/)?.[1];
  assert.ok(uri, 'Each search result identifies its document');
  return uri;
});
function searchPageLink(html: string, label: string, base: string) {
  const link = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .find(match => match[2].replace(/<[^>]*>/g, '').trim() === label);
  return link ? new URL(link[1].replaceAll('&amp;', '&'), base) : undefined;
}
function formFields(html: string, action: string): Record<string, string> {
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].filter(match => match[0].includes(`action="${action}"`));
  assert.equal(forms.length, 1, `Show one ${action} form`);
  return Object.fromEntries([...forms[0][0].matchAll(/<input\b[^>]*>/g)].flatMap(match => {
    const name = match[0].match(/\bname="([^"]+)"/)?.[1];
    const value = match[0].match(/\bvalue="([^"]*)"/)?.[1];
    return name && value !== undefined ? [[name, value.replaceAll('&#34;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')]] : [];
  }));
}
type ToolResponse = { content: CallToolResult['content']; isError?: boolean; structuredContent?: Record<string, unknown> };
const toolCall = (client: Client, request: Parameters<Client['callTool']>[0]) => client.callTool(request, CallToolResultSchema) as Promise<ToolResponse>;
async function reviewedCall(client: Client, name: string, args: Record<string, unknown>) {
  return await reviewedWrite(client, name, args) as ToolResponse;
}
async function rejectedWrite(client: Client, name: string, args: Record<string, unknown>) {
  const first = await toolCall(client, { name, arguments: args });
  const response = first.structuredContent?.ci ? await reviewedCall(client, name, args) : first;
  assert.equal(response.isError, true, JSON.stringify(response));
  assert.equal(response.structuredContent?.ci, undefined, JSON.stringify(response));
  return response;
}
async function callMcp(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = ['create_document', 'update_document', 'create_language_version'].includes(name)
    ? await reviewedCall(client, name, args)
    : await toolCall(client, { name, arguments: args });
  assert.ok(!response.isError, JSON.stringify(response));
  assert.ok(response.structuredContent);
  return response.structuredContent as Record<string, unknown>;
}

test('Web maintains references and reports changed notes while MCP keeps an opt-in byte-preserving contract', async () => {
  const { base, project, registry, refresh } = await fixture();
  mkdirSync(join(project, 'archive'));
  writeFileSync(join(project, 'source.md'), '[read](docs/design.md)\n[[docs/design|Design]]');
  await refresh();
  const client = new Client({ name: 'organizing-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const tools = await client.listTools();
  for (const name of ['move_document', 'rename_document', 'rename_directory']) {
    const schema = tools.tools.find(tool => tool.name === name)!.inputSchema;
    assert.equal((schema.properties!.update_links as { default: boolean }).default, false);
    assert.ok(!schema.required?.includes('update_links'));
  }
  const doc = await readDocument(base, 'coral://vault/project/docs/design.md');
  const moved = await callMcp(client, 'move_document', { uri: doc.uri, directory: 'archive', version: doc.version });
  assert.equal(moved.updated_documents, undefined);
  assert.equal(readFileSync(join(project, 'source.md'), 'utf8'), '[read](docs/design.md)\n[[docs/design|Design]]');
  await callMcp(client, 'move_document', { uri: moved.uri, directory: 'docs', version: moved.version });
  const response = await fetch(base + '/move', params({ uri: doc.uri, version: doc.version, directory: 'archive', from: 'document' }));
  assert.equal(response.status, 303);
  const destination = new URL(response.headers.get('location')!, base);
  assert.ok(destination.searchParams.get('operation'));
  const html = await (await fetch(destination)).text();
  assert.match(html, /aria-label="整理结果"/);
  assert.match(html, /已更新 1 篇笔记的链接/);
  assert.match(html, /project\/source\.md/);
  assert.equal(readFileSync(join(project, 'source.md'), 'utf8'), '[read](archive/design.md)\n[[archive/design|Design]]');
  const renamed = await callMcp(client, 'rename_document', { uri: moved.uri, name: 'renamed.md', version: moved.version, update_links: true });
  assert.equal((renamed.updated_documents as { uri: string }[])[0].uri, 'coral://vault/project/source.md');
  assert.ok(renamed.operation_id);
  assert.deepEqual(renamed.unresolved_links, []);
  assert.ok(readFileSync(join(project, 'source.md'), 'utf8').includes('archive/renamed.md'));
  assert.equal(registry.document(String(renamed.uri)).version, renamed.version);
});

test('renaming and moving remap the search result anchor to the new document URI', async () => {
  const { base, project } = await fixture();
  mkdirSync(join(project, 'archive'));
  const search = await (await fetch(base + '/search?q=Design&vault=project&cursor=0')).text();
  const readUrl = searchPageLink(search, 'Design', base)!;
  let returnTo = readUrl.searchParams.get('return_to')!;
  const before = new URL(returnTo, base).hash;
  const doc = await readDocument(base, 'coral://vault/project/docs/design.md');
  const renamed = await fetch(base + '/rename', params({ uri: doc.uri, version: doc.version, name: 'final.md', from: 'document', return_to: returnTo }));
  const nextUrl = new URL(renamed.headers.get('location')!, base);
  returnTo = nextUrl.searchParams.get('return_to')!;
  const afterRename = new URL(returnTo, base);
  assert.notEqual(afterRename.hash, before);
  assert.ok((await (await fetch(afterRename)).text()).includes('id="' + afterRename.hash.slice(1) + '"'));
  const current = await readDocument(base, nextUrl.searchParams.get('uri')!);
  const moved = await fetch(base + '/move', params({ uri: current.uri, version: current.version, directory: 'archive', from: 'document', return_to: returnTo }));
  const afterMove = new URL(new URL(moved.headers.get('location')!, base).searchParams.get('return_to')!, base);
  assert.notEqual(afterMove.hash, afterRename.hash);
  assert.equal(afterMove.searchParams.get('q'), 'Design');
  assert.equal(afterMove.searchParams.get('vault'), 'project');
  assert.ok((await (await fetch(afterMove)).text()).includes('id="' + afterMove.hash.slice(1) + '"'));
});

test('native conflict responses keep the draft and expose the current document without relaxing its version', async () => {
  const { base, registry, project, raw } = await fixture();
  const doc = await readDocument(base, 'coral://vault/project/docs/design.md');
  writeFileSync(join(project, 'docs/design.md'), raw.replace('数据库索引设计', '外部写入的新版本'));
  const response = await fetch(base + '/edit', params({ uri: doc.uri, version: doc.version, content: '浏览器中尚未合并的草稿' }));
  assert.equal(response.status, 409);
  const html = await response.text();
  assert.match(html, /id="conflict-actions" class="btns">/);
  assert.ok(searchPageLink(html, '查看最新版本', base));
  assert.ok(html.includes('浏览器中尚未合并的草稿'));
  assert.ok(html.includes('name="version" value="' + doc.version + '"'));
  assert.ok(registry.document(doc.uri).raw.includes('外部写入的新版本'));
});

test('reading navigation follows natural sibling order and stays within the current directory', async () => {
  const { base, project, registry, client, refresh } = await fixture();
  mkdirSync(join(project, 'lessons/nested'), { recursive: true });
  for (const number of [100, 11, 9, 10]) writeFileSync(join(project, 'lessons/' + number + '.md'), '# Lesson ' + number);
  writeFileSync(join(project, 'lessons/nested/10.md'), '# Nested lesson');
  await refresh();
  const uri = (number: number) => 'coral://vault/project/lessons/' + number + '.md';
  const html = await (await fetch(base + '/document?' + new URLSearchParams({ uri: uri(10) }))).text();
  assert.match(html, /第 2 \/ 4 篇/);
  assert.match(html, /rel="prev" href="[^"]*9\.md&amp;reading=start"/);
  assert.match(html, /rel="next" href="[^"]*11\.md&amp;reading=start"/);
  assert.match(html, /aria-label="文末阅读导航"/);
  assert.equal([...html.matchAll(/<nav class="reading-nav/g)].length, 1);
  assert.match(html, /<\/article><nav class="reading-nav/);
  assert.doesNotMatch(html.match(/<nav class="reading-nav[^]*?<\/nav>/)?.[0] ?? '', /Nested lesson|design\.md/);
  const link = html.match(/href="([^"]*#doc-[a-f0-9]+)"/)!;
  assert.ok(link);
  const anchor = link[1].split('#')[1];
  const listing = await (await fetch(base + '/?vault=project&directory=lessons')).text();
  assert.ok(listing.includes('id="' + anchor + '" data-document-uri="' + uri(10) + '"'));
  const first = await (await fetch(base + '/document?' + new URLSearchParams({ uri: uri(9) }))).text();
  assert.match(first, /第 1 \/ 4 篇/);
  assert.ok(!first.includes('rel="prev"'));
  const last = await (await fetch(base + '/document?' + new URLSearchParams({ uri: uri(100) }))).text();
  assert.match(last, /第 4 \/ 4 篇/);
  assert.ok(!last.includes('rel="next"'));
  const removed = registry.document(uri(11));
  await callMcp(client, 'delete_document', { uri: removed.uri, version: removed.version });
  await refresh();
  const refreshed = await (await fetch(base + '/document?' + new URLSearchParams({ uri: uri(10) }))).text();
  assert.match(refreshed, /第 2 \/ 3 篇/);
  assert.match(refreshed, /rel="next" href="[^"]*100\.md&amp;reading=start"/);
});

test('reading note navigation orders logical siblings and keeps the primary selected for a translation', async () => {
  const { base, project, refresh } = await fixture();
  const directory = '课程 空格';
  mkdirSync(join(project, directory, '子目录'), { recursive: true });
  for (const name of ['100.md', '11.md', '10.md', '9.md', 'index.md']) {
    writeFileSync(join(project, directory, name), `---\ntitle: Note ${name}\n---\n# Note\n\n## Chapter\n\nContent`);
  }
  writeFileSync(join(project, directory, '子目录/hidden.md'), 'Descendant');
  const id = '00000000-0000-4000-8000-000000000001';
  writeFileSync(join(project, directory, '10.md'), `---\ntitle: 中文标题\ncoral_note_id: ${id}\ncoral_language: zh\ncoral_primary: true\n---\n# 中文标题\n\n## 章节\n\n中文`);
  writeFileSync(join(project, directory, '10.en.md'), `---\ntitle: English\ncoral_note_id: ${id}\ncoral_language: en\ncoral_primary: false\n---\n# English\n\n## Chapter\n\nEnglish`);
  await refresh();
  const uri = 'coral://vault/project/' + encodeURIComponent(directory) + '/10.en.md';
  const returnTo = '/search?cursor=20&q=KV&vault=project#doc-0123456789abcdef';
  const response = await fetch(base + '/document?' + new URLSearchParams({ uri, return_to: returnTo }));
  assert.equal(response.status, 200);
  const html = await response.text();
  const rail = html.match(/<aside\b[^>]*class="reading-notes"[^>]*>[\s\S]*?<\/aside>/)?.[0];
  assert.ok(rail, 'Show the note column');
  assert.equal([...rail.matchAll(/<li>/g)].length, 5);
  assert.doesNotMatch(rail, /10\.en\.md|Descendant/);
  assert.deepEqual([...rail.matchAll(/<span>([^<]*)<\/span>/g)].map(match => match[1]), ['Note index.md', 'Note 9.md', '中文标题', 'Note 11.md', 'Note 100.md']);
  assert.match(rail, /title="10\.md" aria-current="page"/);
  assert.equal([...rail.matchAll(/aria-current=/g)].length, 1);
  for (const match of rail.matchAll(/<a\b[^>]*href="([^"]+)"/g)) {
    assert.equal(new URL(match[1].replaceAll('&amp;', '&'), base).searchParams.get('return_to'), returnTo);
  }
  const sidebar = html.indexOf('<aside class="sidebar"');
  assert.ok(sidebar >= 0 && sidebar < html.indexOf(rail));
  assert.ok(html.indexOf('<aside class="reading-outline"') >= html.indexOf(rail) + rail.length);
});

test('only reading pages show note and chapter navigation even without headings', async () => {
  const { base, registry, refresh } = await fixture();
  const doc = registry.create('default', 'Standalone', 'A paragraph without headings.');
  await refresh();
  const paths = [
    ['/document?' + new URLSearchParams({ uri: doc.uri }), true],
    ['/edit?' + new URLSearchParams({ uri: doc.uri }), false],
    ['/?vault=default', false],
    ['/search?q=Standalone', false],
  ] as const;
  for (const [path, reading] of paths) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.equal(html.includes('aria-label="笔记导航"'), reading, path);
    assert.equal(html.includes('aria-label="文章导航"'), reading, path);
    assert.equal(html.includes('data-drawer-toggle="chapters"'), reading, path);
    if (reading) {
      assert.match(html, /title="Standalone\.md" aria-current="page"/);
      assert.match(html, /aria-label="文章目录"><ol><\/ol>/);
    }
  }
});

test('cyclic YAML properties render safely and corrupt Vault trash states do not break other pages', async () => {
  const { base, project, registry, refresh } = await fixture();
  writeFileSync(join(project, 'cycle.md'), '---\ntitle: Circular YAML\nvalue: &value\n  self: *value\n---\n# Circular YAML');
  await refresh();
  const page = await fetch(base + '/document?' + new URLSearchParams({ uri: 'coral://vault/project/cycle.md' }));
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Circular YAML'));
  const state = join(registry.config.data_dir, '.coral/vault-trash/damaged');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'state.json'), '{');
  await refresh();
  const trash = await fetch(base + '/trash');
  assert.equal(trash.status, 200);
  assert.ok((await trash.text()).includes('1 项回收内容无法读取'));
  assert.equal((await fetch(base)).status, 200);
});

test('notes move through Web and MCP without rewriting bytes or overwriting destinations', async () => {
  const { base, registry, project, raw } = await fixture();
  mkdirSync(join(project, 'archive/2026-11'), { recursive: true });
  const doc = await readDocument(base, 'coral://vault/project/docs/design.md');
  const page = await (await fetch(base + '/move?' + new URLSearchParams({ uri: doc.uri }))).text();
  assert.match(page, /name="directory"/);
  assert.match(page, /value="archive\/2026-11"/);
  const stale = await fetch(base + '/move', params({ uri: doc.uri, directory: 'archive/2026-11', version: 'stale' }));
  assert.equal(stale.status, 409);
  writeFileSync(join(project, 'archive/2026-11/design.md'), 'occupied');
  const collision = await fetch(base + '/move', params({ uri: doc.uri, directory: 'archive/2026-11', version: doc.version }));
  assert.equal(collision.status, 409);
  assert.equal(readFileSync(join(project, 'archive/2026-11/design.md'), 'utf8'), 'occupied');
  rmSync(join(project, 'archive/2026-11/design.md'));
  const response = await fetch(base + '/move', params({ uri: doc.uri, directory: 'archive/2026-11', version: doc.version, from: 'document' }));
  assert.equal(response.status, 303);
  assert.match(response.headers.get('location')!, /archive%2F2026-11%2Fdesign.md/);
  assert.equal((await fetch(base + '/api/document?' + new URLSearchParams({ uri: doc.uri }))).status, 404);
  const client = new Client({ name: 'coral-move-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const movedUri = 'coral://vault/project/archive/2026-11/design.md';
  const moved = await callMcp(client, 'read_document', { uri: movedUri });
  assert.equal(moved.version, doc.version);
  const returned = await callMcp(client, 'move_document', { uri: movedUri, directory: '', version: moved.version });
  assert.equal(returned.uri, 'coral://vault/project/design.md');
  assert.deepEqual(registry.download(String(returned.uri)).bytes, Buffer.from(raw));
});

test('folder URIs and full breadcrumbs follow renames through Web and MCP', async () => {
  const { base, registry, project, raw } = await fixture();
  const root = await (await fetch(base + '/?vault=project')).text();
  assert.match(root, /data-copy="coral:\/\/vault\/project\/docs"/);
  const original = await readDocument(base, 'coral://vault/project/docs/design.md');
  const page = await (await fetch(base + '/document?' + new URLSearchParams({ uri: original.uri }))).text();
  assert.match(page, /aria-label="当前位置"[^]*>docs<\/a>[^]*aria-current="page">design.md/);
  const form = await (await fetch(base + '/rename?' + new URLSearchParams({ uri: original.uri }))).text();
  assert.ok(form.includes('value="design.md"') && form.includes(`value="${original.version}"`));
  const stale = await fetch(base + '/rename', params({ uri: original.uri, name: 'new.md', version: 'stale' }));
  assert.equal(stale.status, 409);
  assert.ok((await stale.text()).includes('value="new.md"'));
  const renamed = await fetch(base + '/rename', params({ uri: original.uri, name: '新名字.md', version: original.version, from: 'document' }));
  assert.equal(renamed.status, 303);
  const newPage = await (await fetch(base + renamed.headers.get('location'))).text();
  assert.ok(newPage.includes('aria-current="page">新名字.md'));
  assert.equal((await fetch(base + '/document?' + new URLSearchParams({ uri: original.uri }))).status, 404);
  assert.equal(readFileSync(join(project, 'docs/新名字.md'), 'utf8'), raw);

  const client = new Client({ name: 'mcp-renaming-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const listing = await callMcp(client, 'browse_directory', { vault_id: 'project' });
  const folder = (listing.entries as { uri: string; version: string }[]).find(entry => entry.uri === 'coral://vault/project/docs')!;
  const moved = await callMcp(client, 'rename_directory', { uri: folder.uri, name: '资料', version: folder.version });
  assert.equal(moved.uri, 'coral://vault/project/' + encodeURIComponent('资料'));
  const doc = await readDocument(base, 'coral://vault/project/' + encodeURIComponent('资料') + '/' + encodeURIComponent('新名字.md'));
  const file = await callMcp(client, 'rename_document', { uri: doc.uri, name: 'final.md', version: doc.version });
  assert.equal(file.uri, 'coral://vault/project/' + encodeURIComponent('资料') + '/final.md');
  assert.equal(registry.document(String(file.uri)).raw, raw);
  assert.equal((await toolCall(client, { name: 'rename_directory', arguments: { uri: file.uri, name: 'wrong', version: file.version } })).isError, true);
  const folderPage = await (await fetch(base + '/?' + new URLSearchParams({ vault: 'project', directory: '资料' }))).text();
  assert.ok(folderPage.includes('aria-current="page">资料'));
  assert.ok(folderPage.includes(`data-copy="${moved.uri}"`));
});

test('Web app exposes only the knowledge base and supports multiple Vaults', async () => {
  const { base } = await fixture();
  const response = await fetch(base);
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.ok(page.includes('知识库'));
  assert.ok(!page.includes('随手记') && !page.includes('求职') && !page.includes('LLM'));
  for (const removed of ['/journal', '/jobs', '/ingest', '/sources', '/sources/view/example.md', '/kb', '/pages', '/pages/new', '/pages/example']) assert.equal((await fetch(base + removed)).status, 404);
  assert.equal((await fetch(base + '/sources/upload', params({}))).status, 404);
  assert.equal((await fetch(base + '/pages/new', params({}))).status, 404);
  const project = await (await fetch(base + '/?vault=project&directory=docs')).text();
  assert.ok(project.includes('Design'));
});

test('browser reload refreshes the catalog and API after external Vault removal', async () => {
  const { base, registry, project, refresh, client } = await fixture();
  await callMcp(client, 'create_vault', { name: 'manual' });
  const managed = registry.vault('manual');
  const defaultRoot = registry.vault('default').root;
  await refresh();
  const initial = await (await fetch(base)).text();
  assert.ok(!initial.includes('title="刷新知识库"'));
  assert.ok(initial.includes('href="/?vault=default"'));
  assert.ok(initial.includes('href="/?vault=manual"'));

  rmSync(defaultRoot, { recursive: true });
  rmSync(managed.root, { recursive: true });
  rmSync(project, { recursive: true });
  const reload = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const request = get(base, { headers: { 'Sec-Fetch-Mode': 'navigate', 'Cache-Control': 'max-age=0' } }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', data => { body += data; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
      response.on('error', reject);
    });
    request.on('error', reject);
  });
  assert.equal(reload.status, 200);
  const refreshed = reload.body;
  assert.ok(!refreshed.includes('coral://vault/default/'));
  assert.ok(!refreshed.includes('coral://vault/manual/'));
  assert.ok(refreshed.includes('coral://vault/project/') && refreshed.includes('暂不可用'));
  const listing = await (await fetch(base + '/api/vaults')).json();
  assert.deepEqual(listing.vaults.map((vault: { id: string }) => vault.id), ['project']);
  assert.equal(listing.vaults[0].available, false);
  assert.equal((await fetch(base + '/?vault=default')).status, 404);
  assert.equal((await fetch(base + '/?vault=manual')).status, 404);
});

test('manual create, edit, conflict, search and delete over HTTP', async () => {
  const { base, registry } = await fixture();
  const created = await fetch(base + '/new', params({ vault: 'default', title: '中文笔记', content: '原始正文' }));
  assert.equal(created.status, 303);
  const location = created.headers.get('location')!;
  assert.equal((await fetch(base + location)).status, 200);
  const saved = registry.scan('default').documents[0];
  const doc = await readDocument(base, saved.uri);
  const updated = await fetch(base + '/edit', params({ uri: doc.uri, version: doc.version, content: '修订后的正文' }));
  assert.equal(updated.status, 303);
  const conflict = await fetch(base + '/edit', params({ uri: doc.uri, version: doc.version, content: '不能覆盖' }));
  assert.equal(conflict.status, 409);
  assert.ok((await conflict.text()).includes('不能覆盖'));
  assert.equal(registry.document(doc.uri).body, '修订后的正文');
  const searched = await (await fetch(base + '/api/search?q=' + encodeURIComponent('修订'))).json();
  assert.equal(searched.results[0].uri, doc.uri);
  const current = await readDocument(base, doc.uri);
  const fields = { uri: doc.uri, version: current.version };
  const confirmation = await fetch(base + '/delete', params(fields));
  assert.equal(confirmation.status, 200);
  assert.match(await confirmation.text(), /name="confirmed" value="1"/);
  const deleted = await fetch(base + '/delete', params({ ...fields, confirmed: '1' }));
  assert.equal(deleted.status, 303);
  assert.equal((await fetch(base + location)).status, 404);
});

test('Web creation parses frontmatter like preview and MCP and preserves invalid input', async () => {
  const { base, registry } = await fixture();
  const content = '---\ntitle: Markdown title\ntags: [audit, reading]\nowner: testing\n---\n# Body heading\n\nBody text';
  const response = await fetch(base + '/new', params({ vault: 'default', title: 'Form title', content }));
  assert.equal(response.status, 303);
  const doc = registry.scan('default').documents[0];
  assert.equal(doc.title, 'Form title');
  assert.deepEqual(doc.metadata.tags, ['audit', 'reading']);
  assert.equal(doc.metadata.owner, 'testing');
  assert.equal(doc.body, '# Body heading\n\nBody text');
  assert.equal([...doc.raw.matchAll(/^---$/gm)].length, 2);
  const invalid = '---\ntags: [unclosed\n---\nKeep my draft';
  const failed = await fetch(base + '/new', params({ vault: 'default', title: 'Invalid draft', directory: 'drafts', content: invalid }));
  assert.equal(failed.status, 400);
  const html = await failed.text();
  assert.match(html, /YAML 属性格式无效/);
  assert.ok(html.includes(invalid));
  assert.match(html, /name="title"[^>]*value="Invalid draft"/);
  assert.match(html, /<select name="directory">[^]*<option value="drafts" selected>/);
  assert.equal(registry.scan('default').documents.length, 1);
});

test('Web forms retain the directory, derive the target language and preserve invalid rename context', async () => {
  const { base, registry } = await fixture();
  const creation = await fetch(base + '/new?vault=project&directory=docs');
  assert.equal(creation.status, 200);
  const creationHtml = await creation.text();
  assert.match(creationHtml, /<option value="docs" selected>/);
  assert.ok(creationHtml.includes('更改位置'));
  assert.doesNotMatch(creationHtml, /<input\b[^>]*name="directory"/);
  const source = await readDocument(base, 'coral://vault/project/docs/design.md');
  const language = await fetch(base + '/languages/new?' + new URLSearchParams({ uri: source.uri }));
  assert.equal(language.status, 200);
  const languageHtml = await language.text();
  assert.match(languageHtml, /name="source_language"/);
  assert.doesNotMatch(languageHtml, /<select name="language"/);
  const translated = await fetch(base + '/languages/new', params({ uri: source.uri, version: source.version, source_language: 'en', language: 'en', derive_language: '1', title: '中文译文', content: '# 中文译文' }));
  assert.equal(translated.status, 303);
  const translatedUri = new URL(translated.headers.get('location')!, base).searchParams.get('uri')!;
  const doc = registry.document(translatedUri);
  assert.equal(doc.metadata.coral_language, 'zh');
  const returnTo = '/search?cursor=20&q=Design&vault=project#doc-0123456789abcdef';
  const fields = { uri: doc.uri, version: doc.version, name: 'invalid.txt', from: 'document', return_to: returnTo };
  const invalid = await fetch(base + '/rename', params(fields));
  assert.equal(invalid.status, 400);
  const retained = formFields(await invalid.text(), '/rename');
  for (const [name, value] of Object.entries(fields)) assert.equal(retained[name], value, name);
  assert.equal(registry.document(doc.uri).raw, doc.raw);
});

test('Web pages share one sidebar search form and expose its scope only on search results', async () => {
  const { base } = await fixture();
  const uri = 'coral://vault/project/docs/design.md';
  for (const path of ['/', '/?vault=project', '/document?' + new URLSearchParams({ uri }), '/edit?' + new URLSearchParams({ uri }), '/search', '/search?q=索引&vault=project']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    const html = await response.text();
    const sidebars = [...html.matchAll(/<aside\b[^>]*aria-label="知识库导航"[^>]*>[\s\S]*?<\/aside>/g)];
    assert.equal(sidebars.length, 1, path);
    const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].filter(match => /\brole="search"/.test(match[0]));
    assert.equal(forms.length, 1, path);
    const form = forms[0][0];
    assert.ok(sidebars[0][0].includes(form), 'Keep the search form in the sidebar');
    assert.match(form, /action="\/search"/);
    assert.match(form, /<input[^>]*type="search"[^>]*aria-label="搜索知识库"/);
    assert.match(form, /<button[^>]*aria-label="搜索"/);
    assert.doesNotMatch(form, /<input[^>]*name="vault"/);
    assert.doesNotMatch(html, /<dialog\b/);
    if (path.startsWith('/search')) {
      assert.match(form, /<select[^>]*name="vault"[^>]*aria-label="搜索范围"/);
      assert.match(form, /<option value="">全部知识库<\/option>/);
      if (path.includes('vault=project')) assert.match(form, /<option value="project" selected>/);
    } else assert.doesNotMatch(form, /<select\b/);
  }
});

test('Web search finds all knowledge bases and distinguishes identical titles by source path', async () => {
  const { base, registry, refresh } = await fixture();
  const documents = [
    registry.create('default', 'Shared title', 'searchneedle', {}, 'first', 'notes'),
    registry.create('project', 'Shared title', 'searchneedle', {}, 'second', 'docs'),
    registry.create('project', 'Shared title', 'searchneedle', {}, 'third', 'archive'),
  ];
  await refresh();
  const expected = documents.map(doc => doc.uri).sort();
  for (const scope of [undefined, '', '   ']) {
    const query = new URLSearchParams({ q: 'searchneedle' });
    if (scope !== undefined) query.set('vault', scope);
    const response = await fetch(base + '/search?' + query);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.deepEqual(searchResultUris(html).sort(), expected);
    const visible = html.replace(/<[^>]*>/g, ' ');
    for (const doc of documents) assert.ok(visible.includes(doc.relative), `Show the source path ${doc.relative}`);
    for (const id of ['default', 'project']) assert.ok(visible.includes(registry.vault(id).name));
  }
  for (const scope of ['default', 'project']) {
    const response = await fetch(base + '/search?' + new URLSearchParams({ q: 'searchneedle', vault: scope }));
    assert.equal(response.status, 200);
    assert.deepEqual(searchResultUris(await response.text()).sort(), documents.filter(doc => doc.vaultId === scope).map(doc => doc.uri).sort());
  }
  const filenameSearch = await fetch(base + '/search?' + new URLSearchParams({ q: 'archive/third.md' }));
  assert.equal(filenameSearch.status, 200);
  assert.deepEqual(searchResultUris(await filenameSearch.text()), [documents[2].uri]);
});

test('Web search pagination preserves the query and selected knowledge-base scope', async () => {
  const { base, registry, refresh } = await fixture(2);
  const documents = Array.from({ length: 5 }, (_, index) => registry.create(index < 2 ? 'default' : 'project', `Result ${index}`, 'pagingneedle'));
  await refresh();
  for (const scope of ['', 'project']) {
    const query = new URLSearchParams({ q: 'pagingneedle', ...(scope ? { vault: scope } : {}) });
    let page = await (await fetch(base + '/search?' + query)).text();
    const first = searchResultUris(page);
    assert.equal(first.length, 2);
    assert.equal(searchPageLink(page, '上一页', base), undefined);
    const seen = [...first];
    let pageNumber = 1;
    while (searchPageLink(page, '下一页', base)) {
      const next = searchPageLink(page, '下一页', base)!;
      assert.equal(next.pathname, '/search');
      assert.equal(next.searchParams.get('q'), 'pagingneedle');
      assert.equal(next.searchParams.get('vault') || '', scope);
      assert.equal(next.searchParams.get('cursor'), String(pageNumber * 2));
      assert.ok(pageNumber < 3, 'Pagination must terminate');
      const response = await fetch(next);
      assert.equal(response.status, 200);
      page = await response.text();
      seen.push(...searchResultUris(page));
      if (pageNumber === 1) {
        const previous = searchPageLink(page, '上一页', base)!;
        assert.ok(previous);
        assert.equal(previous.searchParams.get('q'), 'pagingneedle');
        assert.equal(previous.searchParams.get('vault') || '', scope);
        assert.equal(previous.searchParams.get('cursor'), '0');
        assert.deepEqual(searchResultUris(await (await fetch(previous)).text()), first);
      }
      pageNumber++;
    }
    const expected = documents.filter(doc => !scope || doc.vaultId === scope).map(doc => doc.uri).sort();
    assert.deepEqual(seen.sort(), expected);
  }
});

test('Web global search reports unavailable knowledge bases and keeps available results', async () => {
  const { base, registry, refresh, project } = await fixture();
  const available = registry.create('default', 'Available result', 'partialneedle');
  registry.create('project', 'Unavailable result', 'partialneedle');
  rmSync(project, { recursive: true });
  await refresh();
  const response = await fetch(base + '/search?q=partialneedle');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.deepEqual(searchResultUris(html), [available.uri]);
  const feedback = [...html.matchAll(/<[^>]*role="(?:alert|status)"[^>]*>([\s\S]*?)<\/div>/g)].map(match => match[1].replace(/<[^>]*>/g, ' ')).join(' ');
  assert.ok(feedback.includes('project'), 'Name the library omitted from search');
  assert.match(feedback, /暂不可用|未搜索|无法读取|搜索不完整/);
  const scoped = await fetch(base + '/search?q=partialneedle&vault=project');
  assert.equal(scoped.status, 404);
  assert.match(await scoped.text(), /知识库暂不可用/);
});

test('create empty folders through Web with conflict errors preserving the parent and name', async () => {
  const { base, project } = await fixture();
  assert.equal((await fetch(base + '/directories/new?vault=project&directory=docs')).status, 200);
  const fields = { vault: 'project', directory: 'docs', name: '设计资料' };
  const created = await fetch(base + '/directories/new', params(fields));
  assert.equal(created.status, 303);
  assert.equal(new URL(created.headers.get('location')!, base).searchParams.get('directory'), 'docs');
  const listing = await (await fetch(base + created.headers.get('location'))).text();
  assert.ok(listing.includes('设计资料'));
  const conflict = await fetch(base + '/directories/new', params(fields));
  assert.equal(conflict.status, 409);
  const errorPage = await conflict.text();
  assert.ok(errorPage.includes('同名') && errorPage.includes('value="设计资料"') && errorPage.includes('value="docs"'));
  assert.equal((await fetch(base + '/directories/new', params({ ...fields, name: '../escape' }))).status, 400);
  assert.ok(readFileSync(join(project, 'docs/design.md'), 'utf8').includes('数据库索引设计'));
});

test('catalog creates a knowledge base before documents and preserves form errors', async () => {
  const { base, registry } = await fixture();
  const catalog = await (await fetch(base)).text();
  assert.ok(catalog.includes('创建知识库') && !catalog.includes('创建文档'));
  const form = await (await fetch(base + '/vaults/new')).text();
  assert.ok(!form.includes('name="id"'));
  const created = await fetch(base + '/vaults/new', params({ name: 'kernel', description: '独立仓库' }));
  assert.equal(created.status, 303);
  const location = created.headers.get('location')!;
  const id = new URL(location, base).searchParams.get('vault')!;
  assert.equal(id, 'kernel');
  assert.equal(registry.vault(id).root, join(registry.config.data_dir, 'obsdian', 'kernel'));
  const inside = await (await fetch(base + location)).text();
  assert.ok(inside.includes('创建文档') && inside.includes('kernel'));
  const duplicate = await fetch(base + '/vaults/new', params({ name: 'KERNEL', id: '../escape' }));
  assert.equal(duplicate.status, 409);
  assert.ok((await duplicate.text()).includes('同名'));
  const chinese = await fetch(base + '/vaults/new', params({ name: '研发资料' }));
  assert.equal(chinese.status, 303);
  const chineseId = new URL(chinese.headers.get('location')!, base).searchParams.get('vault')!;
  assert.match(chineseId, /^vault-[0-9a-f-]{36}$/);
  const chinesePage = await (await fetch(base + chinese.headers.get('location'))).text();
  assert.ok(chinesePage.includes('研发资料'));
  const invalid = await fetch(base + '/vaults/new', params({ name: '', description: '保留简介' }));
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.text()).includes('保留简介'));
  await fetch(base + '/new', params({ vault: id, title: '新文档', content: '# 内容' }));
  assert.equal(registry.listDocuments(id).total, 1);
  assert.equal(registry.listDocuments('default').total, 0);
  const listed = await (await fetch(base + '/api/vaults')).json();
  assert.ok(listed.vaults.some((v: { id: string }) => v.id === id));
});

test('upload preserves Unicode filenames, rejects unsupported files, and never overwrites', async () => {
  const { base, registry } = await fixture();
  for (let i = 0; i < 2; i++) {
    const form = new FormData();
    form.append('vault', 'default');
    form.append('files', new Blob(['---\ntitle: 上传标题\ncustom: [one, two]\n---\n上传正文']), '中文 Note.markdown');
    form.append('files', new Blob(['bad']), 'bad.txt');
    const response = await fetch(base + '/upload', { method: 'POST', body: form, redirect: 'manual' });
    assert.equal(response.status, 303);
    const destination = new URL(response.headers.get('location')!, base);
    assert.ok(destination.searchParams.get('result'));
    const report = await (await fetch(destination)).text();
    assert.ok(report.includes(i === 0 ? '中文 Note.md' : '中文 Note-2.md'));
    assert.ok(report.includes('bad.txt'));
    assert.ok(report.includes('仅支持 .md 或 .markdown 文件'));
  }
  const docs = registry.scan('default').documents;
  assert.deepEqual(docs.map(doc => doc.relative).sort(), ['中文 Note-2.md', '中文 Note.md']);
  assert.deepEqual(docs[0].metadata.custom, ['one', 'two']);
});

test('one mixed upload records every outcome, preserves successes and keeps the report out of its URL', async () => {
  const { base, registry } = await fixture();
  const files = [
    ['valid.md', '# Valid'],
    ['valid.md', '# Duplicate'],
    ['broken.md', '---\nbad: [\n---\n# Broken'],
    ['encoding.md', new Uint8Array([0xff, 0xfe])],
    ['plain.txt', 'Unsupported'],
    ['large.md', 'a'.repeat(16 * 1024 * 1024 + 1)],
  ] as const;
  const form = new FormData();
  form.append('vault', 'default');
  for (const [name, content] of files) form.append('files', new Blob([content]), name);
  const response = await fetch(base + '/upload', { method: 'POST', body: form, redirect: 'manual' });
  assert.equal(response.status, 303);
  const destination = new URL(response.headers.get('location')!, base);
  const result = destination.searchParams.get('result');
  assert.ok(result);
  assert.match(result, /^[0-9a-f-]{36}$/);
  assert.equal(destination.pathname, '/');
  assert.equal(destination.searchParams.get('vault'), 'default');
  assert.equal(destination.searchParams.get('directory'), '');
  assert.deepEqual([...destination.searchParams.keys()].sort(), ['directory', 'result', 'vault']);
  for (const [name] of files) assert.ok(!decodeURIComponent(destination.search).includes(name));
  const saved = JSON.parse(readFileSync(join(registry.config.data_dir, '.coral/web-results', result + '.json'), 'utf8'));
  assert.equal(saved.imports.length, 6);
  assert.deepEqual(saved.imports.map((item: { name: string }) => item.name), files.map(([name]) => name));
  assert.deepEqual(saved.imports.slice(0, 2).map((item: { path: string }) => item.path), ['valid.md', 'valid-2.md']);
  for (const [index, reason] of [[2, /YAML/], [3, /UTF-8/], [4, /\.md/], [5, /16 MiB/]] as const) {
    assert.match(saved.imports[index].reason, reason);
    assert.equal(saved.imports[index].uri, undefined);
  }
  assert.deepEqual(registry.scan('default').documents.map(doc => doc.relative).sort(), ['valid-2.md', 'valid.md']);
  for (const [index, body] of ['# Valid', '# Duplicate'].entries()) {
    const uri = saved.imports[index].uri;
    assert.equal(registry.document(uri).body, body);
    const page = await fetch(base + '/document?' + new URLSearchParams({ uri }));
    assert.equal(page.status, 200);
    const read = await fetch(base + '/api/document?' + new URLSearchParams({ uri }));
    assert.equal(read.status, 200);
    assert.ok((await read.json()).content.endsWith(body));
  }
  const report = await fetch(destination);
  assert.equal(report.status, 200);
  const html = await report.text();
  assert.ok(html.includes('已导入 2 个文档，4 个文件未导入'));
  assert.ok(html.includes('查看逐文件结果'));
  for (const name of ['valid.md', 'valid-2.md', 'broken.md', 'encoding.md', 'plain.txt', 'large.md']) assert.ok(html.includes(name));
  for (const reason of [/YAML/, /UTF-8/, /\.md/, /16 MiB/]) assert.match(html, reason);
});

test('directory browsing and uploads preserve arbitrary YAML types as ordinary properties', async () => {
  const { base, registry, project } = await fixture();
  writeFileSync(join(project, 'docs/legacy.md'), '---\ntype: custom-type\ntags: [研发]\n---\n旧文档');
  const root = await (await fetch(base + '/?vault=project')).text();
  assert.ok(root.includes('directory=docs') && !root.includes('转换分类'));
  const formPage = await (await fetch(base + '/new?vault=project&directory=docs')).text();
  assert.ok(formPage.includes('name="directory"') && !formPage.includes('name="type"'));
  const created = await fetch(base + '/new', params({ vault: 'project', title: '新文档', directory: 'docs', content: '# 新文档' }));
  assert.equal(created.status, 303);
  const doc = registry.scan('project').documents.find(doc => doc.title === '新文档')!;
  assert.equal(doc.relative, 'docs/新文档.md');
  assert.equal(doc.metadata.type, undefined);
  const form = new FormData();
  form.append('vault', 'project'); form.append('directory', 'docs');
  form.append('files', new Blob(['---\ntype: meeting\ntags: [团队]\n---\n记录']), '会议.md');
  const uploaded = await fetch(base + '/upload', { method: 'POST', body: form, redirect: 'manual' });
  assert.equal(uploaded.status, 303);
  assert.match(uploaded.headers.get('location')!, /directory=docs/);
  const meeting = registry.document('coral://vault/project/docs/' + encodeURIComponent('会议.md'));
  assert.equal(meeting.metadata.type, 'meeting');
  assert.deepEqual(meeting.metadata.tags, ['团队']);
  const view = await (await fetch(base + '/document?uri=' + encodeURIComponent(meeting.uri))).text();
  assert.ok(view.includes('meeting') && !view.includes('转换分类'));
  assert.equal((await fetch(base + '/?vault=project&directory=../escape')).status, 400);
  assert.equal((await fetch(base + '/new', params({ vault: 'project', title: 'Blocked', directory: '.obsidian', content: '' }))).status, 400);
  assert.equal((await fetch(base + '/retype', params({ uri: doc.uri, type: 'concept' }))).status, 404);
  assert.equal(registry.document(doc.uri).relative, 'docs/新文档.md');
});

test('delete files and folders from their listing, return to parent and reject stale requests', async () => {
  const { base, registry, client, refresh } = await fixture();
  const doc = registry.create('default', '文档', '内容', {}, undefined, '项目/docs');
  await refresh();
  const initial = await readDocument(base, doc.uri);
  const listing = await (await fetch(base + '/?vault=default&directory=' + encodeURIComponent('项目/docs'))).text();
  assert.ok(listing.includes('删除文档：文档') && listing.includes('action="/delete"'));
  assert.equal((await fetch(base + '/delete', params({ uri: doc.uri, confirmed: '1' }))).status, 409);
  assert.equal(registry.document(doc.uri).raw, doc.raw);
  writeFileSync(join(registry.vault('default').root, doc.relative), doc.raw.replace('内容', 'New content'));
  assert.equal((await fetch(base + '/delete', params({ uri: doc.uri, version: initial.version, confirmed: '1' }))).status, 409);
  await refresh();
  const current = await readDocument(base, doc.uri);
  const confirmation = await fetch(base + '/delete', params({ uri: doc.uri, version: current.version }));
  assert.equal(confirmation.status, 200);
  assert.match(await confirmation.text(), /name="confirmed" value="1"/);
  assert.equal(registry.document(doc.uri).body, 'New content');
  writeFileSync(join(registry.vault('default').root, doc.relative), doc.raw.replace('内容', 'Changed after confirmation'));
  assert.equal((await fetch(base + '/delete', params({ uri: doc.uri, version: current.version, confirmed: '1' }))).status, 409);
  assert.equal(registry.document(doc.uri).body, 'Changed after confirmation');
  const latest = registry.document(doc.uri);
  const deleted = await fetch(base + '/delete', params({ uri: doc.uri, version: latest.version, confirmed: '1' }));
  assert.equal(deleted.status, 303);
  const target = new URL(deleted.headers.get('location')!, base);
  assert.equal(target.searchParams.get('directory'), '项目/docs');
  assert.ok(target.searchParams.get('result'));
  const report = await (await fetch(target)).text();
  assert.ok(report.includes('已移入回收站。'));
  assert.match(report, /action="\/trash\/restore"/);
  assert.ok(report.includes('name="scope" value="item"'));
  assert.ok(report.includes('name="vault" value="default"'));
  const root = await (await fetch(base + '/?vault=default')).text();
  assert.ok(root.includes('删除文件夹：项目'));
  const folders = await callMcp(client, 'browse_directory', { vault_id: 'default' });
  const folder = (folders.entries as { uri: string; version: string }[])[0];
  const folderUri = 'coral://vault/default/' + encodeURIComponent('项目');
  assert.equal((await fetch(base + '/delete-directory', params({ uri: folderUri, confirmed: '1' }))).status, 409);
  assert.ok(registry.browse('default').directories.some(folder => folder.name === '项目'));
  assert.equal((await fetch(base + '/delete-directory', params({ uri: folderUri, version: 'stale', confirmed: '1' }))).status, 409);
  assert.equal((await fetch(base + '/delete-directory', params({ uri: 'coral://vault/default/../escape', version: 'x', confirmed: '1' }))).status, 400);
  const removed = await fetch(base + '/delete-directory', params({ uri: folderUri, version: folder.version!, confirmed: '1' }));
  assert.equal(removed.status, 303);
  assert.equal(new URL(removed.headers.get('location')!, base).searchParams.get('directory'), '');
  assert.ok(!registry.browse('default').directories.some(folder => folder.name === '项目'));
});

test('a saved delete receipt restores the first document after a later deletion', async () => {
  const { base, registry, refresh } = await fixture();
  const first = registry.create('default', 'Safe', 'Original');
  const later = registry.create('default', 'Later', 'Must remain deleted');
  await refresh();
  const confirmation = await fetch(base + '/delete', params({ uri: first.uri, version: first.version }));
  assert.equal(confirmation.status, 200);
  assert.match(await confirmation.text(), /name="confirmed" value="1"/);
  assert.equal(registry.document(first.uri).raw, first.raw);
  const deleted = await fetch(base + '/delete', params({ uri: first.uri, version: first.version, confirmed: '1' }));
  assert.equal(deleted.status, 303);
  const firstResult = new URL(deleted.headers.get('location')!, base);
  const id = firstResult.searchParams.get('result');
  assert.ok(id);
  const receipt = JSON.parse(readFileSync(join(registry.config.data_dir, '.coral/web-results', id + '.json'), 'utf8')).trash;
  assert.equal(receipt.scope, 'item');
  assert.equal(receipt.vault_id, 'default');
  assert.ok(receipt.entry_id);
  assert.ok(receipt.version);
  const laterDelete = await fetch(base + '/delete', params({ uri: later.uri, version: later.version, confirmed: '1' }));
  assert.equal(laterDelete.status, 303);
  assert.notEqual(new URL(laterDelete.headers.get('location')!, base).searchParams.get('result'), id);
  const report = await fetch(firstResult);
  assert.equal(report.status, 200);
  const fields = formFields(await report.text(), '/trash/restore');
  assert.equal(fields.scope, receipt.scope);
  assert.equal(fields.vault, receipt.vault_id);
  assert.equal(fields.entry, receipt.entry_id);
  assert.equal(fields.version, receipt.version);
  assert.equal((await fetch(base + '/trash/restore', params(fields))).status, 303);
  assert.equal(registry.document(first.uri).raw, first.raw);
  assert.equal((await fetch(base + '/document?' + new URLSearchParams({ uri: first.uri }))).status, 200);
  assert.equal((await fetch(base + '/document?' + new URLSearchParams({ uri: later.uri }))).status, 404);
  assert.throws(() => registry.document(later.uri));
});

test('a completed deletion remains recoverable when a file blocks result storage', async () => {
  const { base, registry, refresh } = await fixture();
  const doc = registry.create('default', 'Receipt', 'Keep recovery');
  await refresh();
  const results = join(registry.config.data_dir, '.coral/web-results');
  mkdirSync(join(registry.config.data_dir, '.coral'), { recursive: true });
  writeFileSync(results, 'blocked');
  const deleted = await fetch(base + '/delete', params({ uri: doc.uri, version: doc.version, confirmed: '1' }));
  assert.equal(deleted.status, 200);
  const html = await deleted.text();
  assert.ok(html.includes('操作已完成'));
  assert.equal((await fetch(base + '/document?' + new URLSearchParams({ uri: doc.uri }))).status, 404);
  const fields = formFields(html, '/trash/restore');
  assert.equal(fields.scope, 'item');
  assert.equal(fields.vault, 'default');
  assert.ok(fields.entry);
  assert.ok(fields.version);
  const restored = await fetch(base + '/trash/restore', params(fields));
  assert.equal(restored.status, 303);
  assert.equal(registry.document(doc.uri).raw, doc.raw);
  assert.equal((await fetch(base + '/document?' + new URLSearchParams({ uri: doc.uri }))).status, 200);
  assert.equal(readFileSync(results, 'utf8'), 'blocked');
});

test('trash web actions restore, reject stale requests, purge, and clear only the selected Vault', async () => {
  const { base, registry, client, refresh, project } = await fixture();
  const root = registry.vault('default').root;
  const doc = registry.create('default', 'Recover', 'Original');
  await callMcp(client, 'delete_document', { uri: doc.uri, version: doc.version });
  await refresh();
  let trash = await callMcp(client, 'list_trash', { vault_id: 'default' });
  let item = (trash.items as { id: string; version: string }[])[0];
  const page = await (await fetch(base + '/trash?vault=default')).text();
  assert.ok(page.includes('恢复：Recover.md') && page.includes('彻底删除：Recover.md'));
  assert.equal((await fetch(base + '/trash/restore', params({ scope: 'item', vault: 'default', entry: item.id, version: 'stale' }))).status, 409);
  assert.equal((await fetch(base + '/trash/restore', params({ scope: 'item', vault: 'default', entry: item.id, version: item.version }))).status, 303);
  assert.equal(registry.document(doc.uri).raw, doc.raw);
  await callMcp(client, 'delete_document', { uri: doc.uri, version: registry.document(doc.uri).version });
  await refresh();
  trash = await callMcp(client, 'list_trash', { vault_id: 'default' });
  item = (trash.items as { id: string; version: string }[])[0];
  const batch = join(root, '.trash', item.id);
  const recordBytes = readFileSync(join(batch, '.coral-trash.json'));
  assert.equal(readFileSync(join(batch, 'Recover.md'), 'utf8'), doc.raw);
  const purgeConfirmation = await fetch(base + '/trash/purge', params({ scope: 'item', vault: 'default', entry: item.id, version: item.version }));
  assert.equal(purgeConfirmation.status, 200);
  assert.ok((await purgeConfirmation.text()).includes('无法恢复'));
  assert.deepEqual(trashIds(root), [item.id]);
  assert.deepEqual(readFileSync(join(batch, '.coral-trash.json')), recordBytes);
  assert.equal(readFileSync(join(batch, 'Recover.md'), 'utf8'), doc.raw);
  const emptyConfirmation = await fetch(base + '/trash/empty', params({ filter: 'default', version: String(trash.version) }));
  assert.equal(emptyConfirmation.status, 200);
  assert.ok((await emptyConfirmation.text()).includes('无法恢复'));
  assert.deepEqual(trashIds(root), [item.id]);
  assert.deepEqual(readFileSync(join(batch, '.coral-trash.json')), recordBytes);
  assert.equal(readFileSync(join(batch, 'Recover.md'), 'utf8'), doc.raw);
  assert.equal((await fetch(base + '/trash/purge', params({ scope: 'item', vault: 'default', entry: '../escape', version: item.version, confirmed: '1' }))).status, 400);
  assert.equal((await fetch(base + '/trash/purge', params({ scope: 'item', vault: 'default', entry: item.id, version: item.version, confirmed: '1' }))).status, 303);
  assert.deepEqual(trashIds(root), []);
  const other = registry.create('project', 'Other', 'Remain');
  await callMcp(client, 'delete_document', { uri: other.uri, version: other.version });
  await refresh();
  const otherIds = trashIds(project);
  assert.equal(otherIds.length, 1);
  const otherBatch = join(project, '.trash', otherIds[0]);
  const otherRecordBytes = readFileSync(join(otherBatch, '.coral-trash.json'));
  assert.equal(readFileSync(join(otherBatch, 'Other.md'), 'utf8'), other.raw);
  const snapshot = await callMcp(client, 'list_trash', { vault_id: 'default' });
  assert.equal((await fetch(base + '/trash/empty', params({ filter: 'default', version: String(snapshot.version), confirmed: '1' }))).status, 303);
  assert.deepEqual(trashIds(project), otherIds);
  assert.deepEqual(readFileSync(join(otherBatch, '.coral-trash.json')), otherRecordBytes);
  assert.equal(readFileSync(join(otherBatch, 'Other.md'), 'utf8'), other.raw);
  assert.equal(((await callMcp(client, 'list_trash', { vault_id: 'project' })).items as unknown[]).length, 1);
});

test('recycled knowledge bases disappear from an actual MCP client and can be restored from Web', async () => {
  const { base, project } = await fixture();
  const client = new Client({ name: 'recycle-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  try {
    const listing = await callMcp(client, 'list_vaults');
    const entry = (listing.vaults as { id: string; version: string }[]).find(v => v.id === 'project')!;
    assert.equal((await fetch(base + '/vaults/delete', params({ vault: 'project', version: entry.version, confirmed: '1' }))).status, 303);
    const catalog = await toolCall(client, { name: 'list_vaults', arguments: {} });
    assert.ok(!JSON.stringify(catalog.structuredContent).includes('coral://vault/project/'));
    const denied = await toolCall(client, { name: 'read_document', arguments: { uri: 'coral://vault/project/docs/design.md' } });
    assert.equal(denied.isError, true);
    let recycled = await callMcp(client, 'list_trash');
    let trash = (recycled.vaults as { id: string; version: string }[]).find(v => v.id === 'project')!;
    assert.equal((await fetch(base + '/trash/restore', params({ scope: 'vault', vault: 'project', version: trash.version }))).status, 303);
    const recovered = await toolCall(client, { name: 'read_document', arguments: { uri: 'coral://vault/project/docs/design.md' } });
    assert.ok(!recovered.isError);
    const active = await callMcp(client, 'list_vaults');
    const current = (active.vaults as { id: string; version: string }[]).find(v => v.id === 'project')!;
    await callMcp(client, 'delete_vault', { vault_id: 'project', version: current.version });
    recycled = await callMcp(client, 'list_trash');
    trash = (recycled.vaults as { id: string; version: string }[]).find(v => v.id === 'project')!;
    assert.equal((await fetch(base + '/trash/purge', params({ scope: 'vault', vault: 'project', version: trash.version, confirmed: '1' }))).status, 303);
    assert.ok(readFileSync(join(project, 'docs/design.md'), 'utf8').includes('数据库索引设计'));
    const emptyTrash = await fetch(base + '/trash?vault=project');
    assert.equal(emptyTrash.status, 200);
    const emptyPage = await emptyTrash.text();
    const links = [...emptyPage.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(match => new URL(match[1].replaceAll('&amp;', '&'), base));
    assert.ok(links.some(link => link.pathname === '/' && !link.search));
    assert.ok(!links.some(link => link.pathname === '/' && link.searchParams.get('vault') === 'project'));
    assert.equal((await fetch(base + '/')).status, 200);
  } finally { await client.close(); }
});

test('HTTP downloads use only coral resource URIs and preserve original file bytes', async () => {
  const { base, root, raw } = await fixture();
  const response = await fetch(base + '/download?' + new URLSearchParams({ uri: 'coral://vault/project/docs/design.md' }));
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(raw));
  assert.match(response.headers.get('content-disposition')!, /attachment/);
  assert.ok(!JSON.stringify([...response.headers]).includes(root));
  const invalid = await fetch(base + '/download?' + new URLSearchParams({ uri: 'coral://vault/project/docs/../../secret.md' }));
  assert.equal(invalid.status, 400);
  assert.ok(!(await invalid.text()).includes(root));
});

test('preview escapes HTML and local image assets render from the same Vault', async () => {
  const { base, registry, project } = await fixture();
  const uri = 'coral://vault/project/docs/design.md';
  writeFileSync(join(project, 'docs/pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S8AAAAASUVORK5CYII=', 'base64'));
  const response = await fetch(base + '/api/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault: 'project', uri, markdown: '<script>alert(1)</script>\n\n![[pixel.png]]' }) });
  const data = await response.json();
  assert.ok(!data.html.includes('<script>'));
  assert.match(data.html, /\/asset\?uri=/);
  const asset = await fetch(base + '/asset?' + new URLSearchParams({ uri: 'coral://vault/project/docs/pixel.png' }));
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('content-type'), 'image/png');
  assert.equal(registry.scan('project').documents.length, 1);
});

test('Mermaid previews escape source and use an isolated renderer without weakening the main page CSP', async () => {
  const { base } = await fixture();
  const response = await fetch(base + '/api/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vault: 'project', markdown: '```mermaid\nflowchart LR\nA["<script>alert(1)</script>"] --> B\n```' }) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.html, /data-mermaid/);
  assert.ok(!data.html.includes('<script>'));
  assert.ok(!response.headers.get('content-security-policy')!.includes('unsafe-inline'));
  const renderer = await fetch(base + '/static/mermaid.html');
  assert.equal(renderer.status, 200);
  assert.match(renderer.headers.get('content-security-policy')!, /sandbox allow-scripts/);
  assert.ok(!renderer.headers.get('content-security-policy')!.includes('allow-same-origin'));
  assert.match(await renderer.text(), /src="\/static\/mermaid-frame.js"/);
});

test('HTML previews isolate scripts and keep the application CSP strict', async () => {
  const { base } = await fixture();
  const response = await fetch(base + '/api/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vault: 'project', markdown: '```html\n<script>parent.document.body.remove()</script>\n```' }) });
  assert.equal(response.status, 200);
  assert.match((await response.json()).html, /&lt;script&gt;/);
  assert.ok(!response.headers.get('content-security-policy')!.includes('unsafe-inline'));
  const renderer = await fetch(base + '/static/html-frame.html');
  assert.equal(renderer.status, 200);
  const policy = renderer.headers.get('content-security-policy')!;
  assert.match(policy, /sandbox allow-scripts/);
  assert.match(policy, /connect-src 'none'/);
  assert.match(policy, /frame-src 'none'/);
  assert.match(policy, /form-action 'none'/);
  assert.ok(!policy.includes('allow-same-origin') && !policy.includes('allow-top-navigation'));
  assert.match(await renderer.text(), /src="\/static\/html-frame.js"/);
});

test('MCP creation and Web editing share document data and reject a cross-origin write', async () => {
  const { base, client } = await fixture();
  const guide = await callMcp(client, 'get_writing_guide', { topic: 'languages' });
  assert.match(String(guide.markdown), /create_language_version/);
  const created = await callMcp(client, 'create_document', { vault_id: 'default', title: '中文文档', content: '# 中文文档\n\nMCP written' });
  const uri = String(created.uri);
  const page = await fetch(base + '/document?' + new URLSearchParams({ uri }));
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('MCP written'));
  const edited = await fetch(base + '/edit', params({ uri, version: String(created.version), content: 'Web written' }));
  assert.equal(edited.status, 303);
  const read = await callMcp(client, 'read_document', { uri, max_chars: 64000 });
  assert.ok(String(read.content).includes('Web written'));
  const fields = params({ uri, version: String(read.version), content: 'Cross-origin replacement' });
  const denied = await fetch(base + '/edit', { ...fields, headers: { ...fields.headers, Origin: 'https://evil.invalid' } });
  assert.equal(denied.status, 403);
  const unchanged = await callMcp(client, 'read_document', { uri, max_chars: 64000 });
  assert.equal(unchanged.version, read.version);
  assert.equal(unchanged.content, read.content);
});

test('MCP Streamable HTTP handshake, tools, resources, search, read and download', async () => {
  const { base, root, raw, project } = await fixture();
  const client = new Client({ name: 'coral-test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const listed = await client.listTools();
  const readTools = ['browse_directory', 'download_document', 'get_writing_guide', 'list_documents', 'list_todolists', 'read_todolist', 'refresh_vaults', 'list_trash', 'list_vaults', 'read_document', 'search_documents'];
  const writeTools = ['create_directory', 'create_document', 'create_language_version', 'create_vault', 'create_todolist', 'update_todolist', 'delete_directory', 'delete_document', 'delete_vault', 'move_document', 'rename_directory', 'rename_document', 'restore_trash', 'restore_vault', 'update_document'];
  assert.deepEqual(listed.tools.map(tool => tool.name).sort(), [...readTools, ...writeTools].sort());
  for (const tool of listed.tools) {
    assert.equal(tool.annotations?.readOnlyHint, readTools.includes(tool.name));
    assert.equal(tool.annotations?.destructiveHint, tool.name.startsWith('delete_') || ['update_document', 'update_todolist', 'move_document', 'rename_document', 'rename_directory'].includes(tool.name));
    assert.equal(tool.annotations?.openWorldHint, false);
    if (writeTools.includes(tool.name)) assert.equal(tool.annotations?.idempotentHint, false);
  }
  for (const name of ['update_document', 'delete_document', 'delete_directory', 'delete_vault', 'move_document', 'rename_document', 'rename_directory', 'restore_trash', 'restore_vault']) {
    assert.ok(listed.tools.find(tool => tool.name === name)!.inputSchema.required?.includes('version'));
  }
  const vaults = await toolCall(client, { name: 'list_vaults', arguments: {} });
  assert.ok(!vaults.isError);
  assert.ok(!JSON.stringify(vaults).includes(root));
  const docs = await toolCall(client, { name: 'list_documents', arguments: { vault_id: 'project', directory: 'docs' } });
  assert.ok(JSON.stringify(docs).includes('coral://vault/project/docs/design.md'));
  const searched = await toolCall(client, { name: 'search_documents', arguments: { query: '索引' } });
  assert.ok(JSON.stringify(searched).includes('coral://vault/project/docs/design.md'));
  const byPath = await callMcp(client, 'search_documents', { query: 'docs/design.md' });
  assert.equal(byPath.total, 1);
  assert.equal((byPath.results as { uri: string; path: string }[])[0].uri, 'coral://vault/project/docs/design.md');
  assert.equal((byPath.results as { path: string }[])[0].path, 'docs/design.md');
  const read = await toolCall(client, { name: 'read_document', arguments: { uri: 'coral://vault/project/docs/design.md', max_chars: 10 } });
  assert.equal(read.structuredContent?.truncated, true);
  const downloaded = await toolCall(client, { name: 'download_document', arguments: { uri: 'coral://vault/project/docs/design.md' } });
  const resource = (downloaded.content as { type: string; resource?: { blob: string; uri: string } }[]).find(item => item.type === 'resource')!.resource!;
  assert.deepEqual(Buffer.from(resource.blob, 'base64'), Buffer.from(raw));
  assert.equal(resource.uri, 'coral://vault/project/docs/design.md');
  const templates = await client.listResourceTemplates();
  assert.equal(templates.resourceTemplates[0].uriTemplate, 'coral://vault/{vault_id}/{+path}');
  const content = await client.readResource({ uri: resource.uri });
  assert.ok('text' in content.contents[0]);
  assert.equal(content.contents[0].text, raw);
  writeFileSync(join(project, 'docs/Large.md'), '文'.repeat(350000));
  await callMcp(client, 'refresh_vaults');
  const largeUri = 'coral://vault/project/docs/Large.md';
  await assert.rejects(() => client.readResource({ uri: largeUri }), /exceeds 1 MiB/);
  const chunk = await toolCall(client, { name: 'read_document', arguments: { uri: largeUri, max_chars: 10 } });
  assert.equal(chunk.structuredContent?.content, '文'.repeat(10));
  assert.equal(chunk.structuredContent?.truncated, true);
  const missing = await toolCall(client, { name: 'download_document', arguments: { uri: 'coral://vault/project/../secret.md' } });
  assert.equal(missing.isError, true);
  assert.ok(!JSON.stringify(missing).includes(root));
  assert.equal((await fetch(base + '/mcp')).status, 405);
});

test('MCP clients discover authoring instructions, complete and topic guides, and the same resource without changing documents', async () => {
  const { base, root, registry, raw } = await fixture();
  const client = new Client({ name: 'guide-reading-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const instructions = client.getInstructions()!;
  assert.match(instructions, /get_writing_guide/);
  assert.match(instructions, /coral:\/\/guide\/authoring/);
  assert.match(instructions, /html source/);
  assert.match(instructions, /Prefer fenced html/);
  assert.match(instructions, /existing Mermaid or other diagrams/);
  assert.match(instructions, /complete replacement Markdown/);
  const tools = (await client.listTools()).tools;
  for (const name of ['create_document', 'update_document']) {
    const tool = tools.find(tool => tool.name === name)!;
    assert.match(tool.description!, /get_writing_guide/);
    assert.match(tool.description!, /Prefer fenced html/);
    assert.match(tool.description!, /existing/);
    assert.match(tool.description!, /mermaid/);
    assert.match(tool.description!, /html/);
    assert.match(JSON.stringify(tool.inputSchema.properties?.content), /get_writing_guide/);
    assert.match(JSON.stringify(tool.inputSchema.properties?.content), /LaTeX/);
  }
  const guideResponse = await toolCall(client, { name: 'get_writing_guide', arguments: {} });
  const full = guideResponse.structuredContent!;
  assert.equal(full.topic, 'all');
  assert.equal(guideResponse.content[0].type, 'text');
  assert.equal((guideResponse.content[0] as { text: string }).text, full.markdown);
  assert.ok(!String(full.markdown).includes(root));
  assert.match(instructions, /get_writing_guide\(topic=math\)/);
  const topics = { workflow: '读写工作流', writing: '文档书写规范', links: '链接与附件', math: '数学公式', mermaid: 'Mermaid 图表', html: 'HTML 交互图', examples: '可复制示例' };
  for (const [topic, heading] of Object.entries(topics)) {
    const part = await callMcp(client, 'get_writing_guide', { topic });
    assert.equal(part.topic, topic);
    assert.ok(String(part.markdown).startsWith('## ' + heading));
    assert.ok(String(full.markdown).includes(String(part.markdown).trim()));
    assert.ok(String(part.markdown).length < String(full.markdown).length);
  }
  const html = await callMcp(client, 'get_writing_guide', { topic: 'html' });
  const math = await callMcp(client, 'get_writing_guide', { topic: 'math' });
  assert.match(String(math.markdown), /\\frac\{1\}\{d\}/);
  assert.match(String(math.markdown), /JSON/);
  assert.match(String(math.markdown), /text.*latex/);
  assert.ok(!String(math.markdown).includes('## Mermaid 图表'));
  assert.match(String(html.markdown), /html source/);
  assert.match(String(html.markdown), /CDN/);
  assert.match(String(html.markdown), /1600px/);
  assert.match(String(html.markdown), /默认推荐/);
  assert.ok(!String(html.markdown).includes('## 可复制示例'));
  const invalid = await toolCall(client, { name: 'get_writing_guide', arguments: { topic: '../../secret' } });
  assert.equal(invalid.isError, true);
  const resources = await client.listResources();
  const resource = resources.resources.find(item => item.uri === 'coral://guide/authoring')!;
  assert.equal(resource.mimeType, 'text/markdown');
  const fetched = await client.readResource({ uri: resource.uri });
  assert.ok('text' in fetched.contents[0]);
  assert.equal(fetched.contents[0].text, full.markdown);
  assert.equal(registry.scan('project').documents.length, 1);
  assert.equal(registry.document('coral://vault/project/docs/design.md').raw, raw);
});

test('Web and MCP list numbered files and folders in natural order across pages', async () => {
  const { base, project } = await fixture();
  const directory = join(project, 'cs336');
  mkdirSync(directory);
  const names = ['index.md', '2-note.md', '09-note.md', '10-note.md', '11-note.md', '99-note.md', '100-note.md'];
  for (const name of [...names].reverse()) writeFileSync(join(directory, name), '# ' + name);
  for (const name of ['folder100', 'folder11', 'folder10', 'folder2']) mkdirSync(join(directory, name));
  const folders = ['folder2', 'folder10', 'folder11', 'folder100'];
  const response = await fetch(base + '/?vault=project&directory=cs336');
  assert.equal(response.status, 200);
  const html = await response.text();
  const labels = [...html.matchAll(/<a class="page-link"[^>]*>(?:<[^>]+>)*([^<]+)<\/a>/g)].map(match => match[1]);
  assert.deepEqual(labels, ['index', ...folders, ...names.slice(1).map(name => name.replace(/\.md$/, ''))]);
  const indexPage = await (await fetch(base + '/document?' + new URLSearchParams({ uri: 'coral://vault/project/cs336/index.md' }))).text();
  assert.match(indexPage, /第 1 \/ 7 篇/);
  assert.doesNotMatch(indexPage, /rel="prev"/);
  assert.match(indexPage, /rel="next" href="[^"]*2-note\.md&amp;reading=start"/);
  const firstPage = await (await fetch(base + '/document?' + new URLSearchParams({ uri: 'coral://vault/project/cs336/2-note.md' }))).text();
  assert.match(firstPage, /rel="prev" href="[^"]*index\.md&amp;reading=start"/);
  const client = new Client({ name: 'natural-order-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const docs: string[] = [];
  const entries: string[] = [];
  for (let cursor = 0; cursor < names.length; cursor += 2) {
    const page = await callMcp(client, 'list_documents', { vault_id: 'project', directory: 'cs336', cursor, limit: 2 });
    docs.push(...(page.documents as { path: string }[]).map(doc => doc.path));
  }
  for (let cursor = 0; cursor < names.length + folders.length; cursor += 3) {
    const page = await callMcp(client, 'browse_directory', { vault_id: 'project', directory: 'cs336', cursor, limit: 3 });
    entries.push(...(page.entries as { uri: string }[]).map(entry => entry.uri));
  }
  assert.deepEqual(docs, names.map(name => 'cs336/' + name));
  assert.deepEqual(entries, ['index.md', ...folders, ...names.slice(1)].map(name => 'coral://vault/project/cs336/' + name));
});

test('MCP document writes preserve metadata, reject unsafe and stale edits, and recycle and restore files', async () => {
  const { base, root, project, registry } = await fixture();
  const client = new Client({ name: 'mcp-writing-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const args = { vault_id: 'project', title: 'Agent note', directory: '新建/docs', filename: 'note',
    content: '---\ntags: [draft]\ncustom:\n  score: 2\n---\n# Original\ncreatedneedle' };
  const created = await callMcp(client, 'create_document', args);
  assert.equal(created.uri, 'coral://vault/project/' + encodeURIComponent('新建') + '/docs/note.md');
  assert.ok(!JSON.stringify(created).includes(root));
  const uri = String(created.uri);
  const target = join(project, '新建/docs/note.md');
  const original = registry.document(uri);
  assert.deepEqual(original.metadata.tags, ['draft']);
  assert.deepEqual(original.metadata.custom, { score: 2 });
  assert.equal(original.metadata.title, 'Agent note');
  const collision = await callMcp(client, 'create_document', args);
  assert.notEqual(collision.uri, uri);
  assert.equal(readFileSync(target, 'utf8'), original.raw);

  for (const name of ['update_document', 'delete_document']) {
    const missingVersion = await toolCall(client, { name, arguments: { uri, ...(name === 'update_document' ? { content: 'No version' } : {}) } });
    assert.equal(missingVersion.isError, true);
    assert.match(JSON.stringify(missingVersion), /version/);
  }
  for (const [invalid, expected] of [
    [{ ...args, directory: '../outside' }, /无效的知识库相对路径/],
    [{ ...args, directory: '.hidden' }, /无效的知识库相对路径/],
    [{ ...args, vault_id: '../outside' }, /请求参数无效/],
    [{ ...args, content: '---\ntags: [\n---\nBroken YAML' }, /YAML/],
  ] as const) {
    const denied = await rejectedWrite(client, 'create_document', invalid);
    assert.match(JSON.stringify(denied), expected);
    assert.equal(denied.isError, true);
    assert.ok(!JSON.stringify(denied).includes(root));
  }
  for (const unsafeUri of ['coral://vault/project/../outside.md', target]) {
    const denied = await rejectedWrite(client, 'update_document', { uri: unsafeUri, version: created.version, content: 'Escape attempt' });
    assert.equal(denied.isError, true);
    assert.ok(!JSON.stringify(denied).includes(root));
  }
  assert.equal(readFileSync(target, 'utf8'), original.raw);

  writeFileSync(target, '# External edit\nDo not overwrite');
  for (const name of ['update_document', 'delete_document']) {
    const staleArgs = { uri, version: created.version, ...(name === 'update_document' ? { content: 'Stale edit' } : {}) };
    const stale = name === 'update_document' ? await reviewedCall(client, name, staleArgs) : await toolCall(client, { name, arguments: staleArgs });
    assert.match(JSON.stringify(stale), name === 'update_document' ? /文档已被修改，请重新打开后再保存/ : /内容已修改，请刷新后重试/);
    assert.equal(stale.isError, true);
  }
  assert.equal(readFileSync(target, 'utf8'), '# External edit\nDo not overwrite');
  await callMcp(client, 'refresh_vaults');
  const latest = await callMcp(client, 'read_document', { uri });
  const updated = await callMcp(client, 'update_document', { uri, version: latest.version,
    content: '---\ntitle: Updated\ntags: [published]\n---\n# Updated\nupdatedneedle' });
  assert.equal(updated.uri, uri);
  assert.notEqual(updated.version, latest.version);
  assert.equal(registry.document(uri).body, '# Updated\nupdatedneedle');
  assert.deepEqual(registry.document(uri).metadata.tags, ['published']);
  assert.ok(!Object.hasOwn(registry.document(uri).metadata, 'custom'));
  const backups = readdirSync(join(project, '.coral-backups'));
  assert.ok(backups.some(batch => readFileSync(join(project, '.coral-backups', batch, 'note.md'), 'utf8') === '# External edit\nDo not overwrite'));
  assert.ok((await (await fetch(base + '/document?' + new URLSearchParams({ uri }))).text()).includes('updatedneedle'));
  const found = await callMcp(client, 'search_documents', { query: 'updatedneedle' });
  assert.equal(found.total, 1);

  const malformed = await rejectedWrite(client, 'update_document', { uri, version: updated.version, content: '---\ntags: [\n---\nBroken YAML' });
  assert.equal(malformed.isError, true);
  assert.match(JSON.stringify(malformed), /YAML/);
  assert.equal(registry.document(uri).version, updated.version);
  const deleted = await callMcp(client, 'delete_document', { uri, version: updated.version });
  assert.equal(deleted.trashed, true);
  assert.throws(() => registry.document(uri));
  const trash = await callMcp(client, 'list_trash', { vault_id: 'project' });
  const entry = (trash.items as { id: string; uri: string; version: string }[]).find(item => item.uri === uri)!;
  assert.ok(entry);
  const staleRestore = await toolCall(client, { name: 'restore_trash', arguments: { vault_id: 'project', entry_id: entry.id, version: 'stale' } });
  assert.equal(staleRestore.isError, true);
  writeFileSync(target, 'Existing replacement');
  const conflict = await toolCall(client, { name: 'restore_trash', arguments: { vault_id: 'project', entry_id: entry.id, version: entry.version } });
  assert.equal(conflict.isError, true);
  assert.equal(readFileSync(target, 'utf8'), 'Existing replacement');
  rmSync(target);
  await callMcp(client, 'restore_trash', { vault_id: 'project', entry_id: entry.id, version: entry.version });
  assert.equal(registry.document(uri).version, updated.version);
});

test('MCP manages Vaults and folders with versioned recycling and preserves external source files', async () => {
  const { base, registry, project, raw, root } = await fixture();
  const client = new Client({ name: 'mcp-vault-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  cleanup.push(() => client.close());
  const created = await callMcp(client, 'create_vault', { name: ' Agent-Notes ', description: 'Agent workspace' });
  assert.equal(created.vault_id, 'agent-notes');
  assert.ok(!JSON.stringify(created).includes(root));
  const vault_id = String(created.vault_id);
  const vault = registry.vault(vault_id);
  const folder = await callMcp(client, 'create_directory', { vault_id, name: 'docs' });
  assert.equal(folder.uri, 'coral://vault/agent-notes/docs');
  await callMcp(client, 'create_directory', { vault_id, name: 'empty' });
  for (const name of ['docs', '../outside']) {
    const denied = await toolCall(client, { name: 'create_directory', arguments: { vault_id, name } });
    assert.equal(denied.isError, true);
  }
  const duplicate = await toolCall(client, { name: 'create_vault', arguments: { name: vault_id } });
  assert.equal(duplicate.isError, true);
  const first = await callMcp(client, 'browse_directory', { vault_id, limit: 1 });
  const second = await callMcp(client, 'browse_directory', { vault_id, limit: 1, cursor: first.next_cursor });
  const folders = [...first.entries as { uri: string; version: string }[], ...second.entries as { uri: string; version: string }[]];
  assert.equal(first.total, 2);
  assert.equal(first.next_cursor, 1);
  assert.equal(second.next_cursor, null);
  assert.equal(folders.length, 2);
  const oldFolder = folders.find(entry => entry.uri === folder.uri)!;
  const doc = await callMcp(client, 'create_document', { vault_id, directory: 'docs', title: 'Note', content: 'Folder contents' });
  writeFileSync(join(vault.root, 'docs', 'attachment.bin'), Buffer.from([0, 255, 42]));
  const stale = await toolCall(client, { name: 'delete_directory', arguments: { uri: folder.uri, version: oldFolder.version } });
  assert.equal(stale.isError, true);
  const current = await callMcp(client, 'browse_directory', { vault_id });
  const snapshot = (current.entries as { uri: string; version: string }[]).find(entry => entry.uri === folder.uri)!;
  const inside = await callMcp(client, 'browse_directory', { vault_id, directory: 'docs' });
  const document = (inside.entries as { uri: string; content?: string; raw?: string }[])[0];
  assert.equal(document.uri, doc.uri);
  assert.ok(!Object.hasOwn(document, 'content') && !Object.hasOwn(document, 'raw'));
  assert.ok(!JSON.stringify(current).includes(root));
  await callMcp(client, 'delete_directory', { uri: folder.uri, version: snapshot.version });
  assert.throws(() => registry.document(String(doc.uri)));
  let trash = await callMcp(client, 'list_trash', { vault_id });
  const trashedFolder = (trash.items as { id: string; kind: string; version: string }[])[0];
  assert.equal(trashedFolder.kind, 'directory');
  await callMcp(client, 'restore_trash', { vault_id, entry_id: trashedFolder.id, version: trashedFolder.version });
  assert.equal(registry.document(String(doc.uri)).body, 'Folder contents');
  assert.deepEqual(readFileSync(join(vault.root, 'docs', 'attachment.bin')), Buffer.from([0, 255, 42]));

  let listing = await callMcp(client, 'list_vaults');
  const managed = (listing.vaults as { id: string; version: string }[]).find(item => item.id === vault_id)!;
  const staleVault = await toolCall(client, { name: 'delete_vault', arguments: { vault_id, version: 'stale' } });
  assert.equal(staleVault.isError, true);
  await callMcp(client, 'delete_vault', { vault_id, version: managed.version });
  assert.throws(() => registry.vault(vault_id));
  trash = await callMcp(client, 'list_trash', { vault_id });
  const trashedVault = (trash.vaults as { id: string; version: string }[])[0];
  const staleVaultRestore = await toolCall(client, { name: 'restore_vault', arguments: { vault_id, version: 'stale' } });
  assert.equal(staleVaultRestore.isError, true);
  await callMcp(client, 'restore_vault', { vault_id, version: trashedVault.version });
  assert.equal(registry.document(String(doc.uri)).body, 'Folder contents');

  listing = await callMcp(client, 'list_vaults');
  const external = (listing.vaults as { id: string; version: string }[]).find(item => item.id === 'project')!;
  await callMcp(client, 'delete_vault', { vault_id: 'project', version: external.version });
  assert.equal(readFileSync(join(project, 'docs/design.md'), 'utf8'), raw);
  trash = await callMcp(client, 'list_trash', { vault_id: 'project' });
  const registration = (trash.vaults as { version: string; external: boolean }[])[0];
  assert.equal(registration.external, true);
  await callMcp(client, 'restore_vault', { vault_id: 'project', version: registration.version });
  assert.equal(registry.document('coral://vault/project/docs/design.md').raw, raw);
});
