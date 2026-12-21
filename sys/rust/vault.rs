use crate::{
    Error, Result,
    config::{Config, valid_id, valid_vault_name},
    content::*,
    markdown::{self, Links, OwnedLinkIndex, Rendered},
    string,
};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::SystemTime,
};

#[derive(Clone, Serialize, Deserialize)]
pub struct Vault {
    pub id: String,
    pub name: String,
    pub description: String,
    pub root: PathBuf,
}
#[derive(Clone, Serialize)]
pub struct LanguageVersion {
    pub language: String,
    pub uri: String,
    pub title: String,
    pub version: String,
}
struct WikiTargets {
    body: Arc<str>,
    targets: OnceLock<Vec<String>>,
}
#[derive(Clone, Serialize)]
pub struct Document {
    pub uri: String,
    pub vault_id: String,
    #[serde(rename = "path")]
    pub relative: String,
    pub title: String,
    pub version: String,
    pub size_bytes: usize,
    #[serde(skip)]
    pub raw: Arc<str>,
    #[serde(skip)]
    pub body: Arc<str>,
    #[serde(skip)]
    pub metadata: Metadata,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub warning: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note_uri: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub language: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note_version: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub language_versions: Vec<LanguageVersion>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub language_info_incomplete: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub language_info_error: String,
    #[serde(skip)]
    pub(crate) search_index: Arc<OnceLock<crate::search::SearchIndex>>,
    #[serde(skip)]
    wiki_targets: Arc<WikiTargets>,
}
impl Document {
    pub fn public(&self) -> Value {
        let mut v = serde_json::to_value(self).unwrap();
        v["mime_type"] = "text/markdown".into();
        v
    }
    pub fn language(&self) -> &str {
        self.metadata
            .get("coral_language")
            .map(string)
            .filter(|s| valid_language(s))
            .unwrap_or("zh")
    }
    pub fn grouped(&self) -> bool {
        self.metadata
            .get("coral_note_id")
            .map(string)
            .is_some_and(valid_uuid)
    }
    pub fn wiki_targets(&self) -> Cow<'_, [String]> {
        if !Arc::ptr_eq(&self.body, &self.wiki_targets.body) {
            return Cow::Owned(crate::markdown::wiki_targets(&self.body));
        }
        Cow::Borrowed(
            self.wiki_targets
                .targets
                .get_or_init(|| crate::markdown::wiki_targets(&self.wiki_targets.body)),
        )
    }
}
#[derive(Clone)]
pub struct Family {
    pub primary: Document,
    pub versions: Vec<Document>,
    pub grouped: bool,
    pub issue: String,
}
impl Family {
    pub fn signature(&self) -> String {
        let mut versions: Vec<_> = self.versions.iter().collect();
        versions.sort_by(|a, b| a.language().cmp(b.language()));
        let mut parts = vec![json!(self.primary.uri)];
        parts.extend(
            versions
                .iter()
                .map(|d| json!([d.language(), d.uri, d.version])),
        );
        json_digest(&parts)
    }
    pub fn describe(&self, mut d: Document) -> Document {
        d.note_uri = self.primary.uri.clone();
        d.language = d.language().into();
        d.note_version = self.signature();
        d.language_versions = self
            .versions
            .iter()
            .map(|v| LanguageVersion {
                language: v.language().into(),
                uri: v.uri.clone(),
                title: v.title.clone(),
                version: v.version.clone(),
            })
            .collect();
        d
    }
}
pub struct Scan {
    pub documents: Vec<Document>,
    pub directories: Vec<String>,
    pub skipped: usize,
    pub groups: HashMap<String, Family>,
}
impl Scan {
    pub(crate) fn primary_documents(&self) -> impl Iterator<Item = &Document> {
        self.documents.iter().filter(|d| {
            self.groups
                .get(&d.uri)
                .is_some_and(|f| f.primary.uri == d.uri)
        })
    }
    pub fn notes(&self) -> Vec<Document> {
        self.primary_documents()
            .map(|d| self.groups[&d.uri].describe(d.clone()))
            .collect()
    }
}
#[derive(Clone, Serialize)]
pub struct Folder {
    pub name: String,
    pub relative: String,
    pub uri: String,
    pub version: String,
    pub file_count: usize,
    pub document_count: usize,
}
#[derive(Clone)]
pub struct Browse {
    pub documents: Vec<Document>,
    pub directories: Vec<Folder>,
    pub total: usize,
    pub skipped: usize,
}
#[derive(Clone, Serialize)]
pub struct Entry {
    pub uri: String,
    pub vault_id: String,
    #[serde(rename = "path")]
    pub relative: String,
    pub name: String,
    pub kind: String,
    pub version: String,
}
#[derive(Clone, PartialEq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
    identity: Vec<u64>,
}
#[cfg(windows)]
impl From<crate::windows_stamp::EntryStamp> for Stamp {
    fn from(current: crate::windows_stamp::EntryStamp) -> Self {
        Self {
            size: current.size,
            modified: current.modified,
            identity: current.identity,
        }
    }
}
fn stamp(metadata: &fs::Metadata) -> Stamp {
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        vec![
            metadata.dev(),
            metadata.ino(),
            metadata.ctime() as u64,
            metadata.ctime_nsec() as u64,
        ]
    };
    #[cfg(not(unix))]
    let identity = vec![];
    Stamp {
        size: metadata.len(),
        modified: metadata.modified().ok(),
        identity,
    }
}
fn file_stamp(path: &Path) -> Result<Stamp> {
    #[cfg(windows)]
    if let Some(current) = crate::windows_stamp::file_stamp(path) {
        return Ok(current.into());
    }
    let info = fs::symlink_metadata(path)?;
    if !info.is_file() {
        return Err(Error::new(404, "文档不存在"));
    }
    Ok(stamp(&info))
}
fn opened_file_stamp(file: &fs::File) -> Result<Stamp> {
    #[cfg(windows)]
    if let Some(current) = crate::windows_stamp::opened_file_stamp(file) {
        return Ok(current.into());
    }
    Ok(stamp(&file.metadata()?))
}
#[derive(Clone)]
struct CachedDocument {
    stamp: Stamp,
    document: Document,
}
struct CachedDigest {
    stamp: Stamp,
    hash: String,
}
#[derive(Default)]
struct ReadCache {
    vaults: Option<Vec<Vault>>,
    scans: HashMap<(String, PathBuf), Arc<CachedScan>>,
    browses: HashMap<(String, PathBuf, String), Browse>,
    documents: HashMap<(String, PathBuf), Document>,
    renderings: HashMap<String, CachedRendering>,
    link_indexes: HashMap<String, CachedLinks>,
}
#[derive(Default)]
struct CachedScan {
    scan: Mutex<Option<Arc<Scan>>>,
    #[cfg(test)]
    builds: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    entered: std::sync::atomic::AtomicBool,
}
struct CachedLinks {
    scan: Arc<Scan>,
    index: Arc<OwnedLinkIndex>,
}
struct CachedRendering {
    scan: Arc<Scan>,
    rendered: Rendered,
}
pub struct Registry {
    pub config: Arc<Config>,
    cache: Arc<Mutex<HashMap<(String, PathBuf), CachedDocument>>>,
    digests: Arc<Mutex<HashMap<(PathBuf, PathBuf), CachedDigest>>>,
    scans: Option<Mutex<HashMap<String, Arc<Scan>>>>,
    reads: Option<Arc<Mutex<ReadCache>>>,
}
impl Registry {
    pub fn new(config: Config) -> Result<Self> {
        let root = config.data_dir.join("obsdian");
        if !root.exists()
            && !config
                .data_dir
                .join(".coral/vault-trash/default/state.json")
                .exists()
        {
            fs::create_dir_all(root.join("default/.obsidian"))?;
        }
        Ok(Self {
            config: Arc::new(config),
            cache: Arc::new(Mutex::new(HashMap::new())),
            digests: Arc::new(Mutex::new(HashMap::new())),
            scans: None,
            reads: None,
        })
    }
    pub fn scoped(&self, read_only: bool) -> Self {
        Self {
            config: self.config.clone(),
            cache: self.cache.clone(),
            digests: self.digests.clone(),
            scans: read_only.then(|| Mutex::new(HashMap::new())),
            reads: if read_only { self.reads.clone() } else { None },
        }
    }
    pub(crate) fn cached_reads(&self) -> Self {
        let mut registry = self.scoped(true);
        registry.reads = Some(Arc::new(Mutex::new(ReadCache::default())));
        registry
    }
    pub(crate) fn links<'a>(&self, id: &str, scan: &'a Arc<Scan>) -> Links<'a> {
        let Some(reads) = &self.reads else {
            return Links::new(&scan.documents);
        };
        let mut reads = reads.lock().unwrap();
        if let Some(cached) = reads.link_indexes.get(id)
            && Arc::ptr_eq(&cached.scan, scan)
        {
            return Links::from_cached(&scan.documents, cached.index.clone());
        }
        let index = Arc::new(OwnedLinkIndex::new(&scan.documents));
        reads.link_indexes.insert(
            id.to_owned(),
            CachedLinks {
                scan: scan.clone(),
                index: index.clone(),
            },
        );
        Links::from_cached(&scan.documents, index)
    }
    pub(crate) fn render_document(
        &self,
        scan: &Arc<Scan>,
        document: &Document,
        links: &Links<'_>,
    ) -> Rendered {
        if let Some(reads) = &self.reads
            && let Some(cached) = reads.lock().unwrap().renderings.get(&document.uri)
            && Arc::ptr_eq(&cached.scan, scan)
        {
            return cached.rendered.clone();
        }
        let rendered =
            markdown::render_with_links(&document.body, links, Some(document), &document.metadata);
        if let Some(reads) = &self.reads {
            reads.lock().unwrap().renderings.insert(
                document.uri.clone(),
                CachedRendering {
                    scan: scan.clone(),
                    rendered: rendered.clone(),
                },
            );
        }
        rendered
    }
    pub fn vaults(&self) -> Result<Vec<Vault>> {
        if let Some(reads) = &self.reads
            && let Some(vaults) = &reads.lock().unwrap().vaults
        {
            return Ok(vaults.clone());
        }
        let root = self.config.data_dir.join("obsdian");
        let mut list = vec![];
        let mut seen = HashSet::new();
        let mut add = |v: Vault| {
            if !seen.contains(&v.id)
                && !self
                    .config
                    .data_dir
                    .join(".coral/vault-trash")
                    .join(&v.id)
                    .join("state.json")
                    .exists()
            {
                seen.insert(v.id.clone());
                list.push(v);
            }
        };
        if root.join("default").exists() {
            add(Vault {
                id: "default".into(),
                name: "default".into(),
                description: "coral 网页知识库".into(),
                root: root.join("default"),
            });
        }
        for (id, v) in &self.config.vaults {
            add(Vault {
                id: id.clone(),
                name: if v.name.is_empty() {
                    id.clone()
                } else {
                    v.name.clone()
                },
                description: v.description.clone(),
                root: v.path.clone(),
            });
        }
        if let Ok(entries) = fs::read_dir(&root) {
            let mut entries: Vec<_> = entries.filter_map(|e| e.ok()).collect();
            entries.sort_by_key(|e| e.file_name());
            for entry in entries {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name == "default" || !valid_vault_name(&name) || !entry.file_type()?.is_dir() {
                    continue;
                }
                let mut vault = Vault {
                    id: name.clone(),
                    name,
                    root: entry.path(),
                    description: String::new(),
                };
                if let Ok(raw) = fs::read(vault.root.join(".coral-vault.json")) {
                    let Ok(v) = serde_json::from_slice::<Value>(&raw) else {
                        continue;
                    };
                    if let Some(id) = v["id"].as_str() {
                        vault.id = id.into();
                    }
                    if !string(&v["name"]).trim().is_empty() {
                        vault.name = string(&v["name"]).into();
                    }
                    vault.description = string(&v["description"]).into();
                }
                if valid_id(&vault.id) {
                    add(vault);
                }
            }
        }
        if let Some(reads) = &self.reads {
            let mut reads = reads.lock().unwrap();
            return Ok(reads.vaults.get_or_insert(list).clone());
        }
        Ok(list)
    }
    pub fn vault(&self, id: &str) -> Result<Vault> {
        let v = self
            .vaults()?
            .into_iter()
            .find(|v| v.id == id)
            .ok_or_else(|| Error::new(404, "知识库不存在"))?;
        if !v.root.is_dir() {
            return Err(Error::new(404, "知识库暂不可用"));
        }
        Ok(v)
    }
    pub fn document(&self, uri: &str) -> Result<Document> {
        let (id, relative) = parse_uri(uri)?;
        self.document_at(&self.vault(&id)?, &relative)
    }
    pub fn document_at(&self, vault: &Vault, relative: &str) -> Result<Document> {
        if !is_markdown(relative) {
            return Err(Error::new(404, "仅支持 Markdown 文档"));
        }
        let target = secure_path(&vault.root, relative, true)?;
        let current = file_stamp(&target)?;
        self.load_document(vault, relative, target, current)
    }
    fn load_document(
        &self,
        vault: &Vault,
        relative: &str,
        target: PathBuf,
        current: Stamp,
    ) -> Result<Document> {
        let Some(reads) = &self.reads else {
            return self.load_current_document(vault, relative, target, current);
        };
        let key = (vault.id.clone(), target.clone());
        let cached = reads
            .lock()
            .unwrap()
            .documents
            .get(&key)
            .filter(|document| document.relative == relative)
            .cloned();
        if let Some(document) = cached {
            secure_path(&vault.root, relative, true)?;
            let file = open_root(&vault.root)?
                .open(relative)
                .map_err(|_| Error::new(404, "无法读取文档"))?;
            let info = file.metadata()?;
            if !info.is_file() {
                return Err(Error::new(404, "文档不存在"));
            }
            if info.len() > MAX_FILE_BYTES as u64 {
                return Err(Error::new(413, "文档超过 16 MiB 大小限制"));
            }
            return Ok(document);
        }
        let document = self.load_current_document(vault, relative, target, current)?;
        let mut reads = reads.lock().unwrap();
        if let Some(cached) = reads.documents.get(&key)
            && cached.relative == relative
        {
            return Ok(cached.clone());
        }
        reads.documents.insert(key, document.clone());
        Ok(document)
    }
    fn load_current_document(
        &self,
        vault: &Vault,
        relative: &str,
        target: PathBuf,
        current: Stamp,
    ) -> Result<Document> {
        let read = || -> Result<(Vec<u8>, bool)> {
            secure_path(&vault.root, relative, true)?;
            let mut file = open_root(&vault.root)?
                .open(relative)
                .map_err(|_| Error::new(404, "无法读取文档"))?
                .into_std();
            let before = opened_file_stamp(&file)?;
            let bytes = read_opened_bytes(&mut file)?;
            let after = opened_file_stamp(&file)?;
            Ok((bytes, before == current && after == current))
        };
        let loaded = if cfg!(not(windows)) && !current.identity.is_empty() {
            None
        } else {
            Some(read()?)
        };
        let key = (vault.id.clone(), target);
        if let Some(cached) = self.cache.lock().unwrap().get(&key).filter(|c| {
            c.document.relative == relative
                && c.stamp == current
                && loaded
                    .as_ref()
                    .is_none_or(|(bytes, _)| digest(bytes) == c.document.version)
        }) {
            return Ok(cached.document.clone());
        }
        let (bytes, cacheable) = match loaded {
            Some(loaded) => loaded,
            None => read()?,
        };
        let raw = String::from_utf8(bytes)
            .map_err(|_| Error::new(400, "文档不是 UTF-8 编码，请下载原始文件"))?;
        let (metadata, body, warning) = match parse_markdown(&raw) {
            Ok((m, b)) => (m, b, String::new()),
            Err(_) => (
                Metadata::new(),
                raw.clone(),
                "YAML 属性格式无效，已显示原文".into(),
            ),
        };
        let title = title_for(&metadata, stem(filename(relative)));
        let body: Arc<str> = body.into();
        let d = Document {
            uri: resource_uri(&vault.id, relative),
            vault_id: vault.id.clone(),
            relative: relative.into(),
            title,
            version: digest(raw.as_bytes()),
            size_bytes: raw.len(),
            raw: raw.into(),
            body: body.clone(),
            metadata,
            warning,
            note_uri: String::new(),
            language: String::new(),
            note_version: String::new(),
            language_versions: vec![],
            language_info_incomplete: false,
            language_info_error: String::new(),
            search_index: Arc::new(OnceLock::new()),
            wiki_targets: Arc::new(WikiTargets {
                body,
                targets: OnceLock::new(),
            }),
        };
        if cacheable {
            self.cache.lock().unwrap().insert(
                key,
                CachedDocument {
                    stamp: current,
                    document: d.clone(),
                },
            );
        }
        Ok(d)
    }
    pub fn scan(&self, id: &str) -> Result<Arc<Scan>> {
        let vault = self.vault(id)?;
        let key = (id.to_string(), secure_path(&vault.root, "", true)?);
        if let Some(reads) = &self.reads {
            let cached = reads
                .lock()
                .unwrap()
                .scans
                .entry(key)
                .or_insert_with(|| Arc::new(CachedScan::default()))
                .clone();
            #[cfg(test)]
            cached
                .entered
                .store(true, std::sync::atomic::Ordering::Release);
            let mut scan = cached.scan.lock().unwrap();
            if let Some(scan) = &*scan {
                return Ok(scan.clone());
            }
            #[cfg(test)]
            cached
                .builds
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let loaded = self.scan_vault(&vault)?;
            *scan = Some(loaded.clone());
            return Ok(loaded);
        }
        if let Some(scans) = &self.scans
            && let Some(scan) = scans.lock().unwrap().get(id)
        {
            return Ok(scan.clone());
        }
        let scan = self.scan_vault(&vault)?;
        if let Some(scans) = &self.scans {
            scans.lock().unwrap().insert(id.into(), scan.clone());
        }
        Ok(scan)
    }
    fn scan_vault(&self, vault: &Vault) -> Result<Arc<Scan>> {
        let mut scan = Scan {
            documents: vec![],
            directories: vec![String::new()],
            skipped: 0,
            groups: HashMap::new(),
        };
        self.scan_dir(vault, "", &mut scan)?;
        scan.documents
            .sort_by(|a, b| document_cmp(&a.relative, &b.relative));
        scan.groups = group_notes(&scan.documents);
        Ok(Arc::new(scan))
    }
    fn scan_dir(&self, vault: &Vault, relative: &str, scan: &mut Scan) -> Result<()> {
        let base = secure_path(&vault.root, relative, true)?;
        let directory_error = |_| Error::new(404, "无法读取知识库目录");
        let root = open_root(&vault.root).map_err(directory_error)?;
        let directory = if relative.is_empty() {
            root
        } else {
            root.open_dir(relative).map_err(directory_error)?
        };
        let mut entries = directory
            .entries()
            .and_then(|entries| entries.collect::<std::io::Result<Vec<_>>>())
            .map_err(directory_error)?;
        entries.sort_by(|a, b| {
            natural_cmp(
                &a.file_name().to_string_lossy(),
                &b.file_name().to_string_lossy(),
            )
        });
        if entries.len() < 2 || (!relative.is_empty() && entries.len() < PARALLEL_SCAN_MIN_ENTRIES)
        {
            return self.scan_entries(vault, relative, &base, &entries, scan);
        }
        for partial in ordered_chunks(&entries, |entries| {
            let mut partial = Scan {
                documents: vec![],
                directories: vec![],
                skipped: 0,
                groups: HashMap::new(),
            };
            self.scan_entries(vault, relative, &base, entries, &mut partial)?;
            Ok(partial)
        })? {
            scan.documents.extend(partial.documents);
            scan.directories.extend(partial.directories);
            scan.skipped += partial.skipped;
        }
        Ok(())
    }
    fn scan_entries(
        &self,
        vault: &Vault,
        relative: &str,
        base: &Path,
        entries: &[cap_std::fs::DirEntry],
        scan: &mut Scan,
    ) -> Result<()> {
        for e in entries {
            let name = e.file_name();
            let kind = e.file_type()?;
            if name.to_string_lossy().starts_with('.') || kind.is_symlink() {
                continue;
            }
            let Ok(name) = name.into_string() else {
                scan.skipped += 1;
                continue;
            };
            let rel = join(relative, &name);
            if kind.is_dir() {
                scan.directories.push(rel.clone());
                self.scan_dir(vault, &rel, scan)?;
            } else if kind.is_file() && is_markdown(&rel) {
                let document = (|| {
                    safe_parts(&rel, false)?;
                    let target = base.join(&name);
                    let current = file_stamp(&target)?;
                    self.load_document(vault, &rel, target, current)
                })();
                match document {
                    Ok(d) => scan.documents.push(d),
                    Err(_) => scan.skipped += 1,
                }
            }
        }
        Ok(())
    }
    pub fn family(&self, uri: &str) -> Result<Family> {
        let d = self.document(uri)?;
        let family = if d.grouped() {
            let scan = self.scan(&d.vault_id)?;
            if scan.skipped > 0 {
                return Err(Error::new(
                    409,
                    "部分笔记无法读取，不能确认完整的语言版本关联，请修复后重试",
                ));
            }
            scan.groups.get(&d.uri).cloned()
        } else {
            group_notes(std::slice::from_ref(&d)).remove(&d.uri)
        }
        .ok_or_else(|| Error::new(409, "读取期间笔记位置发生变化，请重新打开"))?;
        if family
            .versions
            .iter()
            .find(|v| v.uri == d.uri)
            .is_none_or(|v| v.version != d.version)
        {
            return Err(Error::new(409, "读取期间笔记内容发生变化，请重新打开"));
        }
        Ok(family)
    }
    pub fn describe(&self, mut d: Document) -> Document {
        match self.family(&d.uri) {
            Ok(f) => f.describe(d),
            Err(e) => {
                d.language_info_incomplete = true;
                d.language_info_error = e.message;
                d
            }
        }
    }
    pub fn read(
        &self,
        uri: &str,
        offset: usize,
        max_chars: usize,
        heading: Option<&str>,
        version: &str,
    ) -> Result<Value> {
        if !(1..=64000).contains(&max_chars) {
            return Err(Error::new(400, "读取范围无效"));
        }
        let d = self.document(uri)?;
        if !version.is_empty() && version != d.version {
            return Err(Error::new(409, "文档已修改，请从头重新读取"));
        }
        let units: Vec<_> = d.raw.encode_utf16().collect();
        let outline = headings(&d.raw);
        let (mut begin, mut end) = (0, units.len());
        if let Some(title) = heading {
            let matches: Vec<_> = outline.iter().filter(|h| h.title == title).collect();
            if matches.len() != 1 {
                return Err(Error::new(
                    400,
                    "章节标题不存在或不唯一，请使用 offset 读取",
                ));
            }
            begin = matches[0].offset;
            end = outline
                .iter()
                .find(|h| h.offset > begin && h.level <= matches[0].level)
                .map_or(end, |h| h.offset);
        }
        if offset > end - begin {
            return Err(Error::new(400, "offset 超出文档范围"));
        }
        let start = begin + offset;
        let mut finish = start + max_chars.min(end - start);
        if finish < end
            && finish > start
            && (0xd800..=0xdbff).contains(&units[finish - 1])
            && (0xdc00..=0xdfff).contains(&units[finish])
        {
            if finish - start == 1 {
                finish += 1;
            } else {
                finish -= 1;
            }
        }
        let mut value = self.describe(d.clone()).public();
        value["content"] = String::from_utf16_lossy(&units[start..finish]).into();
        value["offset"] = offset.into();
        value["next_offset"] = if finish < end {
            json!(finish - begin)
        } else {
            Value::Null
        };
        value["total_chars"] = (end - begin).into();
        value["truncated"] = (finish < end).into();
        value["start_line"] = (units[..start].iter().filter(|c| **c == 10).count() + 1).into();
        value["headings"] = if offset == 0 && heading.is_none() {
            json!(&outline[..outline.len().min(100)])
        } else {
            json!([])
        };
        value["headings_truncated"] = (outline.len() > 100).into();
        Ok(value)
    }
    pub fn list_vaults(&self) -> Result<Value> {
        let mut out = vec![];
        for vault in self.vaults()? {
            let mut value = json!({"id":vault.id,"name":vault.name,"description":vault.description,"uri":resource_uri(&vault.id,""),"version":json_digest(&vault),"external":self.config.vaults.contains_key(&vault.id),"available":false,"document_count":0,"skipped_documents":0});
            if let Ok(scan) = self.scan(&vault.id) {
                value["available"] = true.into();
                value["document_count"] = scan.primary_documents().count().into();
                value["skipped_documents"] = scan.skipped.into();
            }
            out.push(value);
        }
        Ok(json!({"vaults":out}))
    }
    pub fn list_documents(
        &self,
        id: &str,
        dir: &str,
        cursor: usize,
        limit: usize,
    ) -> Result<Value> {
        safe_parts(dir, true)?;
        page_limit(limit)?;
        let scan = self.scan(id)?;
        let prefix = format!("{dir}/");
        let notes: Vec<_> = scan
            .primary_documents()
            .filter(|d| dir.is_empty() || d.relative.starts_with(&prefix))
            .collect();
        let (start, end, next) = page_bounds(notes.len(), cursor, limit);
        let documents: Vec<_> = notes[start..end]
            .iter()
            .map(|d| scan.groups[&d.uri].describe((*d).clone()).public())
            .collect();
        Ok(
            json!({"vault_uri":resource_uri(id,""),"documents":documents,"total":notes.len(),"skipped_documents":scan.skipped,"next_cursor":next}),
        )
    }
    pub fn browse(&self, id: &str, relative: &str) -> Result<Browse> {
        let vault = self.vault(id)?;
        let path = secure_path(&vault.root, relative, true)?;
        if !path.is_dir() {
            return Err(Error::new(404, "目录不存在"));
        }
        let root = open_root(&vault.root)?;
        if !relative.is_empty() {
            root.open_dir(relative)?;
        }
        let key = (id.to_string(), path.clone(), relative.to_string());
        if let Some(reads) = &self.reads
            && let Some(browse) = reads.lock().unwrap().browses.get(&key)
        {
            return Ok(browse.clone());
        }
        let scan = self.scan(id)?;
        let notes: Vec<_> = scan.primary_documents().collect();
        let entries: Vec<Result<_>> = fs::read_dir(&path)?
            .map(|entry| entry.map_err(Error::from))
            .collect();
        let known_directories = self.reads.as_ref().map(|_| {
            scan.directories
                .iter()
                .map(String::as_str)
                .collect::<HashSet<_>>()
        });
        let describe_directories = |entries: &[Result<fs::DirEntry>]| -> Result<Vec<Folder>> {
            let mut directories = vec![];
            for entry in entries {
                let entry = entry.as_ref().map_err(Clone::clone)?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if name.starts_with('.') || !entry.file_type()?.is_dir() {
                    continue;
                }
                let rel = join(relative, &name);
                if known_directories
                    .as_ref()
                    .is_some_and(|directories| !directories.contains(rel.as_str()))
                {
                    continue;
                }
                let (version, count) = snapshot_with(&vault.root, &rel, |relative, current| {
                    self.cached_digest(&vault.root, &root, relative, current)
                })?;
                let prefix = format!("{rel}/");
                let document_count = notes
                    .iter()
                    .filter(|d| d.relative.starts_with(&prefix))
                    .count();
                directories.push(Folder {
                    name,
                    relative: rel.clone(),
                    uri: resource_uri(id, &rel),
                    version,
                    file_count: count,
                    document_count,
                });
            }
            Ok(directories)
        };
        let mut directories = ordered_chunks(&entries, describe_directories)?
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        directories.sort_by(|a, b| natural_cmp(&a.name, &b.name));
        let browse = Browse {
            documents: notes
                .iter()
                .filter(|d| parent(&d.relative) == relative)
                .map(|d| scan.groups[&d.uri].describe((*d).clone()))
                .collect(),
            directories,
            total: notes.len(),
            skipped: scan.skipped,
        };
        if let Some(reads) = &self.reads {
            return Ok(reads
                .lock()
                .unwrap()
                .browses
                .entry(key)
                .or_insert(browse)
                .clone());
        }
        Ok(browse)
    }
    fn cached_digest(
        &self,
        root_path: &Path,
        root: &Dir,
        relative: &str,
        current: &Stamp,
    ) -> Result<String> {
        crate::trash::internal_path(root_path, relative)?;
        let path = root_path.join(relative);
        let key = (root_path.to_path_buf(), path);
        if cfg!(not(windows))
            && !current.identity.is_empty()
            && let Some(cached) = self
                .digests
                .lock()
                .unwrap()
                .get(&key)
                .filter(|cached| cached.stamp == *current)
        {
            return Ok(cached.hash.clone());
        }
        let mut file = root.open(relative)?.into_std();
        let before = opened_file_stamp(&file)?;
        let hash = file_digest(&mut file)?;
        let after = opened_file_stamp(&file)?;
        if cfg!(not(windows)) && !after.identity.is_empty() && before == after {
            self.digests.lock().unwrap().insert(
                key,
                CachedDigest {
                    stamp: after,
                    hash: hash.clone(),
                },
            );
        }
        Ok(hash)
    }
    pub fn entry(&self, uri: &str) -> Result<Entry> {
        let (id, rel) = parse_uri(uri)?;
        let vault = self.vault(&id)?;
        let p = secure_path(&vault.root, &rel, true)?;
        let (kind, version) = if p.is_dir() {
            ("directory", snapshot(&vault.root, &rel)?.0)
        } else {
            ("document", self.document(uri)?.version)
        };
        Ok(Entry {
            uri: resource_uri(&id, &rel),
            vault_id: id,
            name: filename(&rel).into(),
            relative: rel,
            kind: kind.into(),
            version,
        })
    }
    pub fn create_directory(&self, id: &str, directory: &str, name: &str) -> Result<()> {
        let name = name.trim();
        valid_name(name, false)?;
        let vault = self.vault(id)?;
        secure_path(&vault.root, directory, true)?;
        if collision(&vault.root, directory, name, "")? {
            return Err(Error::new(409, "当前目录已有同名文件或文件夹"));
        }
        open_root(&vault.root)?.create_dir(join(directory, name))?;
        Ok(())
    }
    pub fn create(
        &self,
        id: &str,
        title: &str,
        body: &str,
        mut meta: Metadata,
        requested: &str,
        directory: &str,
    ) -> Result<Document> {
        let title = title.trim();
        if title.is_empty() {
            return Err(Error::new(400, "标题不能为空"));
        }
        let vault = self.vault(id)?;
        secure_path(&vault.root, directory, false)?;
        let root = open_root(&vault.root)?;
        if !directory.is_empty() {
            root.create_dir_all(directory)?;
        }
        let raw = if requested.is_empty() {
            title
        } else {
            requested
        };
        let cleaned: String = raw
            .chars()
            .map(|c| {
                if "\\/:*?\"<>|".contains(c) || (c < ' ' || c == '\u{7f}') {
                    '-'
                } else {
                    c
                }
            })
            .collect();
        let cleaned = cleaned.trim().trim_start_matches('.');
        let mut base: String = cleaned.chars().take(160).collect();
        while base.len() > 240 {
            base.pop();
        }
        if base.is_empty() {
            base = "untitled".into();
        }
        valid_name(&format!("{base}.md"), true)?;
        meta.insert("title".into(), title.into());
        meta.insert("updated".into(), today().into());
        meta.entry("created").or_insert_with(|| today().into());
        let bytes = serialize(&meta, body)?;
        for n in 1.. {
            let name = if n == 1 {
                format!("{base}.md")
            } else {
                format!("{base}-{n}.md")
            };
            if collision(&vault.root, directory, &name, "")? {
                continue;
            }
            let relative = join(directory, &name);
            match write_exclusive(&vault.root, &relative, &bytes) {
                Ok(()) => {
                    return self.document_at(&vault, &relative);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
        unreachable!()
    }
    pub fn replace_bytes(
        &self,
        vault: &Vault,
        relative: &str,
        bytes: &[u8],
        version: &str,
    ) -> Result<()> {
        replace_file_bytes(&vault.root, relative, bytes, version)
    }
    pub fn update(&self, uri: &str, content: &str, version: &str) -> Result<Document> {
        let old = self.document(uri)?;
        if version.is_empty() || version != old.version {
            return Err(Error::new(409, "文档已被修改，请重新打开后再保存"));
        }
        let (mut meta, body) = parse_markdown(content)?;
        if !has_frontmatter(content) {
            meta = old.metadata.clone();
        }
        if valid_language_metadata(&old.metadata) {
            for key in ["coral_note_id", "coral_language", "coral_primary"] {
                if meta
                    .get(key)
                    .is_some_and(|v| Some(v) != old.metadata.get(key))
                {
                    return Err(Error::new(400, "语言版本关联字段不能在正文编辑中更改"));
                }
                meta.insert(key.into(), old.metadata[key].clone());
            }
        }
        meta.insert("updated".into(), today().into());
        let vault = self.vault(&old.vault_id)?;
        self.replace_bytes(&vault, &old.relative, &serialize(&meta, &body)?, version)?;
        Ok(self.describe(self.document(uri)?))
    }
    pub fn download(&self, uri: &str) -> Result<(Vec<u8>, Value)> {
        let (id, rel) = parse_uri(uri)?;
        if !is_markdown(&rel) {
            return Err(Error::new(404, "仅支持 Markdown 文档"));
        }
        let bytes = read_bytes(&self.vault(&id)?.root, &rel)?;
        let value = json!({"uri":resource_uri(&id,&rel),"vault_id":id,"filename":filename(&rel),"mime_type":"text/markdown","size_bytes":bytes.len(),"version":digest(&bytes)});
        Ok((bytes, value))
    }
}
const PARALLEL_SCAN_MIN_ENTRIES: usize = 64;

fn ordered_chunks<T: Sync, R: Send>(
    entries: &[T],
    operation: impl Fn(&[T]) -> Result<R> + Sync,
) -> Result<Vec<R>> {
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(4)
        .min(entries.len());
    if workers < 2 {
        return Ok(vec![operation(entries)?]);
    }
    std::thread::scope(|scope| {
        let operation = &operation;
        let tasks: Vec<_> = entries
            .chunks(entries.len().div_ceil(workers))
            .map(|chunk| {
                (
                    chunk,
                    std::thread::Builder::new().spawn_scoped(scope, move || operation(chunk)),
                )
            })
            .collect();
        tasks
            .into_iter()
            .map(|(chunk, task)| match task {
                Ok(task) => task.join().unwrap(),
                Err(_) => operation(chunk),
            })
            .collect()
    })
}
pub fn open_root(root: &Path) -> std::io::Result<Dir> {
    Dir::open_ambient_dir(root, ambient_authority())
}
pub fn secure_path(root: &Path, relative: &str, must_exist: bool) -> Result<PathBuf> {
    let parts = safe_parts(relative, true)?;
    let mut target = root
        .canonicalize()
        .map_err(|_| Error::new(404, "知识库暂不可用"))?;
    for (i, part) in parts.iter().enumerate() {
        target.push(part);
        match fs::symlink_metadata(&target) {
            Ok(info) => {
                if info.file_type().is_symlink() {
                    return Err(Error::new(400, "不允许访问符号链接"));
                }
                if i + 1 < parts.len() && !info.is_dir() {
                    return Err(Error::new(400, "无效的文档路径"));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && !must_exist => {}
            Err(_) => return Err(Error::new(404, "文档不存在")),
        }
    }
    Ok(target)
}
pub fn read_bytes(root: &Path, relative: &str) -> Result<Vec<u8>> {
    secure_path(root, relative, true)?;
    let mut file = open_root(root)?
        .open(relative)
        .map_err(|_| Error::new(404, "无法读取文档"))?
        .into_std();
    read_opened_bytes(&mut file)
}
fn read_opened_bytes(file: &mut fs::File) -> Result<Vec<u8>> {
    let info = file.metadata()?;
    if !info.is_file() {
        return Err(Error::new(404, "文档不存在"));
    }
    if info.len() > MAX_FILE_BYTES as u64 {
        return Err(Error::new(413, "文档超过 16 MiB 大小限制"));
    }
    let mut bytes = vec![];
    file.take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(Error::new(413, "文档超过 16 MiB 大小限制"));
    }
    Ok(bytes)
}
pub fn write_exclusive(root: &Path, relative: &str, bytes: &[u8]) -> std::io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = open_root(root)?.open_with(relative, &options)?;
    file.write_all(bytes)?;
    file.sync_all()
}
pub fn valid_name(name: &str, markdown: bool) -> Result<()> {
    if name.is_empty()
        || name.len() > 255
        || name.trim() != name
        || name.ends_with('.')
        || name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
    {
        return Err(Error::new(400, "请输入有效的名称"));
    }
    safe_parts(name, false)?;
    let stem = name.split('.').next().unwrap().to_ascii_lowercase();
    if ["con", "prn", "aux", "nul"].contains(&stem.as_str())
        || stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9')
    {
        return Err(Error::new(400, "请输入有效的名称"));
    }
    if markdown && !is_markdown(name) {
        return Err(Error::new(400, "文件名称必须保留 .md 或 .markdown 扩展名"));
    }
    Ok(())
}
pub fn collision(root: &Path, directory: &str, name: &str, except: &str) -> Result<bool> {
    let root = open_root(root)?;
    let dir = if directory.is_empty() {
        root
    } else {
        root.open_dir(directory)?
    };
    let pattern = regex::Regex::new(&format!("(?i)^{}$", regex::escape(name))).unwrap();
    for e in dir.entries()? {
        let Ok(n) = e?.file_name().into_string() else {
            continue;
        };
        if n != except && pattern.is_match(&n) {
            return Ok(true);
        }
    }
    Ok(false)
}
pub fn valid_language(language: &str) -> bool {
    language == "zh" || language == "en"
}
pub fn valid_language_metadata(meta: &Metadata) -> bool {
    meta.get("coral_note_id")
        .map(string)
        .is_some_and(valid_uuid)
        && meta
            .get("coral_language")
            .map(string)
            .is_some_and(valid_language)
        && meta.get("coral_primary").is_some_and(Value::is_boolean)
}
pub fn group_notes(documents: &[Document]) -> HashMap<String, Family> {
    let mut result = HashMap::new();
    let mut declared: BTreeMap<String, Vec<Document>> = BTreeMap::new();
    let single = |mut d: Document, issue: &str, result: &mut HashMap<String, Family>| {
        if !issue.is_empty() {
            if !d.warning.is_empty() {
                d.warning.push('；');
            }
            d.warning.push_str(issue);
        }
        result.insert(
            d.uri.clone(),
            Family {
                primary: d.clone(),
                versions: vec![d],
                grouped: false,
                issue: issue.into(),
            },
        );
    };
    for d in documents {
        if !d.grouped() {
            let issue = if d.metadata.contains_key("coral_note_id")
                || d.metadata.contains_key("coral_primary")
                || d.metadata
                    .get("coral_language")
                    .is_some_and(|v| !valid_language(string(v)))
            {
                "语言版本信息无效，当前文件单独显示"
            } else {
                ""
            };
            single(d.clone(), issue, &mut result);
        } else {
            declared
                .entry(format!(
                    "{}:{}",
                    d.vault_id,
                    string(&d.metadata["coral_note_id"]).to_lowercase()
                ))
                .or_default()
                .push(d.clone());
        }
    }
    for members in declared.into_values() {
        let mut languages = HashSet::new();
        let primaries = members
            .iter()
            .filter(|d| d.metadata["coral_primary"] == true)
            .count();
        let valid = members.len() <= 2
            && (primaries == 1 || members.len() == 1 && primaries == 0)
            && members.iter().all(|d| {
                valid_language_metadata(&d.metadata)
                    && d.warning.is_empty()
                    && languages.insert(d.language())
            });
        if !valid {
            for d in members {
                single(
                    d,
                    "语言版本关联有歧义，相关文件分别显示；请检查分组 ID、语言和主版本标记",
                    &mut result,
                );
            }
            continue;
        }
        let primary = members
            .iter()
            .find(|d| d.language() == "zh")
            .unwrap_or(&members[0])
            .clone();
        let family = Family {
            primary,
            versions: members,
            grouped: true,
            issue: String::new(),
        };
        for d in &family.versions {
            result.insert(d.uri.clone(), family.clone());
        }
    }
    result
}
pub fn page_limit(limit: usize) -> Result<()> {
    if !(1..=100).contains(&limit) {
        Err(Error::new(400, "分页参数无效"))
    } else {
        Ok(())
    }
}
pub fn page_bounds(total: usize, cursor: usize, limit: usize) -> (usize, usize, Option<usize>) {
    let start = cursor.min(total);
    let end = start + limit.min(total - start);
    (start, end, (end < total).then_some(end))
}
pub fn snapshot(root: &Path, relative: &str) -> Result<(String, usize)> {
    snapshot_with(root, relative, |relative, _| {
        crate::trash::internal_path(root, relative)?;
        file_digest(open_root(root)?.open(relative)?)
    })
}
fn file_digest(mut file: impl Read) -> Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let size = file.read(&mut buffer)?;
        if size == 0 {
            break;
        }
        hash.update(&buffer[..size]);
    }
    Ok(format!("{:x}", hash.finalize()))
}
fn snapshot_with(
    root: &Path,
    relative: &str,
    mut file_hash: impl FnMut(&str, &Stamp) -> Result<String>,
) -> Result<(String, usize)> {
    fn walk(
        root: &Path,
        rel: &Path,
        label: Option<&str>,
        parts: &mut Vec<Value>,
        count: &mut usize,
        file_hash: &mut impl FnMut(&str, &Stamp) -> Result<String>,
    ) -> Result<()> {
        let path = root.join(rel);
        #[cfg(windows)]
        let direct = crate::windows_stamp::file_stamp(&path)
            .map(|current| ("file", true, Stamp::from(current)));
        #[cfg(not(windows))]
        let direct: Option<(&str, bool, Stamp)> = None;
        let (kind, is_file, current) = match direct {
            Some(current) => current,
            None => {
                let info = fs::symlink_metadata(&path)?;
                let kind = if info.is_dir() {
                    "directory"
                } else if info.file_type().is_symlink() {
                    "symlink"
                } else {
                    "file"
                };
                (kind, info.is_file(), stamp(&info))
            }
        };
        let hash = if is_file {
            match label {
                Some(label) => file_hash(label, &current)?,
                None => file_digest(open_root(root)?.open(rel)?)?,
            }
        } else {
            String::new()
        };
        let modified = current
            .modified
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|t| t.as_nanos().to_string())
            .unwrap_or_default();
        let name = label.map_or_else(
            || json!({"path_bytes": rel.as_os_str().as_encoded_bytes()}),
            |label| json!(label),
        );
        parts.push(json!([name, kind, current.size, modified, hash]));
        if kind == "directory" {
            let mut entries = fs::read_dir(&path)?.collect::<std::io::Result<Vec<_>>>()?;
            entries.sort_by_key(|e| e.file_name());
            for e in entries {
                let name = e.file_name();
                let label = label.and_then(|parent| name.to_str().map(|name| join(parent, name)));
                walk(
                    root,
                    &rel.join(name),
                    label.as_deref(),
                    parts,
                    count,
                    file_hash,
                )?;
            }
        } else {
            *count += 1;
        }
        Ok(())
    }
    let mut parts = vec![];
    let mut count = 0;
    walk(
        root,
        Path::new(relative),
        Some(relative),
        &mut parts,
        &mut count,
        &mut file_hash,
    )?;
    Ok((json_digest(&parts), count))
}

