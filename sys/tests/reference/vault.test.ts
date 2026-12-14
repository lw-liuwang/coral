import { afterEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfig } from './src/config.js';
import { AppError, headings, parseMarkdown, parseUri, resourceUri, serialize } from './src/content.js';
import { MAX_FILE_BYTES, VaultRegistry } from './src/vault.js';
import { startNativeMcp } from '../native-mcp.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
const trashIds = (root: string) => existsSync(join(root, '.trash')) ? readdirSync(join(root, '.trash')).sort() : [];
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'coral-ts-'));
  const project = join(directory, 'project');
  mkdirSync(join(project, 'docs'), { recursive: true });
  const config = createConfig({ data_dir: join(directory, 'data'), vaults: { project: { name: 'Project', path: project } } });
  const registry = new VaultRegistry(config);
  let server: ReturnType<typeof startNativeMcp> | undefined;
  const native = () => server ??= startNativeMcp(config);
  const update = async (uri: string, content: string, version: string) => {
    await (await native()).write('update_document', { uri, content, version });
    return registry.document(uri);
  };
  const relocate: Awaited<ReturnType<typeof startNativeMcp>>['relocate'] = async (name, args) => (await native()).relocate(name, args);
  const readFolder: Awaited<ReturnType<typeof startNativeMcp>>['folder'] = async (...args) => (await native()).folder(...args);
  const search = async (query: string, vault = '', limit = 20, cursor = 0) => (await native()).searchFresh(query, vault, limit, cursor);
  cleanup.push(async () => {
    try { await (await server)?.close(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  return { directory, registry, project, search, native, update, relocate, readFolder, root: join(config.data_dir, 'obsdian', 'default') };
}

function createDirectoryLinkFixture(target: string, path: string) {
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
}

function createFileSymlinkFixture(context: TestContext, target: string, path: string): boolean {
  try { symlinkSync(target, path, 'file'); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'ENOSYS') throw error;
    context.skip(`File symbolic links are unavailable in this environment (${code})`);
    return false;
  }
}

test('moving notes preserves bytes, updates search and refuses unsafe destinations and collisions', async () => {
  const { registry, project, search, relocate } = fixture();
  const raw = Buffer.from('\uFEFF---\r\ntitle: 日报\r\ncustom: [a, b]\r\n---\r\nmove-search-needle\r\n');
  writeFileSync(join(project, 'docs/日报 #6%.md'), raw);
  mkdirSync(join(project, '归档/2026-11'), { recursive: true });
  const doc = registry.scan('project').documents[0];
  assert.equal((await search('move-search-needle', 'project')).results[0].uri, doc.uri);
  assert.deepEqual(new Set(registry.listDirectories('project')), new Set(['', 'docs', '归档', '归档/2026-11']));
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: '归档/2026-11', version: '' }), /请求参数无效/);
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: '归档/2026-11', version: 'stale' }), /内容已修改/);
  for (const directory of ['../outside', '/absolute', 'docs/../outside', 'docs\\outside', '.obsidian']) {
    await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: directory, version: doc.version }));
  }
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: 'missing', version: doc.version }));
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: 'docs/日报 #6%.md', version: doc.version }), /文件夹/);
  assert.equal((await relocate('move_document', { uri: doc.uri, directory: 'docs', version: doc.version })).uri, doc.uri);
  writeFileSync(join(project, '归档/2026-11/日报 #6%.md'), 'existing content');
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: '归档/2026-11', version: doc.version }), /同名/);
  assert.equal(readFileSync(join(project, '归档/2026-11/日报 #6%.md'), 'utf8'), 'existing content');
  rmSync(join(project, '归档/2026-11/日报 #6%.md'));
  createDirectoryLinkFixture(join(project, '归档'), join(project, 'linked'));
  await assert.rejects(() => relocate('move_document', { uri: doc.uri, directory: 'linked', version: doc.version }), /符号链接/);
  assert.ok(!registry.listDirectories('project').includes('linked'));
  const moved = await relocate('move_document', { uri: doc.uri, directory: '归档/2026-11', version: doc.version });
  assert.equal(moved.path, '归档/2026-11/日报 #6%.md');
  assert.equal(moved.version, doc.version);
  assert.deepEqual(registry.download(moved.uri).bytes, raw);
  assert.ok(!existsSync(join(project, doc.relative)));
  assert.throws(() => registry.document(doc.uri), AppError);
  assert.equal((await search('move-search-needle', 'project')).results[0].uri, moved.uri);
  const root = await relocate('move_document', { uri: moved.uri, directory: '', version: moved.version });
  assert.equal(root.path, '日报 #6%.md');
  assert.deepEqual(registry.download(root.uri).bytes, raw);
});

