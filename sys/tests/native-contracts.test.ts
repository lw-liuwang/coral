import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createConfig } from './reference/src/config.js';
import { reviewedWrite } from './mcp-ci.js';
import { startNativeHttp } from './native-http.js';

test('native Rust preserves MCP schemas, resource bytes, search entries and versioned Web edits', async () => {
  const oracle = JSON.parse(readFileSync(new URL('./oracles/native-parity.json', import.meta.url), 'utf8'));
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => [key, canonical(entry)]));
    return value;
  };
  const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
  const root = mkdtempSync(join(tmpdir(), 'coral-native-contracts-'));
  let rust: Awaited<ReturnType<typeof startNativeHttp>> | undefined;
  const client = new Client({ name: 'parity-rust', version: '1' });
  try {
    mkdirSync(join(root, 'obsdian/default/docs/assets'), { recursive: true });
    for (const [name, content] of Object.entries({ 'index.md': '# Start\n\n[[docs/note]]', 'docs/note.md': '\uFEFF---\r\ntitle: KV Cache 容量与带宽\r\n---\r\n# Note\r\n\r\nKV 带宽\r\n![pixel](assets/pixel.png)\r\n', 'docs/11.md': '# Eleven', 'docs/100.md': '# Hundred' })) writeFileSync(join(root, 'obsdian/default', name), content);
    writeFileSync(join(root, 'obsdian/default/docs/assets/pixel.png'), Buffer.from([1, 2, 3]));
    for (const [name, expected] of Object.entries(oracle.fixture_sha256)) assert.equal(digest(readFileSync(join(root, 'obsdian/default', name))), expected, name);
    rust = await startNativeHttp(createConfig({ data_dir: root }));
    await client.connect(new StreamableHTTPClientTransport(new URL(rust.base + '/mcp')));
    const tools = await client.listTools();
    const refreshVaults = tools.tools.find(tool => tool.name === 'refresh_vaults');
    assert.ok(refreshVaults);
    assert.deepEqual(refreshVaults.inputSchema, {
      type: 'object', properties: {}, additionalProperties: false,
      $schema: 'http://json-schema.org/draft-07/schema#',
    });
    assert.equal(refreshVaults.annotations?.readOnlyHint, true);
    assert.equal(refreshVaults.annotations?.destructiveHint, false);
    const createVault = tools.tools.find(tool => tool.name === 'create_vault')!;
    assert.deepEqual(createVault.inputSchema.properties?.display_name, {
      type: 'string', minLength: 1, maxLength: 200,
      description: 'Optional human-readable Vault name, including Chinese. Does not change the stable ID or directory derived from name.',
    });
    delete createVault.inputSchema.properties!.display_name;
    const documentWrites = ['create_document', 'create_language_version', 'update_document'];
    const todoTools = ['list_todolists', 'read_todolist', 'create_todolist', 'update_todolist'];
    assert.deepEqual(tools.tools.filter(tool => todoTools.includes(tool.name)).map(tool => tool.name).sort(), [...todoTools].sort());
    for (const name of documentWrites) {
      const tool = tools.tools.find(tool => tool.name === name)!;
      assert.ok(tool?.inputSchema.properties?.ci_review);
      assert.ok(tool?.inputSchema.properties?.ci_mode);
    }
    const common = tools.tools.filter(tool => ![...todoTools, 'refresh_vaults'].includes(tool.name)).map(tool => {
      const inputSchema = structuredClone(tool.inputSchema);
      if (documentWrites.includes(tool.name)) {
        delete inputSchema.properties!.ci_review;
        delete inputSchema.properties!.ci_mode;
        delete inputSchema.definitions;
        delete (inputSchema.properties!.content as { description?: string }).description;
      }
      if (tool.name === 'get_writing_guide') delete (inputSchema.properties!.topic as { description?: string }).description;
      return { name: tool.name, description: [...documentWrites, 'get_writing_guide'].includes(tool.name) ? undefined : tool.description, inputSchema };
    });
    assert.equal(common.length, Object.keys(oracle.common_tools_sha256).length);
    assert.deepEqual(Object.fromEntries(common.map(tool => [tool.name, digest(JSON.stringify(canonical(tool)))])), oracle.common_tools_sha256);
    const call = async (name: string, args: Record<string, unknown>) => { const result = await client.callTool({ name, arguments: args }); assert.ok(!result.isError, JSON.stringify(result)); return result.structuredContent as Record<string, unknown>; };
    const uri = 'coral://vault/default/docs/note.md';
    const read = await call('read_document', { uri });
    for (const [key, expected] of Object.entries(oracle.read)) assert.deepEqual(read[key], expected, key);
    assert.deepEqual(await client.readResource({ uri }), oracle.resource);
    for (const expected of oracle.searches) {
      const found = await call('search_documents', { query: expected.query });
      const selected = (found.results as { uri: string; snippet: string; start_line: number }[]).map(item => ({ uri: item.uri, snippet: item.snippet, start_line: item.start_line }));
      assert.deepEqual(selected, expected.results, expected.query);
    }
    const download = await fetch(rust.base + '/download?' + new URLSearchParams({ uri }));
    assert.equal(download.status, oracle.download.status);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(oracle.download.base64, 'base64'));
    const edited = await fetch(rust.base + '/edit', { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({ uri, content: '# Updated\n\nShared write', version: String(read.version) }) });
    assert.equal(edited.status, oracle.edit_status);
    const stale = await reviewedWrite(client, 'update_document', { uri, content: 'stale', version: read.version });
    assert.deepEqual(stale, oracle.stale);
    const current = await call('read_document', { uri });
    assert.match(String(current.content), /Shared write/);
  } finally {
    try { await client.close(); }
    finally {
      try { await rust?.close(); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
  }
});

