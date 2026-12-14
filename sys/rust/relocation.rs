use crate::{
    Error, Result,
    content::*,
    languages::recovery_error,
    markdown::{
        Links, clean_path, decode_candidates, external_target, image_mime, protected_source,
        strip_extension,
    },
    trash::{internal_path, read_json, save_json, transfer_file},
    vault::*,
};
use pulldown_cmark::{Event, LinkType, Parser, Tag};
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    path::Path,
    sync::LazyLock,
};
#[cfg(test)]
#[path = "relocation_http_tests.rs"]
mod http_tests;

pub struct Destination {
    pub start: usize,
    pub end: usize,
    pub target: String,
    pub kind: &'static str,
    pub located: bool,
}
fn scan_destination(raw: &str, mut start: usize) -> Option<(usize, usize)> {
    let bytes = raw.as_bytes();
    while start < bytes.len() && bytes[start].is_ascii_whitespace() {
        start += 1;
    }
    if start >= bytes.len() {
        return None;
    }
    if bytes[start] == b'<' {
        return raw[start + 1..]
            .find('>')
            .map(|end| (start + 1, start + 1 + end));
    }
    let (mut depth, mut i) = (0, start);
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                if depth == 0 {
                    return Some((start, i));
                }
                depth -= 1;
            }
            b'\n' | b'\r' | b' ' | b'\t' => return (i > start).then_some((start, i)),
            _ => {}
        }
        i += 1;
    }
    (i > start).then_some((start, i))
}
fn source_fragment<'a>(source: &'a str, fragment: &'a str) -> &'a str {
    for (start, _) in source.match_indices('#') {
        let candidate = &source[start..];
        if candidate == fragment {
            return candidate;
        }
        let link = format!("[link](<{candidate}>)");
        if Parser::new(&link).any(|event| matches!(event, Event::Start(Tag::Link { dest_url, .. }) if dest_url.as_ref() == fragment)) {
            return candidate;
        }
    }
    fragment
}
pub fn source_destinations(raw: &str) -> Vec<Destination> {
    static WIKI: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(!?)\[\[([^\]|\r\n]+)(?:\|[^\]\r\n]*)?\]\]").unwrap());
    static DEFINITION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?m)^[ \t]*(?:>[ \t]*)*(?:[-+*][ \t]+)?\[([^\]\r\n]+)\]:[ \t]*(?:\r?\n[ \t]*)?",
        )
        .unwrap()
    });
    let mask = protected_source(raw);
    let mut out = vec![];
    let mut unlocated = vec![];
    let mut occupied = HashSet::new();
    let mut used: BTreeMap<usize, (usize, String, bool)> = BTreeMap::new();
    for caps in WIKI.captures_iter(raw) {
        let full = caps.get(0).unwrap();
        if mask[full.start()] {
            continue;
        }
        let span = caps.get(2).unwrap();
        let trimmed = span.as_str().trim();
        let start = span.start() + span.as_str().len() - span.as_str().trim_start().len();
        out.push(Destination {
            start,
            end: start + trimmed.len(),
            target: trimmed.into(),
            kind: if caps[1].is_empty() {
                "wiki"
            } else {
                "wiki-image"
            },
            located: true,
        });
        occupied.extend(full.start()..full.end());
    }
    let mut parser = Parser::new(raw).into_offset_iter();
    while let Some((event, range)) = parser.next() {
        let (link_type, target, id, image) = match event {
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                id,
                ..
            }) => (link_type, dest_url, id, false),
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                id,
                ..
            }) => (link_type, dest_url, id, true),
            _ => continue,
        };
        if mask.get(range.start).copied().unwrap_or(true) || occupied.contains(&range.start) {
            continue;
        }
        if matches!(
            link_type,
            LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut
        ) {
            if let Some(definition) = parser.reference_definitions().get(&id) {
                used.entry(definition.span.start)
                    .and_modify(|entry| entry.2 |= image)
                    .or_insert((definition.span.end, target.into_string(), image));
            }
            continue;
        }
        if matches!(link_type, LinkType::Autolink) {
            out.push(Destination {
                start: range.start + 1,
                end: range.end - 1,
                target: target.into_string(),
                kind: "link",
                located: true,
            });
            continue;
        }
        let segment = &raw[range.clone()];
        let bytes = segment.as_bytes();
        let mut depth = 0;
        let mut closing = None;
        let mut i = usize::from(image);
        while i < bytes.len() {
            match bytes[i] {
                b'\\' => {
                    i += 2;
                    continue;
                }
                b'[' => depth += 1,
                b']' => {
                    depth -= 1;
                    if depth == 0 {
                        closing = Some(i);
                        break;
                    }
                }
                _ => {}
            }
            i += 1;
        }
        if let Some(close) = closing
            && bytes.get(close + 1) == Some(&b'(')
            && let Some((start, end)) = scan_destination(raw, range.start + close + 2)
        {
            out.push(Destination {
                start,
                end,
                target: target.into_string(),
                kind: if image { "image" } else { "link" },
                located: true,
            });
            continue;
        }
        if !target.is_empty() {
            unlocated.push(Destination {
                start: 0,
                end: 0,
                target: target.into_string(),
                kind: if image { "image" } else { "link" },
                located: false,
            });
        }
    }
    for (definition_start, (definition_end, target, image)) in used {
        let source = &raw[definition_start..definition_end];
        let span = DEFINITION
            .find(source)
            .filter(|definition| definition.start() == 0 && !mask[definition_start])
            .and_then(|definition| scan_destination(source, definition.end()))
            .filter(|&(start, end)| {
                let Some(destination) = source.get(start..end) else {
                    return false;
                };
                let link = format!("[link](<{destination}>)");
                Parser::new(&link).into_offset_iter().any(|(event, range)| {
                    range == (0..link.len())
                        && matches!(event, Event::Start(Tag::Link { dest_url, .. }) if dest_url.as_ref() == target)
                })
            });
        let kind = if image && !image_mime(target.split('#').next().unwrap_or("")).is_empty() {
            "image"
        } else {
            "link"
        };
        if let Some((start, end)) = span {
            out.push(Destination {
                start: definition_start + start,
                end: definition_start + end,
                target,
                kind,
                located: true,
            });
        } else {
            unlocated.push(Destination {
                start: 0,
                end: 0,
                target,
                kind,
                located: false,
            });
        }
    }
    out.sort_by_key(|destination| destination.start);
    out.dedup_by_key(|destination| destination.start);
    out.extend(unlocated);
    out
}
#[derive(Clone)]
struct Change {
    original: Document,
    relative: String,
    raw: String,
    attempted: bool,
    applied: bool,
}
fn encoded_path(path: &str) -> String {
    path.split('/')
        .map(|p| {
            encode_uri(p)
                .replace('!', "%21")
                .replace('\'', "%27")
                .replace('(', "%28")
                .replace(')', "%29")
                .replace('*', "%2A")
        })
        .collect::<Vec<_>>()
        .join("/")
}
fn wiki_path(path: &str) -> String {
    path.chars()
        .map(|c| {
            if "%#[]|".contains(c) {
                format!("%{:02X}", c as u32)
            } else {
                c.to_string()
            }
        })
        .collect()
}
fn relative_path(from: &str, to: &str) -> String {
    let a: Vec<_> = from.split('/').filter(|s| !s.is_empty()).collect();
    let b: Vec<_> = to.split('/').filter(|s| !s.is_empty()).collect();
    let mut common = 0;
    while common < a.len() && common < b.len() && a[common] == b[common] {
        common += 1;
    }
    let mut parts = vec![".."; a.len() - common];
    parts.extend_from_slice(&b[common..]);
    if parts.is_empty() {
        ".".into()
    } else {
        parts.join("/")
    }
}
fn rewrite_links(
    documents: &[Document],
    mapping: &BTreeMap<String, String>,
    files: &HashSet<String>,
) -> Result<(Vec<Change>, Vec<Value>)> {
    let relocated: Vec<_> = documents
        .iter()
        .map(|d| {
            let mut after = d.clone();
            if let Some(next) = mapping.get(&d.relative) {
                after.relative = next.clone();
                after.uri = resource_uri(&d.vault_id, next);
            }
            after
        })
        .collect();
    let original_links = Links::new(documents);
    let relocated_links = Links::new(&relocated);
    let relocated_files: HashSet<_> = files.iter().map(|path| mapping[path].as_str()).collect();
    let mut changes = vec![];
    let mut unresolved = vec![];
    for (index, document) in documents.iter().enumerate() {
        let after = &relocated[index];
        let mut edits = vec![];
        for destination in source_destinations(&document.raw) {
            let target = &destination.target;
            let wiki = destination.kind.starts_with("wiki");
            let image = destination.kind.ends_with("image");
            let (pathname, mut fragment) = if destination.kind == "wiki-image" {
                (target.as_str(), "")
            } else {
                target
                    .split_once('#')
                    .map_or((target.as_str(), ""), |(p, f)| {
                        (p, &target[p.len()..p.len() + f.len() + 1])
                    })
            };
            if destination.located && !fragment.is_empty() {
                let source = &document.raw[destination.start..destination.end];
                fragment = source_fragment(source, fragment);
            }
            let mut report = |reason: &str| {
                let value = json!({"uri":after.uri,"target":target,"reason":reason});
                if !unresolved.contains(&value) {
                    unresolved.push(value);
                }
            };
            let mut replacement = String::new();
            if wiki && !image {
                let Some(original) = original_links.resolve(target, Some(document), false) else {
                    report("目标不存在或名称不唯一");
                    continue;
                };
                let next = mapping
                    .get(&original.relative)
                    .unwrap_or(&original.relative);
                let expected = resource_uri(&document.vault_id, next);
                if relocated_links
                    .resolve(target, Some(after), false)
                    .is_none_or(|d| d.uri != expected)
                {
                    replacement = format!(
                        "{}{fragment}",
                        wiki_path(if is_markdown(pathname) {
                            next
                        } else {
                            strip_extension(next)
                        })
                    );
                    if relocated_links
                        .resolve(&replacement, Some(after), false)
                        .is_none_or(|d| d.uri != expected)
                    {
                        return Err(Error::new(
                            409,
                            format!("无法明确保持 Wiki 链接目标，尚未整理：{}", document.uri),
                        ));
                    }
                }
            } else if !wiki && pathname.to_lowercase().starts_with("coral://") {
                let Ok((id, rel)) = parse_uri(pathname) else {
                    report("Coral 链接格式无效");
                    continue;
                };
                if id != document.vault_id {
                    continue;
                }
                let Some(next) = mapping.get(&rel) else {
                    report("目标不存在");
                    continue;
                };
                if next != &rel {
                    replacement = format!("{}{fragment}", resource_uri(&id, next));
                }
            } else {
                if pathname.is_empty() || external_target(pathname) {
                    continue;
                }
                let decoded = if wiki {
                    pathname.to_string()
                } else {
                    percent_encoding::percent_decode_str(pathname)
                        .decode_utf8()
                        .map_err(|_| Error::new(400, "链接编码无效"))?
                        .into_owned()
                };
                if image && image_mime(&decoded).is_empty() || !image && !is_markdown(&decoded) {
                    continue;
                }
                let mut original_path = clean_path(&join(parent(&document.relative), &decoded));
                if !image {
                    let Some(original) = original_links.resolve(pathname, Some(document), true)
                    else {
                        report("目标不存在");
                        continue;
                    };
                    original_path = original.relative.clone();
                } else if wiki {
                    for candidate in decode_candidates(pathname) {
                        let p = clean_path(&join(parent(&document.relative), &candidate));
                        if files.contains(&p) {
                            original_path = p;
                            break;
                        }
                    }
                }
                if safe_parts(&original_path, false).is_err() {
                    report("目标超出知识库或使用受保护路径");
                    continue;
                }
                let Some(next) = mapping.get(&original_path) else {
                    report("目标不存在");
                    continue;
                };
                if image && !files.contains(&original_path) {
                    report("目标不存在");
                    continue;
                }
                let current = clean_path(&join(parent(&after.relative), &decoded));
                if &current != next {
                    let relative = relative_path(parent(&after.relative), next);
                    replacement = format!(
                        "{}{fragment}",
                        if wiki {
                            wiki_path(&relative)
                        } else {
                            encoded_path(&relative)
                        }
                    );
                }
                if wiki && image {
                    let target = if replacement.is_empty() {
                        pathname
                    } else {
                        &replacement
                    };
                    let resolved = decode_candidates(target)
                        .iter()
                        .map(|candidate| clean_path(&join(parent(&after.relative), candidate)))
                        .find(|candidate| {
                            Path::new(candidate).ancestors().any(|path| {
                                path.to_str()
                                    .is_some_and(|path| relocated_files.contains(path))
                            })
                        });
                    if resolved.as_ref() != Some(next) {
                        return Err(Error::new(
                            409,
                            format!("无法明确保持 Wiki 图片目标，尚未整理：{}", document.uri),
                        ));
                    }
                }
            }
            if !replacement.is_empty() && replacement != *target {
                if !destination.located {
                    return Err(Error::new(
                        409,
                        format!("无法准确定位受影响的链接，尚未整理：{}", document.uri),
                    ));
                }
                edits.push((destination.start, destination.end, replacement));
            }
        }
        edits.sort_by_key(|a| std::cmp::Reverse(a.0));
        let mut raw = document.raw.to_string();
        let mut last = raw.len() + 1;
        for (start, end, value) in edits {
            if end > last {
                return Err(Error::new(
                    409,
                    format!("无法准确定位受影响的链接，尚未整理：{}", document.uri),
                ));
            }
            raw.replace_range(start..end, &value);
            last = start;
        }
        if raw != document.raw.as_ref() {
            if raw.len() > MAX_FILE_BYTES {
                return Err(Error::new(413, "更新链接后文档超过 16 MiB 大小限制"));
            }
            changes.push(Change {
                original: document.clone(),
                relative: after.relative.clone(),
                raw,
                attempted: false,
                applied: false,
            });
        }
    }
    Ok((changes, unresolved))
}
#[derive(Clone, PartialEq)]
struct InventoryItem {
    directory: bool,
    symbolic: bool,
    version: String,
}
fn inventory_item(root: &Path, relative: &str, info: fs::FileType) -> Result<InventoryItem> {
    let version = if info.is_symlink() {
        fs::read_link(root.join(relative))?
            .to_string_lossy()
            .into_owned()
    } else if info.is_file() {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        let mut file = open_root(root)?.open(relative)?;
        let mut buf = [0u8; 65536];
        loop {
            let size = file.read(&mut buf)?;
            if size == 0 {
                break;
            }
            hash.update(&buf[..size]);
        }
        format!("{:x}", hash.finalize())
    } else {
        String::new()
    };
    Ok(InventoryItem {
        directory: info.is_dir(),
        symbolic: info.is_symlink(),
        version,
    })
}
fn inventory(root: &Path, paths: Option<(&str, &str)>) -> Result<BTreeMap<String, InventoryItem>> {
    fn walk(root: &Path, relative: &str, out: &mut BTreeMap<String, InventoryItem>) -> Result<()> {
        let mut entries =
            fs::read_dir(root.join(relative))?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e
                .file_name()
                .into_string()
                .map_err(|_| Error::new(409, "目录含非 UTF-8 文件名，请先在文件系统中重命名"))?;
            if relative.is_empty()
                && [".git", ".obsidian", ".coral-backups", ".trash"].contains(&name.as_str())
                || name.starts_with(".coral-") && name.ends_with(".tmp")
            {
                continue;
            }
            let rel = join(relative, &name);
            let info = e.file_type()?;
            let directory = info.is_dir();
            out.insert(rel.clone(), inventory_item(root, &rel, info)?);
            if directory {
                walk(root, &rel, out)?;
            }
        }
        Ok(())
    }
    let mut result = BTreeMap::new();
    if let Some((from, to)) = paths {
        for relative in [from, to] {
            match fs::symlink_metadata(root.join(relative)) {
                Ok(info) => {
                    result.insert(
                        relative.to_string(),
                        inventory_item(root, relative, info.file_type())?,
                    );
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        return Ok(result);
    }
    walk(root, "", &mut result)?;
    Ok(result)
}
impl Registry {
    pub fn rename(
        &self,
        uri: &str,
        name: &str,
        version: &str,
        note_version: &str,
        update_links: bool,
    ) -> Result<Value> {
        let entry = self.entry(uri)?;
        valid_name(name, entry.kind == "document")?;
        self.relocate(
            uri,
            &join(parent(&entry.relative), name),
            version,
            note_version,
            update_links,
            true,
        )
    }
    pub fn relocate(
        &self,
        uri: &str,
        destination: &str,
        version: &str,
        note_version: &str,
        update_links: bool,
        rename: bool,
    ) -> Result<Value> {
        let entry = self.entry(uri)?;
        if version.is_empty() || entry.version != version {
            return Err(Error::new(409, "内容已修改，请刷新后重试"));
        }
        safe_parts(destination, false)?;
        valid_name(filename(destination), entry.kind == "document")?;
        if entry.kind == "directory" && destination.starts_with(&format!("{}/", entry.relative)) {
            return Err(Error::new(400, "不能移动到自身目录内"));
        }
        let vault = self.vault(&entry.vault_id)?;
        if entry.kind == "directory" {
            let target = secure_path(&vault.root, &entry.relative, true)?;
            for v in self.vaults()? {
                if v.root.canonicalize().is_ok_and(|p| p.starts_with(&target)) {
                    return Err(Error::new(
                        400,
                        "不能整理知识库根目录或包含其他知识库的目录",
                    ));
                }
            }
        }
        let mut moves = BTreeMap::from([(entry.relative.clone(), destination.to_string())]);
        let mut versions = BTreeMap::from([(entry.relative.clone(), entry.version.clone())]);
        let mut destination = destination.to_string();
        if entry.kind == "document" {
            let family = self.family(uri)?;
            if !note_version.is_empty() && note_version != family.signature() {
                return Err(Error::new(409, "笔记的语言版本已变化，请刷新后重试"));
            }
            if !family.issue.is_empty() {
                return Err(Error::new(409, family.issue));
            }
            for document in &family.versions {
                versions
                    .entry(document.relative.clone())
                    .or_insert_with(|| document.version.clone());
            }
            if family.versions.len() > 1 {
                for d in &family.versions {
                    let next = if rename {
                        let name = if d.uri == family.primary.uri {
                            filename(&destination).into()
                        } else {
                            format!(
                                "{}.{}.{}",
                                stem(filename(&destination)),
                                d.language(),
                                destination.rsplit('.').next().unwrap()
                            )
                        };
                        valid_name(&name, true)?;
                        join(parent(&d.relative), &name)
                    } else {
                        join(parent(&destination), filename(&d.relative))
                    };
                    moves.insert(d.relative.clone(), next);
                }
                destination = moves[&entry.relative].clone();
            }
        }
        for (from, to) in &moves {
            let directory = secure_path(&vault.root, parent(to), true)?;
            if !directory.is_dir() {
                return Err(Error::new(400, "目标位置不是文件夹"));
            }
            let except = if parent(from) == parent(to) {
                filename(from)
            } else {
                ""
            };
            if collision(&vault.root, parent(to), filename(to), except)? {
                return Err(Error::new(409, "目标位置已有同名文件或文件夹"));
            }
        }
        #[cfg(test)]
        crate::recovery_tests::apply_failure(&vault.root, "before-relocation-inventory")?;
        let paths = (!update_links && entry.kind == "document" && moves.len() == 1)
            .then_some((entry.relative.as_str(), destination.as_str()));
        let inspect = || inventory(&vault.root, paths);
        let all = inspect()?;
        if entry.kind == "document"
            && versions
                .iter()
                .any(|(path, version)| all.get(path).is_none_or(|item| &item.version != version))
        {
            return Err(Error::new(409, "整理前文件已变化，请刷新后重试"));
        }
        let mut mapping = BTreeMap::new();
        let mut files = HashSet::new();
        for (rel, item) in &all {
            let next = if let Some(next) = moves.get(rel) {
                next.clone()
            } else if entry.kind == "directory" && rel.starts_with(&format!("{}/", entry.relative))
            {
                format!("{}{}", destination, &rel[entry.relative.len()..])
            } else {
                rel.clone()
            };
            mapping.insert(rel.clone(), next);
            if !item.directory && !item.symbolic {
                files.insert(rel.clone());
            }
        }
        let (mut changes, unresolved) = if update_links {
            let scan = self.scan(&vault.id)?;
            if scan.skipped > 0 || scan.documents.iter().any(|d| !d.warning.is_empty()) {
                return Err(Error::new(
                    409,
                    "部分笔记无法完整读取或 YAML 属性无效，尚未整理；请先修复后重试",
                ));
            }
            rewrite_links(&scan.documents, &mapping, &files)?
        } else {
            (vec![], vec![])
        };
        let op = new_id();
        let folder = join(".coral-backups", &op);
        internal_path(&vault.root, &folder)?;
        let root = open_root(&vault.root)?;
        root.create_dir_all(&folder)?;
        let state_file = join(&folder, "state.json");
        let mut state = json!({"status":"prepared","operation_id":op,"moves":moves,"changes":[]});
        for (index, change) in changes.iter().enumerate() {
            write_exclusive(
                &vault.root,
                &join(&folder, &format!("{index}.md")),
                change.original.raw.as_bytes(),
            )?;
        }
        save_json(&vault.root, &state_file, &state)?;
        let mut expected = all.clone();
        let mut completed: Vec<(String, String, String)> = vec![];
        let result = (|| {
            if inspect()? != all {
                return Err(Error::new(409, "整理前文件已变化，请刷新后重试"));
            }
            for (from, to) in &moves {
                if from == to {
                    continue;
                }
                if entry.kind == "directory" {
                    rename_directory(&root, from, to)?;
                } else {
                    #[cfg(test)]
                    crate::recovery_tests::apply_failure(
                        &vault.root,
                        "before-relocation-transfer",
                    )?;
                    transfer_file(&vault.root, from, to, &all[from].version)?;
                }
                completed.push((from.clone(), to.clone(), all[from].version.clone()));
                for (original, item) in all.iter().filter(|(relative, _)| {
                    *relative == from
                        || entry.kind == "directory" && relative.starts_with(&format!("{from}/"))
                }) {
                    expected.remove(original);
                    expected.insert(mapping[original].clone(), item.clone());
                }
            }
            #[cfg(test)]
            http_tests::apply_external_edit(&vault.root);
            if inspect()? != expected {
                return Err(Error::new(409, "整理期间发生外部修改，内容已保留"));
            }
            state["status"] = "applying".into();
            save_json(&vault.root, &state_file, &state)?;
            for change in &mut changes {
                change.attempted = true;
                #[cfg(test)]
                crate::recovery_tests::apply_failure(&vault.root, "before-replace")?;
                self.replace_bytes(
                    &vault,
                    &change.relative,
                    change.raw.as_bytes(),
                    &change.original.version,
                )?;
                change.applied = true;
                if let Some(item) = expected.get_mut(&change.relative) {
                    item.version = digest(change.raw.as_bytes());
                }
            }
            if inspect()? != expected {
                return Err(Error::new(409, "整理期间发生外部修改，内容已保留"));
            }
            Ok(())
        })();
        if let Err(error) = result {
            let mut conflicts = vec![];
            for change in changes.iter_mut().rev() {
                if !change.applied {
                    if change.attempted
                        && !read_bytes(&vault.root, &change.relative)
                            .is_ok_and(|bytes| digest(&bytes) == change.original.version)
                    {
                        conflicts.push(json!({"uri":resource_uri(&vault.id,&change.relative),"reason":"写入时文件被外部替换或无法恢复，原文件备份已保留"}));
                    }
                    continue;
                }
                if self
                    .replace_bytes(
                        &vault,
                        &change.relative,
                        change.original.raw.as_bytes(),
                        &digest(change.raw.as_bytes()),
                    )
                    .is_err()
                {
                    conflicts.push(json!({"uri":resource_uri(&vault.id,&change.relative),"reason":"内容已被外部修改或无法恢复，原文件备份已保留"}));
                } else if let Some(item) = expected.get_mut(&change.relative) {
                    item.version = change.original.version.clone();
                }
            }
            if inspect().is_ok_and(|current| current == expected) {
                for (from, to, version) in completed.iter().rev() {
                    let result = if entry.kind == "directory" {
                        rename_directory(&root, to, from)
                    } else {
                        transfer_file(&vault.root, to, from, version)
                    };
                    if result.is_err() {
                        conflicts.push(json!({"uri":resource_uri(&vault.id,to),"reason":"原位置已占用或整理后的文件发生变化，未自动移回"}));
                    }
                }
            } else {
                for (_, to, _) in &completed {
                    conflicts.push(json!({"uri":resource_uri(&vault.id,to),"reason":"整理期间发生外部修改，保留当前位置和备份"}));
                }
            }
            state["status"] = if conflicts.is_empty() {
                "rolled_back"
            } else {
                "partial"
            }
            .into();
            let _ = save_json(&vault.root, &state_file, &state);
            return Err(recovery_error(
                error,
                &op,
                conflicts,
                completed
                    .iter()
                    .map(|(_, to, _)| resource_uri(&vault.id, to))
                    .collect(),
            ));
        }
        let report = json!({"operation_id":op,"updated_documents":changes.iter().map(|c|json!({"uri":resource_uri(&vault.id,&c.relative),"version":digest(c.raw.as_bytes())})).collect::<Vec<_>>(),"unresolved_links":unresolved});
        state["status"] = "complete".into();
        state["report"] = report.clone();
        save_json(&vault.root, &state_file, &state)?;
        let actual_uri = resource_uri(&vault.id, &destination);
        let actual = self.entry(&actual_uri)?;
        let mut value = if actual.kind == "document" {
            self.describe(self.document(&actual_uri)?).public()
        } else {
            serde_json::to_value(&actual).unwrap()
        };
        value["name"] = actual.name.into();
        value["kind"] = actual.kind.into();
        if update_links {
            for (key, item) in report.as_object().unwrap() {
                value[key] = item.clone();
            }
        }
        Ok(value)
    }
    pub fn report(&self, id: &str, op: &str) -> Result<Value> {
        if !valid_uuid(op) {
            return Err(Error::new(400, "整理操作编号无效"));
        }
        let vault = self.vault(id)?;
        let path = internal_path(&vault.root, &format!(".coral-backups/{op}/state.json"))?;
        let value = read_json(&path)?;
        if value["status"] != "complete" || value["report"]["operation_id"] != op {
            return Err(Error::new(404, "整理结果不存在或尚未完成"));
        }
        Ok(value["report"].clone())
    }
}
fn rename_directory(root: &cap_std::fs::Dir, from: &str, to: &str) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        rustix::fs::renameat_with(root, from, root, to, rustix::fs::RenameFlags::NOREPLACE)
            .map_err(std::io::Error::from)?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        if root.symlink_metadata(to).is_ok() {
            return Err(Error::new(409, "目标位置已有同名文件或文件夹"));
        }
        root.rename(from, root, to)?;
    }
    Ok(())
}