test('renaming documents preserves original bytes and rejects stale edits and collisions', async () => {
  const { registry, project, search, relocate } = fixture();
  const raw = Buffer.from('\uFEFF---\r\ntitle: Original title\r\ncustom: [a, b]\r\n---\r\n# rename-search-needle\r\n');
  writeFileSync(join(project, 'docs/old.md'), raw);
  const old = registry.document('coral://vault/project/docs/old.md');
  assert.equal((await search('rename-search-needle', 'project')).results[0].uri, old.uri);
  writeFileSync(join(project, 'docs/occupied.md'), 'Keep this');
  await assert.rejects(() => relocate('rename_document', { uri: old.uri, name: 'OCCUPIED.md', version: old.version }), /同名/);
  await assert.rejects(() => relocate('rename_document', { uri: old.uri, name: 'new.md', version: '' }), /请求参数无效/);
  await assert.rejects(() => relocate('rename_document', { uri: old.uri, name: 'new.md', version: 'stale' }), /已修改/);
  await assert.rejects(() => relocate('rename_document', { uri: old.uri, name: 'new.txt', version: old.version }), /扩展名/);
  const renamed = await relocate('rename_document', { uri: old.uri, name: '新名字 #100%.markdown', version: old.version });
  assert.equal(renamed.path, 'docs/新名字 #100%.markdown');
  assert.equal(renamed.version, old.version);
  assert.deepEqual(registry.download(renamed.uri).bytes, raw);
  assert.equal(registry.document(renamed.uri).title, 'Original title');
  assert.ok(!existsSync(join(project, 'docs/old.md')));
  assert.equal(readFileSync(join(project, 'docs/occupied.md'), 'utf8'), 'Keep this');
  assert.equal((await search('rename-search-needle', 'project')).results[0].uri, renamed.uri);
  assert.equal((await relocate('rename_document', { uri: renamed.uri, name: renamed.name, version: renamed.version })).uri, renamed.uri);
  const upper = await relocate('rename_document', { uri: renamed.uri, name: '新名字 #100%.MARKDOWN', version: renamed.version });
  assert.deepEqual(registry.download(upper.uri).bytes, raw);
});

test('renaming folders preserves nested notes, attachments, hidden files and empty directories', async () => {
  const { registry, project, search, relocate, readFolder } = fixture();
  mkdirSync(join(project, 'docs/nested/empty'), { recursive: true });
  writeFileSync(join(project, 'docs/nested/note.md'), '# folder-search-needle');
  writeFileSync(join(project, 'docs/nested/asset.bin'), Buffer.from([0, 255, 7]));
  writeFileSync(join(project, 'docs/.settings'), 'Hidden content');
  const old = await readFolder('project', '', 'docs');
  assert.equal((await search('folder-search-needle', 'project')).results[0].uri, resourceUri('project', 'docs/nested/note.md'));
  writeFileSync(join(project, 'docs/late.md'), 'Concurrent addition');
  await assert.rejects(() => relocate('rename_directory', { uri: old.uri, name: '新目录', version: old.version }), /已修改/);
  const version = (await readFolder('project', '', 'docs')).version;
  mkdirSync(join(project, 'occupied'));
  await assert.rejects(() => relocate('rename_directory', { uri: old.uri, name: 'occupied', version: version }), /同名/);
  const renamed = await relocate('rename_directory', { uri: old.uri, name: '新目录', version: version });
  assert.ok(!existsSync(join(project, 'docs')));
  assert.equal(registry.browse('project').directories.find(folder => folder.name === '新目录')!.uri, renamed.uri);
  assert.equal(readFileSync(join(project, '新目录/.settings'), 'utf8'), 'Hidden content');
  assert.ok(lstatSync(join(project, '新目录/nested/empty')).isDirectory());
  assert.deepEqual(readFileSync(join(project, '新目录/nested/asset.bin')), Buffer.from([0, 255, 7]));
  assert.equal((await search('folder-search-needle', 'project')).results[0].uri, resourceUri('project', '新目录/nested/note.md'));
  for (const name of ['../escape', 'a/b', '.hidden', 'trailing.', 'CON', 'NUL.txt', 'com1', 'bad:name']) {
    await assert.rejects(() => relocate('rename_directory', { uri: renamed.uri, name: name, version: renamed.version }));
  }
  await assert.rejects(() => relocate('rename_directory', { uri: 'coral://vault/project/', name: 'root', version: renamed.version }));
});

test('renaming a folder cannot relocate a registered knowledge base', async () => {
  const { registry, project, directory } = fixture();
  const nested = join(project, 'docs/embedded');
  mkdirSync(nested);
  const other = new VaultRegistry(createConfig({ data_dir: join(directory, 'other'), vaults: {
    project: { path: project }, embedded: { path: nested },
  } }));
  const nativeOther = await startNativeMcp(other.config);
  cleanup.push(() => nativeOther.close());
  const entry = await nativeOther.folder('project', '', 'docs');
  await assert.rejects(() => nativeOther.relocate('rename_directory', { uri: entry.uri, name: 'new', version: entry.version }), /包含其他知识库/);
  assert.ok(existsSync(nested));
  assert.ok(registry.browse('project').directories.some(folder => folder.name === 'docs'));
});

test('configuration defaults and validation', () => {
  assert.equal(createConfig().server.port, 8300);
  assert.throws(() => createConfig({ vaults: { default: { path: '/tmp' } } }));
  assert.throws(() => createConfig({ vaults: { '../escape': { path: '/tmp' } } }));
  assert.throws(() => createConfig({ search: { results_per_page: 0 } }));
  assert.throws(() => createConfig({ vaults: { x: { path: 2 } } }));
});

test('scans reuse unchanged documents and refresh search after external edits and removal', async () => {
  const { registry, project, search } = fixture();
  writeFileSync(join(project, 'docs/a.md'), '# A\n[[b]]');
  writeFileSync(join(project, 'docs/b.md'), '# B\nOriginal');
  let refreshes = 0;
  const refresh = registry.refreshVaults.bind(registry);
  registry.refreshVaults = () => { refreshes++; refresh(); };
  const first = registry.scan('project');
  assert.equal(refreshes, 1);
  const second = registry.scan('project');
  assert.equal(first, second);
  refreshes = 0;
  assert.equal(registry.listVaults().vaults.find(v => v.id === 'project')!.document_count, 2);
  assert.equal(refreshes, 1);
  assert.equal((await search('Original', 'project')).total, 1);
  writeFileSync(join(project, 'docs/a.md'), '# A\nNo outgoing link');
  writeFileSync(join(project, 'docs/b.md'), '# B\nReplaced');
  const changed = registry.scan('project');
  assert.notEqual(changed, first);
  assert.equal((await search('Original', 'project')).total, 0);
  assert.equal((await search('Replaced', 'project')).total, 1);
  rmSync(join(project, 'docs/b.md'));
  assert.equal((await search('Replaced', 'project')).total, 0);
});

