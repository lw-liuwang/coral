import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { resolve } from 'node:path';
import type { publicDocument } from './reference/src/vault.js';

export interface Config {
  server: { host: string; port: number };
  data_dir: string;
  vaults: Record<string, { name?: string; description: string; path: string }>;
  search: { results_per_page: number };
}

export function fixtureConfig(input: {
  data_dir: string;
  vaults?: Record<string, { name?: string; path: string }>;
  search?: Config['search'];
}): Config {
  return {
    server: { host: '127.0.0.1', port: 8300 },
    data_dir: input.data_dir,
    vaults: Object.fromEntries(Object.entries(input.vaults ?? {}).map(([id, vault]) => [id, { description: '', ...vault }])),
    search: input.search ?? { results_per_page: 20 },
  };
}

export interface NativeSearchResults {
  results: (ReturnType<typeof publicDocument> & { snippet: string; start_line: number })[];
  total: number;
  next_cursor: number | null;
  unavailable_vaults: string[];
  skipped_documents: number;
}

export async function startNativeHttp(config: Config) {
  mkdirSync(config.data_dir, { recursive: true });
  const filename = resolve(config.data_dir, 'config.yaml');
  writeFileSync(filename, JSON.stringify(config));
  const binary = resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CORAL_')));
  const child = spawn(binary, ['--config', filename, '--listen', '127.0.0.1:0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let processError: Error | undefined;
  child.stdout.on('data', data => { stdout += data.toString(); });
  child.stderr.on('data', data => { stderr += data.toString(); });
  child.on('error', error => { processError = error; });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const details = () => `Command: ${binary} --config ${filename} --listen 127.0.0.1:0\nExit: ${child.exitCode}, signal: ${child.signalCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`;
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 10000);
    try {
      const status = await closed;
      if (timedOut || processError || (status.code !== 0 && status.signal !== 'SIGTERM')) {
        throw new Error(`Native HTTP process did not close cleanly: ${processError ?? (timedOut ? 'shutdown timeout' : 'unexpected exit')}\n${details()}`);
      }
    } finally {
      clearTimeout(timer);
    }
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    const base = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Native HTTP startup timed out')), 15000);
      child.once('error', reject);
      child.once('close', (code, signal) => reject(new Error(`Native HTTP exited before startup: ${code}, signal: ${signal}`)));
      child.stdout.on('data', () => {
        const match = /^coral: (http:\/\/127\.0\.0\.1:\d+)\r?$/m.exec(stdout);
        if (match) resolve(match[1]);
      });
    });
    const searchFresh = async (query: string, vault = '', limit = 20, cursor = 0) => {
      const url = base + '/api/search?' + new URLSearchParams({ q: query, vault, limit: String(limit), cursor: String(cursor) });
      const body = await new Promise<string>((resolve, reject) => {
        get(url, { headers: { 'sec-fetch-mode': 'navigate', 'cache-control': 'no-cache' } }, response => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { body += chunk; });
          response.on('error', reject);
          response.on('end', () => {
            if (response.statusCode === 200) resolve(body);
            else reject(new Error(`Native search failed: ${response.statusCode}\n${body}`));
          });
        }).on('error', reject);
      });
      return JSON.parse(body) as NativeSearchResults;
    };
    return { base, close, searchFresh };
  } catch (error) {
    let cleanup = '';
    try { await close(); }
    catch (failure) { cleanup = `\nCleanup: ${failure}`; }
    throw new Error(`Cannot start native HTTP process: ${error}${cleanup}\n${details()}`);
  } finally {
    clearTimeout(timer);
  }
}
