import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixtureConfig } from '../native-http.js';
import { resourceUri } from './src/content.js';
import { publicDocument, VaultRegistry } from './src/vault.js';
import { startNativeHttp, type NativeSearchResults } from '../native-http.js';

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coral-search-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const config = fixtureConfig({ data_dir: join(root, 'data'), vaults: { project: { path: project } }, search: { results_per_page: 2 } });
  const registry = new VaultRegistry(config);
  const client = new Client({ name: 'coral-search-integration', version: '1.0.0' });
  let server: Awaited<ReturnType<typeof startNativeHttp>> | undefined;
  t.after(async () => {
    try { await client.close(); }
    finally {
      try { await server?.close(); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
  server = await startNativeHttp(config);
  const { base } = server;
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp')));
  const write = (relative: string, raw: string) => {
    mkdirSync(dirname(join(project, relative)), { recursive: true });
    writeFileSync(join(project, relative), raw);
    return resourceUri('project', relative);
  };
  const apiSearch = async (query: string, limit = 20, cursor = 0) => {
    const response = await fetch(base + '/api/search?' + new URLSearchParams({ q: query, vault: 'project', limit: String(limit), cursor: String(cursor) }));
    assert.equal(response.status, 200);
    return await response.json() as NativeSearchResults;
  };
  const mcpSearch = async (query: string, limit = 20, cursor = 0) => {
    const result = await client.callTool({ name: 'search_documents', arguments: { query, vault_id: 'project', limit, cursor } });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.ok(result.structuredContent);
    return result.structuredContent;
  };
  const searchHtml = async (query: string, cursor = 0) => {
    const response = await fetch(base + '/search?' + new URLSearchParams({ q: query, vault: 'project', cursor: String(cursor) }));
    assert.equal(response.status, 200);
    return response.text();
  };
  const refresh = async () => {
    const result = await client.callTool({ name: 'refresh_vaults', arguments: {} });
    assert.ok(!result.isError, JSON.stringify(result));
  };
  const expectedSearch = (hits: { uri: string; snippet: string; start_line: number }[]) => {
    const notes = registry.notes('project');
    return {
      results: hits.map(hit => {
        const document = notes.find(document => document.uri === hit.uri);
        assert.ok(document, hit.uri);
        return { ...publicDocument(document), snippet: hit.snippet, start_line: hit.start_line };
      }),
      total: hits.length, next_cursor: null, unavailable_vaults: [], skipped_documents: 0,
    };
  };
  return { write, apiSearch, mcpSearch, searchHtml, refresh, expectedSearch };
}

const resultUris = (html: string) => [...html.matchAll(/class="result-item"[^>]*data-document-uri="([^"]+)"/g)].map(match => match[1]);

test('Web, API and MCP rank exact titles and paths before body repetition using all query groups', async t => {
  const { write, apiSearch, mcpSearch, searchHtml, refresh, expectedSearch } = await fixture(t);
  const title = write('title.md', '---\ntitle: Layer Norm\n---\nPrecise reference.');
  const path = write('course/Layer/Norm.md', '---\ntitle: Normalization reference\n---\nPath match.');
  const repeated = write('repeated.md', '---\ntitle: Body reference\n---\n' + 'Layer Norm '.repeat(200));
  const separated = write('separated.md', 'Layer comes first.\n\nAn explanation separates the terms.\n\nNorm comes later.');
  const splitColumns = write('split.md', '---\ntitle: Layer\n---\nNorm is explained here.');
  write('partial.md', 'Only Layer is present.');
  await refresh();
  const query = 'Layer Norm';
  const expected = expectedSearch([
    { uri: title, snippet: 'Precise reference.', start_line: 4 },
    { uri: path, snippet: 'Path match.', start_line: 4 },
    { uri: repeated, snippet: 'Layer Norm '.repeat(32) + 'Layer No', start_line: 4 },
    { uri: separated, snippet: 'Layer comes first.\n\nAn explanation separates the terms.\n\nNorm comes later.', start_line: 1 },
    { uri: splitColumns, snippet: 'Norm is explained here.', start_line: 4 },
  ]);
  assert.deepEqual(await apiSearch(query), expected);
  assert.deepEqual(await mcpSearch(query), expected);
  assert.deepEqual(resultUris(await searchHtml(query)), [title, path]);
  assert.deepEqual(resultUris(await searchHtml(query, 2)), [repeated, separated]);
  const page = { ...expected, results: expected.results.slice(2, 4), next_cursor: 4 };
  assert.deepEqual(await apiSearch(query, 2, 2), page);
  assert.deepEqual(await mcpSearch(query, 2, 2), page);
});

test('Markdown-separated Chinese hits produce relevant snippets, original line numbers and escaped highlights', async t => {
  const { write, apiSearch, mcpSearch, searchHtml, refresh, expectedSearch } = await fixture(t);
  const body = '# Introduction\r\n' + 'Background without matching words.\r\n'.repeat(80)
    + '## Details\r\n<img src=x onerror=alert(1)> 数**据**库索引，优化会减少开销。\r\n';
  const raw = '\uFEFF---\r\ntitle: Storage reference\r\n---\r\n' + body;
  const uri = write('中文 课程/storage.md', raw);
  await refresh();
  const query = '数据库 优化';
  const found = expectedSearch([{ uri, snippet: '.\r\nBackground without matching words.\r\n## Details\r\n<img src=x onerror=alert(1)> 数**据**库索引，优化会减少开销。\r\n', start_line: 83 }]);
  assert.deepEqual(await apiSearch(query), found);
  assert.deepEqual(await mcpSearch(query), found);
  const html = await searchHtml(query);
  assert.match(html, /<mark>数\*\*据\*\*库<\/mark>/);
  assert.match(html, /<mark>优化<\/mark>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.deepEqual(await apiSearch('数据库优化'), expectedSearch([]));
  assert.deepEqual(await mcpSearch('数据库优化'), expectedSearch([]));
});

test('real filenames, spaced directories and Latin accents stay searchable across Web and MCP', async t => {
  const { write, apiSearch, mcpSearch, searchHtml, refresh, expectedSearch } = await fixture(t);
  const uri = write('中文 课程/JAX Transfer/Buffer Transfer.md', '---\ntitle: 不同的属性标题\n---\nCafé reference.');
  await refresh();
  for (const query of ['Buffer Transfer', '中文 课程', 'JAX Transfer', 'cafe']) {
    const found = expectedSearch([{ uri, snippet: 'Café reference.', start_line: 4 }]);
    assert.deepEqual(await apiSearch(query), found);
    assert.deepEqual(await mcpSearch(query), found);
    assert.deepEqual(resultUris(await searchHtml(query)), [uri]);
  }
  assert.match(await searchHtml('cafe'), /<mark>Café<\/mark>/);
});