test('creation and native deletion preserve vault and parent Git indexes', async () => {
  const { registry, root, directory, native } = fixture();
  const systemGit = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  systemGit('init', '-q');
  writeFileSync(join(directory, 'system.ts'), 'User staged code');
  systemGit('add', 'system.ts');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(root, 'unrelated.md'), 'User staged work');
  git('add', 'unrelated.md');
  const index = readFileSync(join(root, '.git/index'));
  const head = readFileSync(join(root, '.git/HEAD'));
  registry.create('default', 'First', 'One');
  const doc = registry.create('default', 'Second', 'Two');
  assert.deepEqual(readFileSync(join(root, '.git/index')), index);
  assert.deepEqual(readFileSync(join(root, '.git/HEAD')), head);
  await (await native()).call('delete_document', { uri: doc.uri, version: doc.version });
  assert.deepEqual(readFileSync(join(root, '.git/index')), index);
  assert.deepEqual(readFileSync(join(root, '.git/HEAD')), head);
  assert.equal(systemGit('diff', '--cached', '--name-only'), 'system.ts');
  assert.equal(existsSync(join(root, '.gitignore')), false);
});

test('empty folders support nested parents and reject collisions, traversal and symlinks', async () => {
  const { registry, project, directory, native } = fixture();
  const { base } = await native();
  const createDirectory = (directory: string, name: string) => fetch(base + '/directories/new', {
    method: 'POST', headers: { Accept: 'application/json' }, redirect: 'manual',
    body: new URLSearchParams({ vault: 'project', directory, name }),
  });
  assert.equal((await createDirectory('docs', '  设计资料  ')).status, 303);
  assert.deepEqual(readdirSync(join(project, 'docs/设计资料')), []);
  assert.ok(registry.browse('project', 'docs').directories.some(folder => folder.name === '设计资料'));
  assert.equal((await createDirectory('docs', '设计资料')).status, 409);
  writeFileSync(join(project, 'docs/existing.md'), 'keep');
  assert.equal((await createDirectory('docs', 'existing.md')).status, 409);
  for (const name of ['', ' ', '.', '..', '.obsidian', '../outside', 'a/b', 'a\\b', 'bad\u0000', 'a'.repeat(256)]) {
    assert.equal((await createDirectory('docs', name)).status, 400);
  }
  createDirectoryLinkFixture(directory, join(project, 'linked'));
  assert.equal((await createDirectory('linked', 'outside')).status, 400);
  assert.equal((await createDirectory('../outside', 'child')).status, 400);
  assert.equal((await createDirectory('missing', 'child')).status, 404);
  assert.equal(readFileSync(join(project, 'docs/existing.md'), 'utf8'), 'keep');
});

test('manually removed managed Vaults disappear from the catalog and search, including default after restart', async () => {
  const { registry, root, search, native } = fixture();
  const { base, call } = await native();
  const created = await fetch(base + '/vaults/new', { method: 'POST', body: new URLSearchParams({ name: 'manual' }), redirect: 'manual' });
  assert.equal(created.status, 303);
  const managed = registry.vault('manual');
  registry.create('default', 'Default note', 'removedneedle');
  registry.create(managed.id, 'Managed note', 'removedneedle');
  assert.equal((await search('removedneedle')).total, 2);

  rmSync(root, { recursive: true });
  rmSync(managed.root, { recursive: true });
  assert.deepEqual(registry.listVaults().vaults.map(vault => vault.id), ['project']);
  assert.equal((await search('removedneedle')).total, 0);
  assert.deepEqual((await search('removedneedle')).unavailable_vaults, []);
  assert.throws(() => registry.vault('default'), /知识库不存在/);
  assert.throws(() => registry.vault(managed.id), /知识库不存在/);
  assert.deepEqual((await call<{ vaults: unknown[] }>('list_trash')).vaults, []);
  for (const id of ['default', managed.id]) assert.ok(!existsSync(join(registry.config.data_dir, '.coral/vault-trash', id, 'state.json')));

  const restarted = new VaultRegistry(registry.config);
  assert.ok(!existsSync(root));
  assert.deepEqual(restarted.listVaults().vaults.map(vault => vault.id), ['project']);
  mkdirSync(root);
  writeFileSync(join(root, 'restored.md'), 'restoredneedle');
  assert.equal(registry.listVaults().vaults.find(vault => vault.id === 'default')?.document_count, 1);
  assert.equal((await search('restoredneedle')).total, 1);
});

test('Obsidian folders are discovered without Coral metadata and migrated IDs remain stable', () => {
  const { registry } = fixture();
  const root = join(registry.config.data_dir, 'obsdian', 'kernel');
  mkdirSync(join(root, '.obsidian'), { recursive: true });
  writeFileSync(join(root, 'notes.md'), 'Core knowledge');
  assert.equal(registry.vault('kernel').root, root);
  assert.equal(registry.scan('kernel').documents[0].body, 'Core knowledge');
  writeFileSync(join(root, '.coral-vault.json'), JSON.stringify({ id: 'old-uuid', name: 'Old title', description: 'Migrated' }));
  registry.refreshVaults();
  assert.ok(!registry.vaults.has('kernel'));
  assert.equal(registry.vault('old-uuid').name, 'kernel');
  assert.equal(registry.scan('old-uuid').documents[0].uri, 'coral://vault/old-uuid/notes.md');
});

