use crate::{
    Error, Result,
    config::{Config, valid_id, valid_vault_name},
    content::*,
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
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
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
    pub raw: String,
    #[serde(skip)]
    pub body: String,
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
        let mut versions = self.versions.clone();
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
#[derive(Clone)]
pub struct Scan {
    pub documents: Vec<Document>,
    pub directories: Vec<String>,
    pub skipped: usize,
    pub groups: HashMap<String, Family>,
}
impl Scan {
    pub fn notes(&self) -> Vec<Document> {
        self.documents
            .iter()
            .filter_map(|d| {
                self.groups
                    .get(&d.uri)
                    .filter(|f| f.primary.uri == d.uri)
                    .map(|f| f.describe(d.clone()))
            })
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
#[derive(Clone)]
struct CachedDocument {
    stamp: Stamp,
    document: Document,
}
pub struct Registry {
    pub config: Arc<Config>,
    cache: Arc<Mutex<HashMap<PathBuf, CachedDocument>>>,
    scans: Option<Mutex<HashMap<String, Scan>>>,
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
            scans: None,
        })
    }
    pub fn scoped(&self, read_only: bool) -> Self {
        Self {
            config: self.config.clone(),
            cache: self.cache.clone(),
            scans: read_only.then(|| Mutex::new(HashMap::new())),
        }
    }
    pub fn vaults(&self) -> Result<Vec<Vault>> {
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
        let before = fs::metadata(&target)?;
        if !before.is_file() {
            return Err(Error::new(404, "文档不存在"));
        }
        self.load_document(vault, relative, target, &before)
    }
    fn load_document(
        &self,
        vault: &Vault,
        relative: &str,
        target: PathBuf,
        before: &fs::Metadata,
    ) -> Result<Document> {
        let current = stamp(before);
        let bytes = if cfg!(unix) {
            None
        } else {
            Some(read_bytes(&vault.root, relative)?)
        };
        if let Some(cached) = self.cache.lock().unwrap().get(&target).filter(|c| {
            c.stamp == current
                && bytes
                    .as_ref()
                    .is_none_or(|bytes| digest(bytes) == c.document.version)
        }) {
            return Ok(cached.document.clone());
        }
        let bytes = match bytes {
            Some(bytes) => bytes,
            None => read_bytes(&vault.root, relative)?,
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
        let d = Document {
            uri: resource_uri(&vault.id, relative),
            vault_id: vault.id.clone(),
            relative: relative.into(),
            title,
            version: digest(raw.as_bytes()),
            size_bytes: raw.len(),
            raw,
            body,
            metadata,
            warning,
            note_uri: String::new(),
            language: String::new(),
            note_version: String::new(),
            language_versions: vec![],
            language_info_incomplete: false,
            language_info_error: String::new(),
            search_index: Arc::new(OnceLock::new()),
        };
        self.cache.lock().unwrap().insert(
            target,
            CachedDocument {
                stamp: current,
                document: d.clone(),
            },
        );
        Ok(d)
    }
    pub fn scan(&self, id: &str) -> Result<Scan> {
        if let Some(scans) = &self.scans
            && let Some(scan) = scans.lock().unwrap().get(id)
        {
            return Ok(scan.clone());
        }
        let vault = self.vault(id)?;
        let mut scan = Scan {
            documents: vec![],
            directories: vec![String::new()],
            skipped: 0,
            groups: HashMap::new(),
        };
        self.scan_dir(&vault, "", &mut scan)?;
        scan.documents.sort_by(|a, b| {
            if parent(&a.relative) == parent(&b.relative)
                && is_index(&a.relative) != is_index(&b.relative)
            {
                is_index(&b.relative).cmp(&is_index(&a.relative))
            } else {
                natural_cmp(&a.relative, &b.relative)
            }
        });
        scan.groups = group_notes(&scan.documents);
        if let Some(scans) = &self.scans {
            scans.lock().unwrap().insert(id.into(), scan.clone());
        }
        Ok(scan)
    }
    fn scan_dir(&self, vault: &Vault, relative: &str, scan: &mut Scan) -> Result<()> {
        let base = secure_path(&vault.root, relative, true)?;
        let root = open_root(&vault.root)?;
        let directory = if relative.is_empty() {
            root
        } else {
            root.open_dir(relative)?
        };
        let mut entries = directory.entries()?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by(|a, b| {
            natural_cmp(
                &a.file_name().to_string_lossy(),
                &b.file_name().to_string_lossy(),
            )
        });
        for e in entries {
            let name = e.file_name().to_string_lossy().into_owned();
            let kind = e.file_type()?;
            if name.starts_with('.') || kind.is_symlink() {
                continue;
            }
            let rel = join(relative, &name);
            if kind.is_dir() {
                scan.directories.push(rel.clone());
                self.scan_dir(vault, &rel, scan)?;
            } else if kind.is_file() && is_markdown(&rel) {
                let document = (|| {
                    safe_parts(&rel, false)?;
                    let target = base.join(&name);
                    let info = fs::symlink_metadata(&target)?;
                    if !info.is_file() {
                        return Err(Error::new(404, "文档不存在"));
                    }
                    self.load_document(vault, &rel, target, &info)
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
        let groups = if d.grouped() {
            let scan = self.scan(&d.vault_id)?;
            if scan.skipped > 0 {
                return Err(Error::new(
                    409,
                    "部分笔记无法读取，不能确认完整的语言版本关联，请修复后重试",
                ));
            }
            scan.groups
        } else {
            group_notes(std::slice::from_ref(&d))
        };
        let family = groups
            .get(&d.uri)
            .cloned()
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
                value["document_count"] = scan.notes().len().into();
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
        let notes: Vec<_> = scan
            .notes()
            .into_iter()
            .filter(|d| dir.is_empty() || d.relative.starts_with(&format!("{dir}/")))
            .map(|d| d.public())
            .collect();
        let (start, end, next) = page_bounds(notes.len(), cursor, limit);
        Ok(
            json!({"vault_uri":resource_uri(id,""),"documents":notes[start..end],"total":notes.len(),"skipped_documents":scan.skipped,"next_cursor":next}),
        )
    }
    pub fn browse(&self, id: &str, relative: &str) -> Result<Browse> {
        let vault = self.vault(id)?;
        let path = secure_path(&vault.root, relative, true)?;
        if !path.is_dir() {
            return Err(Error::new(404, "目录不存在"));
        }
        let scan = self.scan(id)?;
        let notes = scan.notes();
        let mut directories = vec![];
        for entry in fs::read_dir(&path)? {
            let e = entry?;
            let name = e.file_name().to_string_lossy().into_owned();
            if !name.starts_with('.') && e.file_type()?.is_dir() {
                let rel = join(relative, &name);
                let (version, count) = snapshot(&vault.root, &rel)?;
                let document_count = notes
                    .iter()
                    .filter(|d| d.relative.starts_with(&format!("{rel}/")))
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
        }
        directories.sort_by(|a, b| natural_cmp(&a.name, &b.name));
        Ok(Browse {
            documents: notes
                .iter()
                .filter(|d| parent(&d.relative) == relative)
                .cloned()
                .collect(),
            directories,
            total: notes.len(),
            skipped: scan.skipped,
        })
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
                    self.history(
                        &vault,
                        std::slice::from_ref(&relative),
                        &format!("页面：新建 {title}"),
                    );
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
        self.history(
            &vault,
            std::slice::from_ref(&old.relative),
            &format!("页面：编辑 {}", old.title),
        );
        Ok(self.describe(self.document(uri)?))
    }
    pub fn history(&self, vault: &Vault, paths: &[String], message: &str) {
        let git = |args: &[String]| -> bool {
            let Ok(mut child) = Command::new("git")
                .args(["-c", "user.name=coral", "-c", "user.email=coral@local"])
                .args(args)
                .current_dir(&vault.root)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            else {
                return false;
            };
            let start = std::time::Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => return status.success(),
                    Ok(None) if start.elapsed().as_secs() < 5 => {
                        std::thread::sleep(std::time::Duration::from_millis(25))
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return false;
                    }
                }
            }
        };
        if !vault.root.join(".git").exists() {
            if !git(&["init".into(), "-q".into()]) {
                return;
            }
            let _ = write_exclusive(
                &vault.root,
                ".gitignore",
                b"*.tmp\n.trash/\n.coral-backups/\n.obsidian/workspace*.json\n",
            );
        }
        let mut add = vec!["add".into(), "-A".into(), "--".into()];
        add.extend_from_slice(paths);
        if !git(&add) {
            return;
        }
        let mut commit = vec![
            "commit".into(),
            "-q".into(),
            "--only".into(),
            "--author".into(),
            "coral-user <coral-user@coral>".into(),
            "-m".into(),
            message.into(),
            "--".into(),
        ];
        commit.extend_from_slice(paths);
        git(&commit);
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
    let file = open_root(root)?
        .open(relative)
        .map_err(|_| Error::new(404, "无法读取文档"))?;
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
        let n = e?.file_name().to_string_lossy().into_owned();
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
    fn walk(root: &Path, rel: &str, parts: &mut Vec<Value>, count: &mut usize) -> Result<()> {
        let path = root.join(rel);
        let info = fs::symlink_metadata(&path)?;
        let kind = if info.is_dir() {
            "directory"
        } else if info.file_type().is_symlink() {
            "symlink"
        } else {
            "file"
        };
        let hash = if info.is_file() {
            crate::trash::internal_path(root, rel)?;
            let mut file = open_root(root)?.open(rel)?;
            let mut hash = Sha256::new();
            let mut buffer = [0; 64 * 1024];
            loop {
                let size = file.read(&mut buffer)?;
                if size == 0 {
                    break;
                }
                hash.update(&buffer[..size]);
            }
            format!("{:x}", hash.finalize())
        } else {
            String::new()
        };
        let modified = info
            .modified()
            .ok()
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|t| t.as_nanos().to_string())
            .unwrap_or_default();
        parts.push(json!([rel, kind, info.len(), modified, hash]));
        if info.is_dir() {
            let mut entries = fs::read_dir(&path)?.collect::<std::io::Result<Vec<_>>>()?;
            entries.sort_by_key(|e| e.file_name());
            for e in entries {
                walk(
                    root,
                    &join(rel, &e.file_name().to_string_lossy()),
                    parts,
                    count,
                )?;
            }
        } else {
            *count += 1;
        }
        Ok(())
    }
    let mut parts = vec![];
    let mut count = 0;
    walk(root, relative, &mut parts, &mut count)?;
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
        if digest(&read_bytes(root_path, relative)?) != version {
            return Err(Error::new(409, "文档已被修改，请重新打开后再保存"));
        }
        root.rename(relative, &root, &backup)?;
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
