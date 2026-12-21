import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfig } from '../native-http.js';
import { resourceUri } from './src/content.js';
import { VaultRegistry } from './src/vault.js';
import { startNativeMcp } from '../native-mcp.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'coral-relocation-'));
  const root = join(folder, 'notes');
  mkdirSync(join(root, 'docs/assets'), { recursive: true });
  mkdirSync(join(root, 'archive'));
  const registry = new VaultRegistry(fixtureConfig({ data_dir: join(folder, 'data'), vaults: { notes: { path: root } } }));
  let server: ReturnType<typeof startNativeMcp> | undefined;
  const native = () => server ??= startNativeMcp(registry.config);
  const relocate: Awaited<ReturnType<typeof startNativeMcp>>['relocate'] = async (name, args) => (await native()).relocate(name, args);
  const readFolder: Awaited<ReturnType<typeof startNativeMcp>>['folder'] = async (...args) => (await native()).folder(...args);
  cleanup.push(async () => {
    try { await (await server)?.close(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const write = (path: string, raw: string | Buffer) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), raw);
  };
  const uri = (path: string) => resourceUri('notes', path);
  return { root, registry, write, uri, relocate, readFolder };
}

test('default native relocation retains original bytes and omits maintenance fields', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  const raw = '\uFEFF---\r\ntitle: Original\r\n---\r\n![image](assets/pixel.png)\r\n';
  write('docs/note.md', raw);
  write('docs/assets/pixel.png', Buffer.from([1, 2, 3]));
  write('source.md', '[note](docs/note.md)');
  const doc = registry.document(uri('docs/note.md'));
  const moved = await relocate('move_document', { uri: doc.uri, directory: 'archive', version: doc.version });
  assert.equal(moved.version, doc.version);
  assert.equal(registry.document(moved.uri).raw, raw);
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[note](docs/note.md)');
  assert.equal(Object.hasOwn(moved, 'operation_id'), false);
  const renamed = await relocate('rename_document', { uri: moved.uri, name: 'new.md', version: moved.version });
  assert.equal(renamed.version, doc.version);
  assert.equal(readFileSync(join(root, 'archive/new.md'), 'utf8'), raw);
  assert.equal(Object.hasOwn(renamed, 'updated_documents'), false);
});

test('moving with link maintenance fixes references and images while preserving other source bytes', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  const raw = '\uFEFF---\r\ntitle: "Keep formatting"\r\ncustom: [ a, b ]\r\n---\r\n# Heading\r\n![image](assets/pixel.png)\r\n![[assets/pixel.png|480]]\r\n[other](../other.md#part)\r\n';
  write('docs/note.md', raw);
  write('docs/assets/pixel.png', Buffer.from([1, 2, 3]));
  write('other.md', '# Other');
  const source = '\uFEFF---\r\nreference: "docs/note.md"\r\n---\r\n[inline](docs/note.md#heading "Title")\r\n[ref][n]\r\n\r\n[n]: <docs/note.md#heading> "Title"\r\n\r\n[[docs/note|Label]]\r\n[Coral](coral://vault/notes/docs/note.md#heading)\r\n`[code](docs/note.md)`\r\n```md\r\n[code](docs/note.md)\r\n```\r\n<div>[HTML](docs/note.md)</div>\r\n\r\n[[missing]]\r\n';
  write('source.md', source);
  const doc = registry.document(uri('docs/note.md'));
  const result = await relocate('move_document', { uri: doc.uri, directory: 'archive', version: doc.version, update_links: true });
  assert.equal(readFileSync(join(root, 'archive/note.md'), 'utf8'), raw.replaceAll('assets/pixel.png', '../docs/assets/pixel.png'));
  const expected = source.replace('[inline](docs/note.md#', '[inline](archive/note.md#')
    .replace('[n]: <docs/note.md#', '[n]: <archive/note.md#').replace('[[docs/note|', '[[archive/note|')
    .replace('(coral://vault/notes/docs/note.md#', '(coral://vault/notes/archive/note.md#');
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), expected);
  assert.deepEqual(result.updated_documents?.map(doc => doc.uri).sort(), [uri('archive/note.md'), uri('source.md')].sort());
  assert.ok(result.unresolved_links?.some(link => link.uri === uri('source.md') && link.target === 'missing'));
  assert.equal(result.version, registry.document(result.uri).version);
  assert.equal(registry.document(result.uri).raw, raw.replaceAll('assets/pixel.png', '../docs/assets/pixel.png'));
});