test('frontmatter preserves custom properties, quoted values and empty bodies', () => {
  const metadata = { title: 'A "quoted" title', aliases: ['别名', 'Alias'], custom: { nested: [1, true, '2026-10-15'] } };
  assert.deepEqual(parseMarkdown(serialize(metadata, '')).metadata, metadata);
  assert.equal(parseMarkdown('plain\ntext').body, 'plain\ntext');
  assert.deepEqual(parseMarkdown('---\n---\nBody'), { metadata: {}, body: 'Body' });
  assert.deepEqual(parseMarkdown('\uFEFF---\r\ntitle: 中文\r\n---\r\nBody'), { metadata: { title: '中文' }, body: 'Body' });
  assert.throws(() => parseMarkdown('---\ntitle: [\n---\nBody'), AppError);
  assert.throws(() => parseMarkdown('---\n- list\n---\nBody'), AppError);
});

test('index and log are ordinary Markdown documents in every Vault', async () => {
  const { registry, root, project, search } = fixture();
  for (const [id, directory] of [['default', root], ['project', project]]) {
    writeFileSync(join(directory, 'index.md'), 'Knowledge index');
    writeFileSync(join(directory, 'log.md'), 'Research log');
    assert.deepEqual(registry.listDocuments(id).documents.map(doc => doc.path), ['index.md', 'log.md']);
    assert.equal((await search('Research log', id)).total, 1);
  }
});

test('natural filename ordering keeps numbered documents, folders and pagination in sequence', () => {
  const { registry, project } = fixture();
  const directory = join(project, 'cs336');
  mkdirSync(directory);
  const names = ['index.md', '00-intro.md', '01-note.md', '1-note.md', '2-note.md', '09-note.md', '10-note.md', '11-note.md', '99-note.md', '100-note.md', '101-note.md'];
  for (const [i, name] of [...names].reverse().entries()) writeFileSync(join(directory, name), `---\ntitle: Title ${i}\n---\nContent`);
  for (const name of ['chapter100', 'chapter11', 'chapter10', 'chapter2']) {
    mkdirSync(join(directory, name));
    writeFileSync(join(directory, name, 'note.md'), name);
  }
  const folderNames = ['chapter2', 'chapter10', 'chapter11', 'chapter100'];
  const browsed = registry.browse('project', 'cs336');
  assert.deepEqual(browsed.documents.map(doc => doc.relative), names.map(name => 'cs336/' + name));
  assert.deepEqual(browsed.directories.map(folder => folder.name), folderNames);
  const expected = [...names.map(name => 'cs336/' + name), ...folderNames.map(name => 'cs336/' + name + '/note.md')];
  const paths: string[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page = registry.listDocuments('project', 'cs336', cursor, 3);
    paths.push(...page.documents.map(doc => doc.path));
    cursor = page.next_cursor;
  }
  assert.deepEqual(paths, expected);
  assert.equal(new Set(paths).size, expected.length);
  assert.deepEqual(registry.scan('project').documents.map(doc => doc.relative), expected);
  writeFileSync(join(directory, '12-note.md'), 'Added after caching');
  const refreshed = registry.browse('project', 'cs336').documents.map(doc => doc.relative);
  assert.equal(refreshed.indexOf('cs336/12-note.md'), refreshed.indexOf('cs336/11-note.md') + 1);
});

test('index documents lead each directory regardless of case, extension or title', () => {
  const { registry, project } = fixture();
  writeFileSync(join(project, 'INDEX.MARKDOWN'), '---\ntitle: ZZZ\n---\nRoot index');
  writeFileSync(join(project, '00-start.md'), 'First numbered note');
  writeFileSync(join(project, 'docs/Index.MD'), 'Nested index');
  writeFileSync(join(project, 'docs/01-start.md'), 'Nested numbered note');
  mkdirSync(join(project, 'index.md'));
  assert.deepEqual(registry.scan('project').documents.map(doc => doc.relative), [
    'INDEX.MARKDOWN', '00-start.md', 'docs/Index.MD', 'docs/01-start.md',
  ]);
  assert.equal(registry.browse('project').documents[0].relative, 'INDEX.MARKDOWN');
  assert.equal(registry.browse('project', 'docs').documents[0].relative, 'docs/Index.MD');
  assert.deepEqual(registry.browse('project').directories.map(folder => folder.name), ['docs', 'index.md']);
});

test('resource URIs round-trip Unicode, spaces, percent signs and punctuation', () => {
  const uri = resourceUri('project', 'docs/中文 #?% note.md');
  assert.deepEqual(parseUri(uri), { vaultId: 'project', relative: 'docs/中文 #?% note.md' });
  for (const invalid of ['file:///etc/passwd', 'coral://other/project/a.md', 'coral://vault/project/../secret.md',
    'coral://vault/project/docs/%2e%2e/secret.md', 'coral://vault/project/%2Fetc/a.md',
    'coral://vault/project/.obsidian/a.md', 'coral://vault/project/a.md?x=y', 'coral://vault/project/a.md#h',
    'coral://vault/project/a%00.md', 'coral://vault/project/%ZZ.md', 'coral://vault/project/docs\\secret.md']) assert.throws(() => parseUri(invalid), AppError);
});

test('one Vault per knowledge base, no local paths in catalog and list responses', () => {
  const { registry, project, directory } = fixture();
  writeFileSync(join(project, 'docs/design.md'), '# Design\n设计内容');
  const catalog = registry.listVaults();
  assert.equal(catalog.vaults.find(v => v.id === 'project')?.document_count, 1);
  assert.equal(catalog.vaults.find(v => v.id === 'project')?.uri, 'coral://vault/project/');
  const listed = registry.listDocuments('project', 'docs', 0, 1);
  assert.equal(listed.documents[0].uri, 'coral://vault/project/docs/design.md');
  assert.ok(!JSON.stringify({ catalog, listed }).includes(directory));
  assert.throws(() => registry.listDocuments('unknown'), AppError);
});

