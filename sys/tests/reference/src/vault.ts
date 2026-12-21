import { createHash } from 'node:crypto';
import { constants, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync, lstatSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Config } from '../../native-http.js';
import { AppError, headings, parseMarkdown, parseUri, resourceUri, safeParts, serialize, titleFor } from './content.js';
import { documentLanguage, groupNotes, isNoteId, type DocumentLanguage, type NoteLanguageFamily } from './note-languages.js';

export type { DocumentLanguage } from './note-languages.js';

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export interface Vault { id: string; name: string; description: string; root: string }
export interface Document {
  uri: string; vaultId: string; relative: string; title: string;
  version: string; size: number; raw: string; body: string;
  metadata: Record<string, unknown>; warning?: string;
  noteUri?: string; language?: DocumentLanguage; noteVersion?: string;
  languageVersions?: { language: DocumentLanguage; uri: string; title: string; version: string }[];
  languageInfoIncomplete?: boolean; languageInfoError?: string;
}
export function publicDocument(doc: Document) {
  return { uri: doc.uri, vault_id: doc.vaultId, title: doc.title, path: doc.relative,
    size_bytes: doc.size, version: doc.version, mime_type: 'text/markdown',
    ...(doc.noteUri ? { note_uri: doc.noteUri, language: doc.language, language_versions: doc.languageVersions, note_version: doc.noteVersion } : {}),
    ...(doc.languageInfoIncomplete ? { language_info_incomplete: true, language_info_error: doc.languageInfoError } : {}) };
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const today = () => new Date().toLocaleDateString('en-CA');
const validId = (id: string) => /^[a-zA-Z0-9_-]+$/.test(id);
const validVaultName = (name: string) => /^[a-z][a-z0-9_-]{0,63}$/.test(name);
const naturalNameOrder = new Intl.Collator(undefined, { numeric: true });
// Break ties (e.g. 01/1) consistently so pagination does not depend on filesystem order.
const compareNames = (a: string, b: string) => naturalNameOrder.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
export const isIndexDocument = (path: string) => /^index\.(md|markdown)$/i.test(basename(path));

export class VaultRegistry {
  readonly vaults = new Map<string, Vault>();
  private scans = new Map<string, { root: string; files: Map<string, { stamp: string; doc?: Document }>; result: { documents: Document[]; skipped: number } }>();

  constructor(readonly config: Config) {
    const directory = join(config.data_dir, 'obsdian');
    if (!existsSync(directory) && !existsSync(join(this.stateDirectory('default'), 'state.json'))) mkdirSync(join(directory, 'default', '.obsidian'), { recursive: true });
    this.refreshVaults();
  }

  // Each managed Vault publishes its own manifest, so independent MCP processes discover it.
  refreshVaults() {
    this.vaults.clear();
    const root = join(this.config.data_dir, 'obsdian', 'default');
    if (existsSync(root)) this.vaults.set('default', { id: 'default', name: 'default', description: 'coral 网页知识库', root });
    for (const [id, vault] of Object.entries(this.config.vaults)) this.vaults.set(id, { id, name: vault.name ?? id, description: vault.description, root: vault.path });
    const directory = join(this.config.data_dir, 'obsdian');
    for (const entry of existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : []) {
      if (!entry.isDirectory() || !validVaultName(entry.name) || entry.name === 'default') continue;
      try {
        const root = join(directory, entry.name);
        const filename = join(root, '.coral-vault.json');
        const manifest = existsSync(filename) ? JSON.parse(readFileSync(filename, 'utf8')) : {};
        const id = manifest.id ?? entry.name;
        if (typeof id !== 'string' || !validId(id) || this.vaults.has(id)) continue;
        if (manifest.description !== undefined && typeof manifest.description !== 'string') continue;
        this.vaults.set(id, { id, name: entry.name, description: manifest.description ?? '', root });
      } catch { /* Incomplete or unregistered directories are not Vaults. */ }
    }
    for (const id of this.vaults.keys()) if (existsSync(join(this.stateDirectory(id), 'state.json'))) this.vaults.delete(id);
    for (const id of this.scans.keys()) if (!this.vaults.has(id)) this.scans.delete(id);
  }

  private stateDirectory(id: string) {
    if (!validId(id)) throw new AppError('知识库标识无效');
    return join(this.config.data_dir, '.coral', 'vault-trash', id);
  }

  private vaultVersion(vault: Vault) { return digest(Buffer.from(JSON.stringify(vault))); }

  vault(id: string): Vault {
    this.refreshVaults();
    const vault = this.vaults.get(id);
    if (!vault) throw new AppError('知识库不存在', 404);
    try { if (!lstatSync(vault.root).isDirectory() && !lstatSync(vault.root).isSymbolicLink()) throw new Error(); }
    catch { throw new AppError('知识库暂不可用', 404); }
    return vault;
  }

  private filePath(vault: Vault, relativePath: string, mustExist = true): string {
    const parts = safeParts(relativePath);
    const root = realpathSync(vault.root);
    let target = root;
    for (const [index, part] of parts.entries()) {
      target = join(target, part);
      try {
        const stat = lstatSync(target);
        if (stat.isSymbolicLink()) throw new AppError('不允许访问符号链接');
        if (index < parts.length - 1 && !stat.isDirectory()) throw new AppError('无效的文档路径');
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (mustExist) throw new AppError('文档不存在', 404);
      }
    }
    return target;
  }

  private bytes(vault: Vault, relative: string): Buffer {
    if (!/\.(md|markdown)$/i.test(relative)) throw new AppError('仅支持 Markdown 文档', 404);
    const path = this.filePath(vault, relative);
    let descriptor: number | undefined;
    try {
      descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = fstatSync(descriptor);
      if (!stat.isFile()) throw new AppError('文档不存在', 404);
      if (stat.size > MAX_FILE_BYTES) throw new AppError('文档超过 16 MiB 大小限制', 413);
      const chunks: Buffer[] = [];
      let length = 0;
      while (true) {
        const buffer = Buffer.alloc(Math.min(64 * 1024, MAX_FILE_BYTES + 1 - length));
        const count = readSync(descriptor, buffer, 0, buffer.length, null);
        if (!count) break;
        chunks.push(buffer.subarray(0, count));
        length += count;
        if (length > MAX_FILE_BYTES) throw new AppError('文档超过 16 MiB 大小限制', 413);
      }
      return Buffer.concat(chunks, length);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('无法读取文档', 404);
    } finally { if (descriptor !== undefined) closeSync(descriptor); }
  }

  download(uri: string) {
    const { vaultId, relative } = parseUri(uri);
    const bytes = this.bytes(this.vault(vaultId), relative);
    return { bytes, metadata: {
      uri: resourceUri(vaultId, relative), vault_id: vaultId,
      filename: basename(relative), mime_type: 'text/markdown',
      size_bytes: bytes.length, version: digest(bytes),
    } };
  }

  document(uri: string): Document {
    const { vaultId, relative } = parseUri(uri);
    return this.documentAt(this.vault(vaultId), relative);
  }

  private documentAt(vault: Vault, relative: string): Document {
    const bytes = this.bytes(vault, relative);
    let raw: string;
    try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new AppError('文档不是 UTF-8 编码，请下载原始文件'); }
    let metadata: Record<string, unknown> = {}, body = raw, warning: string | undefined;
    try { ({ metadata, body } = parseMarkdown(raw)); }
    catch { warning = 'YAML 属性格式无效，已显示原文'; }
    return { uri: resourceUri(vault.id, relative), vaultId: vault.id, relative, raw, body, metadata,
      title: titleFor(metadata, basename(relative, extname(relative))),
      size: bytes.length, version: digest(bytes), warning };
  }

  scan(vaultId: string): { documents: Document[]; skipped: number } {
    return this.scanVault(this.vault(vaultId));
  }

  noteLanguages(uri: string) {
    const current = this.document(uri);
    const inventory = isNoteId(current.metadata.coral_note_id) ? this.scan(current.vaultId) : { documents: [current], skipped: 0 };
    if (inventory.skipped) throw new AppError('部分笔记无法读取，不能确认完整的语言版本关联，请修复后重试', 409);
    const family = groupNotes(inventory.documents).byUri.get(current.uri);
    if (!family) throw new AppError('读取期间笔记位置发生变化，请重新打开', 409);
    const selected = family.versions.find(item => item.document.uri === current.uri)!.document;
    if (selected.version !== current.version) throw new AppError('读取期间笔记内容发生变化，请重新打开', 409);
    const signature = this.noteSignature(family);
    return { ...family, current: selected, signature };
  }

  private noteSignature(family: NoteLanguageFamily) {
    return digest(Buffer.from(JSON.stringify([family.primary.uri, ...family.versions.map(({ language, document }) =>
      [language, document.uri, document.version]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))])));
  }

  private withLanguages(doc: Document, family: NoteLanguageFamily): Document {
    return { ...doc, noteUri: family.primary.uri, language: documentLanguage(doc), noteVersion: this.noteSignature(family),
      languageVersions: family.versions.map(({ language, document }) => ({ language, uri: document.uri, title: document.title, version: document.version })) };
  }

  private describeDocument(doc: Document): Document {
    try { return this.withLanguages(doc, this.noteLanguages(doc.uri)); }
    catch (error) { return { ...doc, languageInfoIncomplete: true,
      languageInfoError: error instanceof AppError ? error.message : '无法确认完整的语言版本关联' }; }
  }

  notes(vaultId: string): Document[] {
    const grouped = groupNotes(this.scan(vaultId).documents);
    return grouped.notes.map(doc => this.withLanguages(doc, grouped.byUri.get(doc.uri)!));
  }

  private scanVault(vault: Vault): { documents: Document[]; skipped: number } {
    const vaultId = vault.id;
    const root = realpathSync(vault.root);
    const cached = this.scans.get(vaultId);
    const previous = cached?.root === root ? cached : undefined;
    const files = new Map<string, { stamp: string; doc?: Document }>();
    const documents: Document[] = [];
    let skipped = 0;
    const walk = (directory: string, prefix = '') => {
      let entries;
      try { entries = readdirSync(directory, { withFileTypes: true }); }
      catch { throw new AppError('无法读取知识库目录', 404); }
      for (const entry of entries.sort((a, b) =>
        Number(b.isFile() && isIndexDocument(b.name)) - Number(a.isFile() && isIndexDocument(a.name)) || compareNames(a.name, b.name))) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const rel = prefix + entry.name;
        if (entry.isDirectory()) walk(join(directory, entry.name), rel + '/');
        else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) {
          try {
            const stat = lstatSync(join(directory, entry.name), { bigint: true });
            const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
            let item = previous?.files.get(rel);
            if (item?.stamp !== stamp) {
              try { item = { stamp, doc: this.documentAt(vault, rel) }; }
              catch { item = { stamp }; }
            }
            files.set(rel, item!);
            if (item?.doc) documents.push(item.doc); else skipped++;
          }
          catch { skipped++; }
        }
      }
    };
    walk(root);
    const unchanged = previous && files.size === previous.files.size && [...files].every(([path, item]) => previous.files.get(path) === item);
    const result = unchanged ? previous.result : { documents, skipped };
    this.scans.set(vaultId, { root, files, result });
    return result;
  }

  listVaults() {
    this.refreshVaults();
    return { vaults: [...this.vaults.values()].map(vault => {
      const entry = { id: vault.id, name: vault.name, description: vault.description, uri: resourceUri(vault.id), version: this.vaultVersion(vault), external: Object.hasOwn(this.config.vaults, vault.id) };
      try {
        const scan = this.scanVault(vault);
        return { ...entry, available: true, document_count: groupNotes(scan.documents).notes.length, skipped_documents: scan.skipped };
      } catch {
        return { ...entry, available: false, document_count: 0, skipped_documents: 0 };
      }
    }) };
  }

  listDocuments(vaultId: string, directory = '', cursor = 0, limit = 50) {
    safeParts(directory, true);
    if (!Number.isInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new AppError('分页参数无效');
    const scan = this.scan(vaultId);
    const grouped = groupNotes(scan.documents);
    const documents = grouped.notes.filter(doc => !directory || doc.relative.startsWith(directory + '/'))
      .map(doc => this.withLanguages(doc, grouped.byUri.get(doc.uri)!));
    return { vault_uri: resourceUri(vaultId), documents: documents.slice(cursor, cursor + limit).map(publicDocument),
      total: documents.length, skipped_documents: scan.skipped, next_cursor: cursor + limit < documents.length ? cursor + limit : null };
  }

  browse(vaultId: string, directory = '') {
    safeParts(directory, true);
    const vault = this.vault(vaultId);
    const root = directory ? this.filePath(vault, directory) : realpathSync(vault.root);
    if (!lstatSync(root).isDirectory()) throw new AppError('目录不存在', 404);
    const scan = this.scanVault(vault);
    const grouped = groupNotes(scan.documents);
    const prefix = directory ? directory + '/' : '';
    const documents = grouped.notes.filter(doc => doc.relative.startsWith(prefix) && !doc.relative.slice(prefix.length).includes('/'))
      .map(doc => this.withLanguages(doc, grouped.byUri.get(doc.uri)!));
    const directories = readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !entry.isSymbolicLink())
      .sort((a, b) => compareNames(a.name, b.name))
      .map(entry => {
        let snapshot: { version: string; file_count: number } | undefined;
        try { snapshot = this.directorySnapshot(join(root, entry.name)); } catch { /* Unreadable folders remain browsable. */ }
        return { name: entry.name, relative: prefix + entry.name, uri: resourceUri(vaultId, prefix + entry.name), version: snapshot?.version,
          file_count: snapshot?.file_count,
          document_count: grouped.notes.filter(doc => doc.relative.startsWith(prefix + entry.name + '/')).length };
      });
    return { documents, directories, total: grouped.notes.length, skipped: scan.skipped };
  }

  listDirectories(vaultId: string) {
    const vault = this.vault(vaultId);
    const directories = [''];
    const walk = (directory: string, prefix: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name))) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
        const relative = prefix + entry.name;
        directories.push(relative);
        walk(join(directory, entry.name), relative + '/');
      }
    };
    walk(realpathSync(vault.root), '');
    return directories;
  }

  readDocument(uri: string, options: { offset?: number; maxChars?: number; heading?: string; version?: string } = {}) {
    const { offset = 0, maxChars = 16000, heading, version } = options;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(maxChars) || maxChars < 1 || maxChars > 64000) throw new AppError('读取范围无效');
    const doc = this.document(uri);
    if (version && doc.version !== version) throw new AppError('文档已修改，请从头重新读取', 409);
    const outline = headings(doc.raw);
    let sectionStart = 0, sectionEnd = doc.raw.length;
    if (heading !== undefined) {
      const matches = outline.filter(h => h.title === heading);
      if (matches.length !== 1) throw new AppError('章节标题不存在或不唯一，请使用 offset 读取');
      const selected = matches[0];
      sectionStart = selected.offset;
      sectionEnd = outline.find(h => h.offset > selected.offset && h.level <= selected.level)?.offset ?? sectionEnd;
    }
    const start = sectionStart + offset;
    if (start > sectionEnd) throw new AppError('offset 超出文档范围');
    let end = Math.min(start + maxChars, sectionEnd);
    if (end < sectionEnd && end > start && /[\uD800-\uDBFF]/.test(doc.raw[end - 1]) && /[\uDC00-\uDFFF]/.test(doc.raw[end])) {
      end = end - start === 1 ? end + 1 : end - 1;
    }
    return { ...publicDocument(this.describeDocument(doc)), content: doc.raw.slice(start, end), offset,
      next_offset: end < sectionEnd ? end - sectionStart : null, total_chars: sectionEnd - sectionStart,
      truncated: end < sectionEnd, start_line: doc.raw.slice(0, start).split('\n').length,
      headings: offset === 0 && !heading ? outline.slice(0, 100) : [], headings_truncated: outline.length > 100 };
  }

  create(vaultId: string, title: string, body: string, metadata: Record<string, unknown> = {}, filename?: string, folder = ''): Document {
    title = title.trim();
    if (!title) throw new AppError('标题不能为空');
    safeParts(folder, true);
    let stem = (filename ?? title).replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '-').replace(/^\.+/, '').trim().slice(0, 160) || 'untitled';
    const base = stem;
    const vault = this.vault(vaultId);
    const directory = folder ? this.filePath(vault, folder, false) : vault.root;
    mkdirSync(directory, { recursive: true });
    let sequence = 2;
    const names = new Set(readdirSync(directory).map(name => name.toLowerCase()));
    while (names.has(stem.toLowerCase() + '.md') || existsSync(join(directory, stem + '.md'))) stem = `${base}-${sequence++}`;
    const rel = (folder ? folder + '/' : '') + stem + '.md';
    const target = this.filePath(vault, rel, false);
    const raw = serialize({ ...metadata, title, created: metadata.created ?? today(), updated: today() }, body);
    if (Buffer.byteLength(raw) > MAX_FILE_BYTES) throw new AppError('文档超过 16 MiB 大小限制', 413);
    writeFileSync(target, raw, { flag: 'wx' });
    return this.documentAt(vault, rel);
  }

  private directorySnapshot(path: string) {
    const hash = createHash('sha256');
    let file_count = 0;
    const walk = (target: string, relativePath: string) => {
      const stat = lstatSync(target, { bigint: true });
      hash.update(JSON.stringify([relativePath, String(stat.mode), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs), String(stat.ino)]));
      if (stat.isDirectory()) {
        for (const name of readdirSync(target).sort()) walk(join(target, name), relativePath + '/' + name);
      } else file_count++;
    };
    walk(path, '');
    return { version: hash.digest('hex'), file_count };
  }

}