test('native HTTP rejects duplicate and overflowing pagination parameters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coral-numeric-query-'));
  const server = await startNativeHttp(createConfig({ data_dir: root }));
  try {
    for (const path of [
      '/api/documents?cursor=0&cursor=1',
      '/api/documents?limit=1&limit=2',
      '/api/search?q=note&cursor=0&cursor=0',
      '/api/document?offset=0&offset=1',
      '/api/document?max_chars=1&max_chars=2',
      '/search?q=note&cursor=18446744073709551615',
      '/api/documents?cursor=-1',
    ]) assert.equal((await fetch(server.base + path)).status, 400, path);
    assert.equal((await fetch(server.base + '/api/documents?limit=1')).status, 200);
    try {
      assert.equal((await fetch(server.base + '/', { headers: { 'X-Padding': 'x'.repeat(70 * 1024) } })).status, 431);
    } catch (error) {
      assert.ok(['UND_ERR_SOCKET', 'ECONNRESET'].includes((error as Error & { cause?: { code?: string } }).cause?.code ?? ''), String(error));
    }
    assert.equal((await fetch(server.base + '/')).status, 200);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('native executable serves MCP over stdio without Node at runtime', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coral-native-stdio-'));
  const config = join(root, 'config.yaml'); writeFileSync(config, JSON.stringify({ data_dir: root }));
  const client = new Client({ name: 'stdio-rust', version: '1' });
  const transport = new StdioClientTransport({ command: resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral'), args: ['--config', config, '--stdio'], env: { ...process.env as Record<string, string>, CORAL_DATA_DIR: root }, stderr: 'pipe' });
  try {
    await client.connect(transport);
    const response = await reviewedWrite(client, 'create_document', { vault_id: 'default', title: 'Stdio', content: 'Native process' });
    assert.ok(!response.isError, JSON.stringify(response));
    const uri = String((response.structuredContent as Record<string, unknown>).uri);
    const resource = await client.readResource({ uri });
    assert.ok('text' in resource.contents[0] && resource.contents[0].text.includes('Native process'));
  } finally { await client.close(); rmSync(root, { recursive: true, force: true }); }
});