test('Obsidian root and arbitrary nested notes, pagination and filename collisions', () => {
  const { registry, root } = fixture();
  writeFileSync(join(root, 'Root Note.md'), '# Root');
  mkdirSync(join(root, 'A'));
  mkdirSync(join(root, 'B'));
  writeFileSync(join(root, 'A/Same.md'), 'A');
  writeFileSync(join(root, 'B/Same.md'), 'B');
  assert.equal(registry.listDocuments('default', '', 0, 2).next_cursor, 2);
  assert.equal(registry.listDocuments('default', 'A').documents.length, 1);
  assert.equal(registry.document('coral://vault/default/A/Same.md').raw, 'A');
  const one = registry.create('default', 'My Note', 'One');
  const two = registry.create('default', 'My Note', 'Two');
  assert.equal(one.relative, 'My Note.md');
  assert.equal(two.relative, 'My Note-2.md');
  assert.equal(one.metadata.type, undefined);
  for (const folder of ['notes', 'concepts', 'entities', 'sources']) assert.ok(!existsSync(join(root, folder)));
  assert.equal(registry.document(one.uri).body, 'One');
  assert.ok(!existsSync(join(root, '../journal')));
  assert.ok(!existsSync(join(root, '../jobs')));
});

test('saving preserves file location, YAML custom fields and detects Obsidian edits', async () => {
  const { registry, project, native, update } = fixture();
  const filename = join(project, 'docs/design.md');
  const metadata = { title: '设计', aliases: ['D'], custom: { value: 42 } };
  writeFileSync(filename, serialize(metadata, 'Original'));
  const doc = registry.document('coral://vault/project/docs/design.md');
  await update(doc.uri, serialize(metadata, 'Updated'), doc.version);
  const updated = registry.document(doc.uri);
  assert.equal(updated.relative, 'docs/design.md');
  assert.deepEqual(updated.metadata.custom, { value: 42 });
  assert.deepEqual(updated.metadata.aliases, ['D']);
  assert.equal(updated.body, 'Updated');
  await assert.rejects(() => update(doc.uri, 'Lost update', doc.version), /修改/);
  writeFileSync(filename, '# External edit');
  await assert.rejects(async () => (await native()).call('delete_document', { uri: doc.uri, version: updated.version }), /修改/);
  await assert.rejects(async () => (await native()).call('update_document', { uri: doc.uri, content: '---\nbroken: [\n---', version: registry.document(doc.uri).version }), /YAML 属性格式无效/);
  assert.equal(readFileSync(filename, 'utf8'), '# External edit');
});

test('custom properties can be removed intentionally by editing frontmatter', async () => {
  const { registry, update } = fixture();
  const doc = registry.create('default', 'Properties', '', { custom: 'remove me' });
  const updated = await update(doc.uri, '---\ntitle: Properties\n---\nBody', doc.version);
  assert.equal(updated.metadata.custom, undefined);
});

test('Chinese and English full-text search follows external additions, edits and deletions', async () => {
  const { project, search } = fixture();
  const filename = join(project, 'docs/design.md');
  writeFileSync(filename, '# Design\n' + 'x'.repeat(1000) + '\n数据库索引优化\nTransformer attention');
  assert.equal((await search('数据库')).results.length, 1);
  assert.match((await search('优化')).results[0].snippet, /优化/);
  assert.equal((await search('TRANSFORMER')).results.length, 1);
  assert.equal((await search('量子纠缠')).total, 0);
  writeFileSync(filename, '外部修改');
  assert.equal((await search('外部修改', 'project')).total, 1);
  assert.equal((await search('优化')).total, 0);
  rmSync(filename);
  assert.equal((await search('外部修改')).total, 0);
});

test('search finds filenames and directory paths when titles differ and follows moves and removals', async () => {
  const { registry, project, search, relocate } = fixture();
  mkdirSync(join(project, '课程资料/JAX transfer'), { recursive: true });
  mkdirSync(join(project, '归档'), { recursive: true });
  const path = '课程资料/JAX transfer/94-layernorm-rmsnorm.md';
  writeFileSync(join(project, path), '---\ntitle: 归一化机制\n---\n# 归一化机制\n\n正文内容。');
  const doc = registry.document(resourceUri('project', path));
  for (const query of ['94-layernorm-rmsnorm.md', 'LAYERNORM', '课程资料', 'JAX transfer', '课程资料/JAX transfer']) {
    assert.equal((await search(query, 'project')).results[0]?.uri, doc.uri, query);
  }
  const moved = await relocate('move_document', { uri: doc.uri, directory: '归档', version: doc.version });
  assert.equal((await search('JAX transfer', 'project')).total, 0);
  assert.equal((await search('归档/94-layernorm-rmsnorm.md')).results[0]?.uri, moved.uri);
  const renamed = await relocate('rename_document', { uri: moved.uri, name: 'final-report.md', version: moved.version });
  assert.equal((await search('94-layernorm-rmsnorm.md')).total, 0);
  assert.equal((await search('final-report.md')).results[0]?.uri, renamed.uri);
  rmSync(join(project, renamed.path));
  assert.equal((await search('final-report.md')).total, 0);
});