test('rename preserves Wiki target identity when a short name becomes ambiguous', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  write('docs/old.md', '---\naliases: [stable]\n---\n# Original');
  write('archive/new.md', '# Existing');
  write('source.md', '[[old]] [[old#part|Shown]] [[stable]] [relative](docs/old.md)');
  const doc = registry.document(uri('docs/old.md'));
  const result = await relocate('rename_document', { uri: doc.uri, name: 'new.md', version: doc.version, update_links: true });
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[[docs/new]] [[docs/new#part|Shown]] [[stable]] [relative](docs/new.md)');
  assert.deepEqual(result.updated_documents?.map(doc => doc.uri), [uri('source.md')]);
  assert.equal(readFileSync(join(root, 'archive/new.md'), 'utf8'), '# Existing');
});

test('folder rename fixes incoming and outgoing paths without rewriting unchanged descendants', async () => {
  const { root, write, uri, relocate, readFolder } = fixture();
  write('docs/note.md', '[outside](../other.md) ![inside](assets/pixel.png)');
  write('docs/assets/pixel.png', Buffer.from([4, 5, 6]));
  write('other.md', '# Other');
  write('source.md', '[note](docs/note.md) ![image](docs/assets/pixel.png) ![[docs/assets/pixel.png|300]] [folder](coral://vault/notes/docs)');
  const entry = await readFolder('notes', '', 'docs');
  const result = await relocate('rename_directory', { uri: entry.uri, name: 'renamed', version: entry.version, update_links: true });
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[note](renamed/note.md) ![image](renamed/assets/pixel.png) ![[renamed/assets/pixel.png|300]] [folder](coral://vault/notes/renamed)');
  assert.equal(readFileSync(join(root, 'renamed/note.md'), 'utf8'), '[outside](../other.md) ![inside](assets/pixel.png)');
  assert.deepEqual(readFileSync(join(root, 'renamed/assets/pixel.png')), Buffer.from([4, 5, 6]));
  assert.deepEqual(result.updated_documents?.map(doc => doc.uri), [uri('source.md')]);
});

test('source-aware rewriting handles nested image labels, reference images and escaped anchors', async () => {
  const { root, write, relocate, readFolder } = fixture();
  write('docs/note.md', '# Note');
  write('docs/assets/pixel.png', Buffer.from([1]));
  const source = '# References\r\n\r\n[![Alt](docs/assets/pixel.png)](docs/note.md#part\\!)\r\n\r\n> [quoted](docs/note.md)\r\n\r\n- [list](docs/note.md)\r\n\r\n![ref][image]\r\n\r\n[image]: docs/assets/pixel.png "Image"\r\n\r\n<em><em>nested</em>[inline HTML](docs/note.md)</em>\r\n\r\n    [indented code](docs/note.md)\r\n';
  write('source.md', source);
  const entry = await readFolder('notes', '', 'docs');
  await relocate('rename_directory', { uri: entry.uri, name: 'new docs', version: entry.version, update_links: true });
  const expected = source.replaceAll('docs/assets/pixel.png', 'new%20docs/assets/pixel.png')
    .replace('](docs/note.md#', '](new%20docs/note.md#').replace('[quoted](docs/note.md)', '[quoted](new%20docs/note.md)')
    .replace('[list](docs/note.md)', '[list](new%20docs/note.md)');
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), expected);
});

test('renaming an unchanged file cannot silently retarget a previously unique short Wiki link', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  write('docs/old.md', '# Original');
  write('archive/new.md', '# Other');
  write('source.md', '[[old]] [[new]] [[missing]]');
  const doc = registry.document(uri('docs/old.md'));
  const result = await relocate('rename_document', { uri: doc.uri, name: 'new.md', version: doc.version, update_links: true });
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[[docs/new]] [[archive/new]] [[missing]]');
  assert.ok(result.unresolved_links?.some(link => link.target === 'missing'));
});