pub fn replace_file_bytes(
    root_path: &Path,
    relative: &str,
    bytes: &[u8],
    version: &str,
) -> Result<()> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(Error::new(413, "文档超过 16 MiB 大小限制"));
    }
    secure_path(root_path, relative, true)?;
    let old = read_bytes(root_path, relative)?;
    if version.is_empty() || digest(&old) != version {
        return Err(Error::new(409, "文档已被修改，请重新打开后再保存"));
    }
    let root = open_root(root_path)?;
    let backup_dir = join(".coral-backups", &new_id());
    if root
        .symlink_metadata(".coral-backups")
        .is_ok_and(|m| !m.is_dir() || m.is_symlink())
    {
        return Err(Error::new(400, "文档备份目录不可用"));
    }
    root.create_dir_all(&backup_dir)?;
    let backup = join(&backup_dir, filename(relative));
    let temporary = join(parent(relative), &format!(".coral-{}.tmp", new_id()));
    write_exclusive(root_path, &temporary, bytes)?;
    let result = (|| {
        root.set_permissions(&temporary, root.metadata(relative)?.permissions())?;
        #[cfg(test)]
        crate::recovery_tests::apply_failure(root_path, "before-file-replace")?;
        if digest(&read_bytes(root_path, relative)?) != version {
            return Err(Error::new(409, "文档已被修改，请重新打开后再保存"));
        }
        #[cfg(test)]
        crate::recovery_tests::apply_failure(root_path, "before-file-backup")?;
        root.rename(relative, &root, &backup)?;
        #[cfg(test)]
        crate::recovery_tests::apply_failure(root_path, "after-file-backup")?;
        let mut captured = vec![];
        root.open(&backup)?.read_to_end(&mut captured)?;
        if digest(&captured) != version {
            let _ = root.hard_link(&backup, &root, relative);
            return Err(Error::new(409, "文档已被修改，原文件已保留，请重新打开"));
        }
        if let Err(e) = root.hard_link(&temporary, &root, relative) {
            let _ = root.hard_link(&backup, &root, relative);
            return Err(if e.kind() == std::io::ErrorKind::AlreadyExists {
                Error::new(409, "文档已被其他程序写入，原文件备份已保留，请重新打开")
            } else {
                e.into()
            });
        }
        Ok(())
    })();
    let _ = root.remove_file(&temporary);
    result
}

#[cfg(test)]
#[path = "vault_cache_tests.rs"]
mod cache_tests;
