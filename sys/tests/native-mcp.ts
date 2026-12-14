import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Config } from './reference/src/config.js';
import { startNativeHttp } from './native-http.js';
import { reviewedWrite } from './mcp-ci.js';

export interface NativeRelocation {
  uri: string;
  path: string;
  name: string;
  kind: string;
  version: string;
  note_version?: string;
  operation_id?: string;
  updated_documents?: { uri: string; version: string }[];
  unresolved_links?: { uri: string; target: string; reason: string }[];
}

export async function startNativeMcp(config: Config) {
  const server = await startNativeHttp(config);
  const client = new Client({ name: 'native-relocation-test', version: '1' });
  const close = async () => {
    try { await client.close(); }
    finally { await server.close(); }
  };
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(server.base + '/mcp')));
  } catch (error) {
    await close();
    throw error;
  }
  const toolResult = <T>(response: Awaited<ReturnType<Client['callTool']>>) => {
    if (response.isError) throw new Error(JSON.stringify(response));
    assert.ok(response.structuredContent, JSON.stringify(response));
    return response.structuredContent as T;
  };
  const call = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) => toolResult<T>(await client.callTool({ name, arguments: args }));
  const write = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>) => toolResult<T>(await reviewedWrite(client, name, args));
  const relocate = (name: 'move_document' | 'rename_document' | 'rename_directory', args: Record<string, unknown>) => call<NativeRelocation>(name, args);
  const folder = async (vault: string, directory: string, name: string) => {
    await call('refresh_vaults');
    const result = await call<{ entries: { uri: string; version: string; name: string; kind: string }[] }>('browse_directory', { vault_id: vault, directory });
    const entry = result.entries.find(entry => entry.kind === 'directory' && entry.name === name);
    assert.ok(entry, JSON.stringify(result));
    return entry;
  };
  return { ...server, close, call, write, relocate, folder };
}