test('special-name renames keep Wiki, relative Markdown and both image forms bound to their original targets', async () => {
  const { root, registry, write, uri, relocate, readFolder } = fixture();
  write('docs/day.md', '# Day');
  write('docs/assets/pixel.png', Buffer.from([8, 9]));
  write('source.md', '[[docs/day#part|显示文字]] [day](docs/day.md#part)\n\n![[docs/assets/pixel.png|300]] ![pixel](docs/assets/pixel.png)');
  const day = registry.document(uri('docs/day.md'));
  const renamed = await relocate('rename_document', { uri: day.uri, name: '每日 #100%[x].md', version: day.version, update_links: true });
  assert.equal(renamed.uri, 'coral://vault/notes/docs/%E6%AF%8F%E6%97%A5%20%23100%25%5Bx%5D.md');
  assert.equal(readFileSync(join(root, 'docs/每日 #100%[x].md'), 'utf8'), '# Day');
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[[docs/每日 %23100%25%5Bx%5D#part|显示文字]] [day](docs/%E6%AF%8F%E6%97%A5%20%23100%25%5Bx%5D.md#part)\n\n![[docs/assets/pixel.png|300]] ![pixel](docs/assets/pixel.png)');
  const folder = await readFolder('notes', '', 'docs');
  await relocate('rename_directory', { uri: folder.uri, name: '资料 #50%[a]', version: folder.version, update_links: true });
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[[资料 %2350%25%5Ba%5D/每日 %23100%25%5Bx%5D#part|显示文字]] [day](%E8%B5%84%E6%96%99%20%2350%25%5Ba%5D/%E6%AF%8F%E6%97%A5%20%23100%25%5Bx%5D.md#part)\n\n![[资料 %2350%25%5Ba%5D/assets/pixel.png|300]] ![pixel](%E8%B5%84%E6%96%99%20%2350%25%5Ba%5D/assets/pixel.png)');
  assert.equal(readFileSync(join(root, '资料 #50%[a]/每日 #100%[x].md'), 'utf8'), '# Day');
  assert.deepEqual(readFileSync(join(root, '资料 #50%[a]/assets/pixel.png')), Buffer.from([8, 9]));
});

test('a resolvable affected reference whose source span cannot be located refuses before moving', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  write('docs/note.md', '# Note');
  const source = '> [note][n]\n>\n> [n]:\n>   docs/note.md\n';
  write('source.md', source);
  const doc = registry.document(uri('docs/note.md'));
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: 'archive', version: doc.version, update_links: true }), /无法准确定位受影响的链接/);
  assert.ok(existsSync(join(root, 'docs/note.md')));
  assert.ok(!existsSync(join(root, 'archive/note.md')));
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), source);
});

test('Markdown Coral autolinks keep their destination after relocation', async () => {
  const { registry, write, uri, relocate } = fixture();
  write('docs/note.md', '# Note');
  write('source.md', '<coral://vault/notes/docs/note.md>');
  const doc = registry.document(uri('docs/note.md'));
  await relocate('move_document', { uri: doc.uri, directory: 'archive', version: doc.version, update_links: true });
  assert.equal(registry.document(uri('source.md')).body, '<coral://vault/notes/archive/note.md>');
});

test('an encoded Wiki destination colliding with a literal filename refuses maintenance before mutation', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  write('docs/day.md', '# Day');
  write('docs/name%23part.md', '# Literal encoded name');
  write('source.md', '[[docs/day]]');
  const day = registry.document(uri('docs/day.md'));
  await assert.rejects(() => relocate('rename_document', { uri: day.uri, name: 'name#part.md', version: day.version, update_links: true }), /无法明确保持 Wiki 链接目标/);
  assert.ok(existsSync(join(root, 'docs/day.md')));
  assert.ok(!existsSync(join(root, 'docs/name#part.md')));
  assert.equal(readFileSync(join(root, 'source.md'), 'utf8'), '[[docs/day]]');
});

test('no-op native maintenance preserves the URI and version', async () => {
  const { registry, write, uri, relocate } = fixture();
  write('docs/note.md', '# Note');
  const doc = registry.document(uri('docs/note.md'));
  const result = await relocate('move_document', { uri: doc.uri, directory: 'docs', version: doc.version, update_links: true });
  assert.equal(result.uri, doc.uri);
  assert.equal(result.version, doc.version);
  assert.deepEqual(result.updated_documents, []);
});

test('an incomplete scan refuses maintenance before moving or changing any document', async () => {
  const { root, registry, write, uri, relocate } = fixture();
  write('docs/note.md', '# Note');
  write('broken.md', '---\ntags: [\n---\n[bad](docs/note.md)');
  const doc = registry.document(uri('docs/note.md'));
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: 'archive', version: doc.version, update_links: true }), /无法完整读取/);
  assert.ok(existsSync(join(root, 'docs/note.md')));
  assert.ok(!existsSync(join(root, 'archive/note.md')));
});