test('search and reads support pagination, heading slices, and version consistency', async () => {
  const { registry, project, search } = fixture();
  const raw = '# Intro\nHello\n## Details\n' + 'Long text 🪸 '.repeat(100) + '\n# End\nBye';
  writeFileSync(join(project, 'docs/design.md'), raw);
  writeFileSync(join(project, 'docs/second.md'), 'Hello');
  assert.equal((await search('Hello', 'project', 1)).next_cursor, 1);
  const uri = 'coral://vault/project/docs/design.md';
  let chunk = registry.readDocument(uri, { maxChars: 17 });
  let content = chunk.content;
  while (chunk.next_offset !== null) {
    chunk = registry.readDocument(uri, { offset: chunk.next_offset, maxChars: 17, version: chunk.version });
    content += chunk.content;
  }
  assert.equal(content, raw);
  const section = registry.readDocument(uri, { heading: 'Intro', maxChars: 64000 });
  assert.match(section.content, /## Details/);
  assert.ok(!section.content.includes('# End'));
  const version = section.version;
  writeFileSync(join(project, 'docs/design.md'), '# Changed');
  assert.throws(() => registry.readDocument(uri, { version }), /修改/);
  assert.throws(() => registry.readDocument(uri, { offset: 99999 }), AppError);
  assert.throws(() => registry.readDocument(uri, { heading: 'Missing' }), AppError);
});

test('downloads preserve exact original bytes including BOM and CRLF', () => {
  const { registry, project } = fixture();
  const bytes = Buffer.from('\uFEFF---\r\ntitle: 中文\r\n---\r\n# Original\r\n');
  writeFileSync(join(project, 'docs/design.md'), bytes);
  assert.deepEqual(registry.download('coral://vault/project/docs/design.md').bytes, bytes);
  assert.equal(registry.download('coral://vault/project/docs/design.md').metadata.size_bytes, bytes.length);
});

test('hidden files, symlinks, outside paths and oversized documents are rejected', async context => {
  await context.test('rejects hidden files, directory links, traversal and oversized documents', () => {
    const { registry, project, directory } = fixture();
    mkdirSync(join(project, '.obsidian'));
    writeFileSync(join(project, '.obsidian/secret.md'), 'Hidden');
    writeFileSync(join(directory, 'outside.md'), 'Outside');
    createDirectoryLinkFixture(directory, join(project, 'linked-folder'));
    for (const relative of ['linked-folder/outside.md', '.obsidian/secret.md', '../outside.md']) {
      assert.throws(() => registry.download('coral://vault/project/' + relative), AppError);
    }
    writeFileSync(join(project, 'large.md'), Buffer.alloc(MAX_FILE_BYTES + 1));
    assert.throws(() => registry.download('coral://vault/project/large.md'), /16 MiB/);
    assert.equal(registry.scan('project').documents.length, 0);
    assert.equal(registry.scan('project').skipped, 1);
  });
  await context.test('rejects file symbolic links and excludes them from scans', child => {
    const { registry, project, directory } = fixture();
    writeFileSync(join(directory, 'outside.md'), 'Outside');
    if (!createFileSymlinkFixture(child, join(directory, 'outside.md'), join(project, 'linked.md'))) return;
    assert.throws(() => registry.download('coral://vault/project/linked.md'), AppError);
    assert.equal(registry.scan('project').documents.length, 0);
    assert.equal(registry.scan('project').skipped, 0);
    assert.equal(readFileSync(join(directory, 'outside.md'), 'utf8'), 'Outside');
  });
});

test('unavailable Vaults are explicit and do not break searches across available Vaults', async () => {
  const { registry, project, search } = fixture();
  registry.create('default', 'Available', 'findme');
  rmSync(project, { recursive: true });
  assert.equal(registry.listVaults().vaults.find(v => v.id === 'project')?.available, false);
  assert.equal((await search('findme')).results.length, 1);
  assert.deepEqual((await search('findme')).unavailable_vaults, ['coral://vault/project/']);
});

test('creation and deletion keep Markdown files authoritative without Git', async () => {
  const { registry, root, native } = fixture();
  const doc = registry.create('default', 'Note', 'Content');
  assert.ok(existsSync(join(root, doc.relative)));
  assert.equal(existsSync(join(root, '.git')), false);
  assert.equal(existsSync(join(root, '.gitignore')), false);
  await (await native()).call('delete_document', { uri: doc.uri, version: doc.version });
  assert.throws(() => registry.document(doc.uri), AppError);
  assert.equal(existsSync(join(root, '.git')), false);
});

test('deleting documents and folders moves exact bytes and attachments to a local trash', async context => {
  await context.test('preserves Markdown bytes, attachments, hidden files and empty directories', async () => {
    const { registry, root, search, native, readFolder } = fixture();
    const standalone = registry.create('default', '单独文档', '保留字节');
    await (await native()).call('delete_document', { uri: standalone.uri, version: standalone.version });
    const docBatch = readdirSync(join(root, '.trash'))[0];
    assert.equal(readFileSync(join(root, '.trash', docBatch, standalone.relative), 'utf8'), standalone.raw);
    const doc = registry.create('default', '设计', '内容', {}, undefined, '项目/nested');
    writeFileSync(join(root, '项目/image.png'), Buffer.from([0, 1, 255]));
    writeFileSync(join(root, '项目/.hidden'), 'hidden');
    mkdirSync(join(root, '项目/empty'));
    const snapshot = registry.browse('default').directories.find(folder => folder.name === '项目')!;
    assert.equal(snapshot.file_count, 3);
    assert.equal((await search('内容')).results[0].uri, doc.uri);
    const folder = await readFolder('default', '', '项目');
    await (await native()).call('delete_directory', { uri: folder.uri, version: folder.version });
    assert.ok(!existsSync(join(root, '项目')));
    const batch = readdirSync(join(root, '.trash')).find(batch => existsSync(join(root, '.trash', batch, '项目')))!;
    assert.equal(readFileSync(join(root, '.trash', batch, doc.relative), 'utf8'), doc.raw);
    assert.deepEqual(readFileSync(join(root, '.trash', batch, '项目/image.png')), Buffer.from([0, 1, 255]));
    assert.equal(readFileSync(join(root, '.trash', batch, '项目/.hidden'), 'utf8'), 'hidden');
    assert.ok(existsSync(join(root, '.trash', batch, '项目/empty')));
    assert.equal((await search('内容')).total, 0);
    assert.ok(!registry.browse('default').directories.some(folder => folder.name === '.trash'));
    mkdirSync(join(root, 'empty'));
    const empty = await readFolder('default', '', 'empty');
    await (await native()).call('delete_directory', { uri: empty.uri, version: empty.version });
    assert.ok(!existsSync(join(root, 'empty')));
  });
  await context.test('recycles file symbolic links without modifying their outside targets', async child => {
    const { registry, root, directory, native, readFolder } = fixture();
    mkdirSync(join(root, 'linked-files'));
    writeFileSync(join(directory, 'outside.md'), 'outside');
    if (!createFileSymlinkFixture(child, join(directory, 'outside.md'), join(root, 'linked-files/link.md'))) return;
    const snapshot = registry.browse('default').directories.find(folder => folder.name === 'linked-files')!;
    assert.equal(snapshot.file_count, 1);
    const folder = await readFolder('default', '', 'linked-files');
    await (await native()).call('delete_directory', { uri: folder.uri, version: folder.version });
    assert.ok(!existsSync(join(root, 'linked-files')));
    assert.equal(readFileSync(join(directory, 'outside.md'), 'utf8'), 'outside');
    const batch = readdirSync(join(root, '.trash')).find(batch => existsSync(join(root, '.trash', batch, 'linked-files')))!;
    assert.ok(lstatSync(join(root, '.trash', batch, 'linked-files/link.md')).isSymbolicLink());
  });
});

test('folder deletion detects external changes and refuses roots, traversal and symlinks', async () => {
  const { registry, root, directory, project, native, readFolder } = fixture();
  const doc = registry.create('default', 'Old', 'old', {}, undefined, 'folder');
  const snapshot = await readFolder('default', '', 'folder');
  const service = await native();
  const removeDirectory = (base: string, uri: string, version: string) => fetch(base + '/delete-directory', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ uri, version, confirmed: '1' }), redirect: 'manual',
  });
  writeFileSync(join(root, doc.relative), 'Changed by Obsidian');
  const stale = await removeDirectory(service.base, resourceUri('default', 'folder'), snapshot.version);
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /修改/);
  assert.equal((await removeDirectory(service.base, resourceUri('default', 'folder'), '')).status, 409);
  for (const path of ['', '../escape', '.obsidian', '.trash', 'folder/..']) {
    assert.equal((await removeDirectory(service.base, resourceUri('default', path), 'version')).status, 400);
  }
  createDirectoryLinkFixture(project, join(root, 'linked'));
  assert.equal((await removeDirectory(service.base, resourceUri('default', 'linked'), 'version')).status, 400);
  const alias = new VaultRegistry(createConfig({ data_dir: registry.config.data_dir, vaults: { nested: { path: join(root, 'folder') } } }));
  const aliasNative = await startNativeMcp(alias.config);
  cleanup.push(() => aliasNative.close());
  const folder = await aliasNative.folder('default', '', 'folder');
  const nested = await removeDirectory(aliasNative.base, folder.uri, folder.version);
  assert.equal(nested.status, 400);
  assert.match(await nested.text(), /知识库/);
  createDirectoryLinkFixture(directory, join(root, '.trash'));
  const current = registry.document(doc.uri);
  await assert.rejects(() => service.call('delete_document', { uri: doc.uri, version: current.version }), /回收站/);
  assert.ok(existsSync(join(root, doc.relative)));
  assert.equal(readFileSync(join(root, doc.relative), 'utf8'), 'Changed by Obsidian');
});

