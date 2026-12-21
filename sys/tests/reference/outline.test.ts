import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfig } from '../native-http.js';
import { VaultRegistry } from './src/vault.js';
import { startNativeHttp } from '../native-http.js';

test('native reading pages separate folders and article chapters without duplicating the main title', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coral-outline-'));
  const registry = new VaultRegistry(fixtureConfig({ data_dir: directory }));
  let server: Awaited<ReturnType<typeof startNativeHttp>> | undefined;
  try {
    const doc = registry.create('default', '笔记标题', '# 笔记标题\n\n## 章节 <script>\n\n### 小节\n\n普通内容。');
    const plain = registry.create('default', '短笔记', '# 短笔记\n\n没有其他章节。');
    server = await startNativeHttp(registry.config);
    const response = await fetch(server.base + '/document?' + new URLSearchParams({ uri: doc.uri }));
    const html = await response.text();
    assert.equal(response.status, 200, html);
    const sidebar = html.match(/<aside\b[^>]*aria-label="知识库导航"[^>]*>[\s\S]*?<\/aside>/)![0];
    const outline = html.match(/<aside\b[^>]*aria-label="文章导航"[^>]*>[\s\S]*?<\/aside>/)![0];
    assert.ok(!sidebar.includes('data-article-toc'));
    assert.ok(sidebar.includes('aria-label="目录树"'));
    assert.ok(outline.includes('data-article-toc'));
    assert.ok(!outline.includes('aria-label="目录树"'));
    assert.ok(html.indexOf(sidebar) < html.indexOf(outline));
    assert.ok(html.indexOf(outline) < html.indexOf('<main'));
    assert.match(outline, /\bid="chapter-drawer"/);
    assert.match(outline, /\bdata-drawer="chapters"/);
    assert.ok(outline.includes('href="#' + encodeURIComponent('章节') + '"'));
    assert.ok(outline.includes('>章节</a>'));
    assert.ok(html.includes('章节 &lt;script&gt;'));
    assert.ok(!html.includes('<script>'));
    assert.ok(!outline.includes('href="#' + encodeURIComponent('笔记标题') + '"'));
    assert.equal([...html.matchAll(/<h1\b/g)].length, 1);
    const plainResponse = await fetch(server.base + '/document?' + new URLSearchParams({ uri: plain.uri }));
    const plainHtml = await plainResponse.text();
    assert.equal(plainResponse.status, 200, plainHtml);
    assert.match(plainHtml, /<nav\b[^>]*data-article-toc[^>]*><ol><\/ol><\/nav>/);
  } finally {
    try { await server?.close(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
