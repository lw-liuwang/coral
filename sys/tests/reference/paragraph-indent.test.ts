import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfig } from '../native-http.js';
import { VaultRegistry } from './src/vault.js';
import { hasFrontmatter } from './src/content.js';
import { startNativeHttp } from '../native-http.js';

test('preview frontmatter matches saving semantics for existing and new documents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coral-indent-'));
  const config = fixtureConfig({ data_dir: root });
  const registry = new VaultRegistry(config);
  let server: Awaited<ReturnType<typeof startNativeHttp>> | undefined;
  try {
    const doc = registry.create('default', '缩进设置', '磁盘正文。', { paragraph_indent: '2em', custom: 'preserve' });
    server = await startNativeHttp(config);
    const base = server.base;
    const preview = async (markdown: string, uri?: string) => {
      const response = await fetch(base + '/api/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault: 'default', uri, markdown }) });
      const text = await response.text();
      assert.equal(response.status, 200, text);
      return JSON.parse(text).html as string;
    };
    assert.ok((await preview('省略整个属性块。', doc.uri)).includes('class="paragraph-indent"'));
    for (const source of ['---\nparagraph_indent: none\n---\n关闭。', '---\n---\n清空属性。', '---\ncustom: changed\n---\n移除缩进设置。']) {
      assert.ok(!(await preview(source, doc.uri)).includes('class="paragraph-indent"'));
    }
    const current = registry.document(doc.uri);
    assert.equal(current.version, doc.version);
    assert.equal(current.metadata.paragraph_indent, '2em');
    assert.equal(current.metadata.custom, 'preserve');
    assert.deepEqual(current.metadata, doc.metadata);
    assert.equal(current.raw, doc.raw);
    assert.equal(readFileSync(join(root, 'obsdian/default', doc.relative), 'utf8'), doc.raw);
    const enabled = '\uFEFF--- \t\r\nparagraph_indent: 2em\r\n---\r\n新建预览。';
    assert.ok(hasFrontmatter(enabled));
    assert.ok((await preview(enabled)).includes('class="paragraph-indent"'));
    assert.ok(!(await preview('English default.')).includes('class="paragraph-indent"'));
    const disabled = '\uFEFF--- \t\r\nparagraph_indent: none\r\n---\r\n关闭设置。';
    assert.ok(!(await preview(disabled, doc.uri)).includes('class="paragraph-indent"'));
    const saved = await fetch(base + '/edit', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ uri: doc.uri, version: doc.version, content: disabled }), redirect: 'manual' });
    assert.equal(saved.status, 303, await saved.text());
    const updated = registry.document(doc.uri);
    assert.equal(updated.metadata.paragraph_indent, 'none');
    assert.ok(!Object.hasOwn(updated.metadata, 'custom'));
    const now = new Date();
    const savedDate = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    const savedSource = '---\nparagraph_indent: none\nupdated: ' + savedDate + '\n---\n关闭设置。';
    assert.deepEqual(updated.metadata, { paragraph_indent: 'none', updated: savedDate });
    assert.equal(updated.raw, savedSource);
    assert.equal(readFileSync(join(root, 'obsdian/default', updated.relative), 'utf8'), savedSource);
    assert.ok(!(await preview(disabled, doc.uri)).includes('class="paragraph-indent"'));
  } finally {
    try { await server?.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});