test('trash restores original files and directories, rejects conflicts, and permanently purges entries', async () => {
  const { registry, root, native, readFolder } = fixture();
  const service = await native();
  const listTrash = () => service.call<{ items: { id: string; path: string; kind: string; version: string }[] }>('list_trash');
  const doc = registry.create('default', 'Recover', 'Original', { tags: ['保留'] }, undefined, 'docs');
  await service.call('delete_document', { uri: doc.uri, version: doc.version });
  const listing = await listTrash();
  let item = listing.items[0];
  assert.deepEqual(trashIds(root), [item.id]);
  const originalBatch = join(root, '.trash', item.id);
  const originalRecord = readFileSync(join(originalBatch, '.coral-trash.json'));
  assert.equal(JSON.parse(originalRecord.toString()).path, 'docs/Recover.md');
  assert.equal(JSON.parse(originalRecord.toString()).kind, 'file');
  assert.equal(readFileSync(join(originalBatch, 'docs/Recover.md'), 'utf8'), doc.raw);
  assert.equal(item.path, 'docs/Recover.md');
  assert.ok(!JSON.stringify(listing).includes(root));
  registry.create('default', 'Recover', 'New content', {}, undefined, 'docs');
  await assert.rejects(() => service.call('restore_trash', { vault_id: 'default', entry_id: item.id, version: item.version }), /同名/);
  assert.deepEqual(readFileSync(join(originalBatch, '.coral-trash.json')), originalRecord);
  assert.equal(readFileSync(join(originalBatch, 'docs/Recover.md'), 'utf8'), doc.raw);
  const conflict = registry.document(doc.uri);
  await service.call('delete_document', { uri: conflict.uri, version: conflict.version });
  await service.call('restore_trash', { vault_id: 'default', entry_id: item.id, version: item.version });
  assert.equal(registry.document(doc.uri).raw, doc.raw);
  assert.ok(!existsSync(originalBatch));
  item = (await listTrash()).items[0];
  assert.deepEqual(trashIds(root), [item.id]);
  const conflictBatch = join(root, '.trash', item.id);
  const conflictRecord = readFileSync(join(conflictBatch, '.coral-trash.json'));
  assert.equal(readFileSync(join(conflictBatch, 'docs/Recover.md'), 'utf8'), conflict.raw);
  const purge = (version: string) => fetch(service.base + '/trash/purge', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ scope: 'item', vault: 'default', entry: item.id, version, confirmed: '1' }), redirect: 'manual',
  });
  const stale = await purge('stale');
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /变化/);
  assert.deepEqual(readFileSync(join(conflictBatch, '.coral-trash.json')), conflictRecord);
  assert.equal(readFileSync(join(conflictBatch, 'docs/Recover.md'), 'utf8'), conflict.raw);
  assert.equal((await purge(item.version)).status, 303);
  assert.deepEqual((await listTrash()).items, []);
  assert.deepEqual(trashIds(root), []);
  writeFileSync(join(root, 'docs/image.png'), Buffer.from([1, 2, 3]));
  const folder = await readFolder('default', '', 'docs');
  await service.call('delete_directory', { uri: folder.uri, version: folder.version });
  item = (await listTrash()).items[0];
  assert.deepEqual(trashIds(root), [item.id]);
  const directoryBatch = join(root, '.trash', item.id);
  const directoryRecord = JSON.parse(readFileSync(join(directoryBatch, '.coral-trash.json'), 'utf8'));
  assert.equal(directoryRecord.path, 'docs');
  assert.equal(directoryRecord.kind, 'directory');
  assert.equal(readFileSync(join(directoryBatch, 'docs/Recover.md'), 'utf8'), doc.raw);
  assert.deepEqual(readFileSync(join(directoryBatch, 'docs/image.png')), Buffer.from([1, 2, 3]));
  assert.equal(item.kind, 'directory');
  await service.call('restore_trash', { vault_id: 'default', entry_id: item.id, version: item.version });
  assert.equal(registry.document(doc.uri).raw, doc.raw);
  assert.deepEqual(readFileSync(join(root, 'docs/image.png')), Buffer.from([1, 2, 3]));
  assert.deepEqual((await listTrash()).items, []);
  assert.deepEqual(trashIds(root), []);
});

test('folders replace fixed classifications without moving legacy documents or changing properties', async () => {
  const { registry, root, directory, project, update } = fixture();
  mkdirSync(join(root, 'concepts'));
  mkdirSync(join(root, '空目录'));
  const raw = serialize({ title: '旧文档', type: 'concept', tags: ['设计'], custom: 42 }, '旧内容');
  writeFileSync(join(root, 'concepts/旧文档.md'), raw);
  const listing = registry.browse('default');
  assert.equal(listing.documents.length, 0);
  assert.ok(listing.directories.some(folder => folder.name === '空目录' && folder.document_count === 0));
  assert.equal(registry.browse('default', 'concepts').documents[0].title, '旧文档');
  const old = registry.document('coral://vault/default/concepts/' + encodeURIComponent('旧文档.md'));
  const updated = await update(old.uri, raw.replace('旧内容', '新内容'), old.version);
  assert.equal(updated.relative, old.relative);
  assert.equal(updated.metadata.type, 'concept');
  assert.deepEqual(updated.metadata.tags, ['设计']);
  const created = registry.create('default', '设计', 'Markdown', { tags: ['项目'] }, undefined, '项目/docs');
  assert.equal(created.relative, '项目/docs/设计.md');
  assert.equal(created.metadata.type, undefined);
  assert.equal(registry.create('default', '设计', 'Same name', {}, undefined, '其他').relative, '其他/设计.md');
  assert.equal(registry.create('default', '设计', 'Collision', {}, undefined, '项目/docs').relative, '项目/docs/设计-2.md');
  const result = registry.listDocuments('default', '项目');
  assert.equal(result.documents.length, 2);
  assert.equal(result.documents[0].path, '项目/docs/设计-2.md');
  assert.ok(!Object.hasOwn(result.documents[0], 'type'));
  assert.ok(!JSON.stringify(result).includes(directory));
  for (const folder of ['../escape', '.obsidian', '项目/../escape', '项目\\escape']) {
    assert.throws(() => registry.browse('default', folder), AppError);
    assert.throws(() => registry.create('default', 'Blocked', '', {}, undefined, folder), AppError);
  }
  createDirectoryLinkFixture(directory, join(root, 'linked'));
  assert.ok(!registry.browse('default').directories.some(folder => folder.name === 'linked'));
  assert.throws(() => registry.browse('default', 'linked'), AppError);
  assert.throws(() => registry.create('default', 'Blocked', '', {}, undefined, 'linked'), AppError);
  createDirectoryLinkFixture(project, join(directory, 'project-link'));
  const alias = new VaultRegistry(createConfig({ data_dir: registry.config.data_dir, vaults: { alias: { path: join(directory, 'project-link') } } }));
  assert.equal(alias.browse('alias').directories[0].name, 'docs');
});

test('headings exclude frontmatter and fenced code', () => {
  assert.deepEqual(headings('---\ntitle: x\n---\n# Real\n```md\n# Fake\n```').map(h => h.title), ['Real']);
});
