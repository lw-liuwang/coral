use crate::{
    Error, Result,
    config::Config,
    content::*,
    forms::recovery_notice,
    markdown::{self, escape, view_url},
    mcp, string,
    todo_views::todolist_url,
    todos::TodoFile,
    trash::internal_path,
    vault::*,
    views::*,
    web_operations::{render_web_result, result_url},
};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{DefaultBodyLimit, FromRequest, Multipart, Request, State},
    http::{HeaderMap, Method},
    response::Response,
    routing::any,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use include_dir::{Dir, include_dir};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::Path,
    sync::{Arc, LazyLock, Mutex, OnceLock, RwLock},
    time::{Duration, Instant},
};

static ASSETS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/internal/assets/web");
static ASSET_TAGS: LazyLock<HashMap<&'static Path, OnceLock<String>>> = LazyLock::new(|| {
    fn add_directory(
        directory: &'static Dir<'static>,
        tags: &mut HashMap<&'static Path, OnceLock<String>>,
    ) {
        tags.extend(directory.files().map(|file| (file.path(), OnceLock::new())));
        for child in directory.dirs() {
            add_directory(child, tags);
        }
    }
    let mut tags = HashMap::new();
    add_directory(&ASSETS, &mut tags);
    tags
});
#[cfg(test)]
#[path = "web_cache_tests.rs"]
mod cache_tests;
#[cfg(test)]
#[path = "web_error_tests.rs"]
mod error_tests;
pub struct App {
    pub registry: Registry,
    pub nonce: String,
    gate: RwLock<()>,
    reads: Mutex<Registry>,
}
struct Upload {
    name: String,
    file: tempfile::NamedTempFile,
    reason: String,
}
impl App {
    pub fn new(config: Config) -> Result<Arc<Self>> {
        if ASSETS.get_file("client.js").is_none() {
            return Err(Error::new(
                500,
                "web assets missing: run npm run build:assets before cargo build",
            ));
        }
        let registry = Registry::new(config)?;
        let reads = Mutex::new(registry.cached_reads());
        Ok(Arc::new(Self {
            registry,
            nonce: STANDARD.encode(uuid::Uuid::new_v4().as_bytes()),
            gate: RwLock::new(()),
            reads,
        }))
    }
    pub fn router(self: Arc<Self>) -> Router {
        Router::new()
            .fallback(any(handle))
            .layer(DefaultBodyLimit::max(
                20 * (MAX_FILE_BYTES + 256 * 1024) + 1024 * 1024,
            ))
            .with_state(self)
    }
    pub fn execute<T>(
        &self,
        write: bool,
        operation: impl FnOnce(&Registry) -> Result<T>,
    ) -> Result<T> {
        if write {
            let _guard = self.gate.write().unwrap();
            let _file = self.write_lock().inspect_err(|_| self.reset_reads())?;
            let result = operation(&self.registry.scoped(false));
            self.reset_reads();
            result
        } else {
            let _guard = self.gate.read().unwrap();
            operation(&self.read_scope())
        }
    }
    fn read_scope(&self) -> Registry {
        self.reads.lock().unwrap().scoped(true)
    }
    fn reset_reads(&self) {
        *self.reads.lock().unwrap() = self.registry.cached_reads();
    }
    pub fn refresh(&self) {
        let _guard = self.gate.write().unwrap();
        self.reset_reads();
    }
    fn write_lock(&self) -> Result<fs::File> {
        let root = &self.registry.config.data_dir;
        fs::create_dir_all(root)?;
        let state = internal_path(root, ".coral")?;
        fs::create_dir_all(&state)?;
        if !fs::symlink_metadata(&state)?.is_dir() {
            return Err(Error::new(400, "Coral 状态目录不可用"));
        }
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(internal_path(root, ".coral/write.lock")?)?;
        let start = Instant::now();
        loop {
            match fs2::FileExt::try_lock_exclusive(&file) {
                Ok(()) => return Ok(file),
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        && start.elapsed() < Duration::from_secs(10) =>
                {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => return Err(Error::new(409, "其他 Coral 进程正在修改数据，请重试")),
            }
        }
    }
    pub fn mcp(&self, request: &Value) -> Option<Value> {
        if request["method"] == "tools/call" && request["params"]["name"] == "refresh_vaults" {
            self.refresh();
        }
        let write = request["method"] == "tools/call"
            && !mcp::tool_is_read_only(string(&request["params"]["name"]));
        match self.execute(write, |registry| Ok(mcp::rpc(registry, request))) {
            Ok(value) => value,
            Err(error) => Some(
                json!({"jsonrpc":"2.0","id":request["id"],"result":{"isError":true,"content":[{"type":"text","text":error.message}]}}),
            ),
        }
    }
    fn error(&self, path: &str, accept: &str, error: Error) -> Response {
        if path.starts_with("/api/")
            || ["/download", "/asset"].contains(&path)
            || accept == "application/json"
        {
            let mut details = error.details;
            details["error"] = error.message.into();
            return response_json(error.status, details);
        }
        let content = alert(&error.message)
            + &recovery_notice(&error.details)
            + &button("/", "返回知识库", "arrow-left", false);
        let html = self
            .registry
            .scoped(true)
            .layout(
                "无法完成操作",
                &content,
                &self.nonce,
                PageOptions {
                    header: r#"<div class="page-head"><h1>无法完成操作</h1></div>"#.into(),
                    ..Default::default()
                },
            )
            .unwrap_or_else(|_| escape(&error.message));
        response_html(error.status, html)
    }
    fn route(
        &self,
        r: &Registry,
        method: &Method,
        path: &str,
        headers: &HeaderMap,
        q: &Fields,
        fields: &Fields,
    ) -> Result<Response> {
        let s = |key: &str| field(q, key);
        let uri = s("uri");
        let id = if s("vault").is_empty() {
            "default"
        } else {
            s("vault")
        };
        if method == Method::GET || method == Method::HEAD {
            let page = match path {
                "/todolists" => r.todolists_page(uri, &self.nonce, "", &Fields::new())?,
                "/" => {
                    if q.contains_key("vault") {
                        r.home(id, s("directory"), &self.nonce, q)?
                    } else {
                        r.catalog(&self.nonce, s("trashed") == "1", s("result"))?
                    }
                }
                "/vaults/new" => r.simple_form("vault", "", "", &self.nonce, q, "")?,
                "/directories/new" => {
                    r.simple_form("directory", id, s("directory"), &self.nonce, q, "")?
                }
                "/new" => r.write_page("new", id, "", &self.nonce, q, None)?,
                "/edit" => r.write_page("edit", id, uri, &self.nonce, q, None)?,
                "/languages/new" => {
                    let family = r.family(uri)?;
                    let current = family.versions.iter().find(|d| d.uri == uri).unwrap();
                    let language = if s("language").is_empty() {
                        if current.language() == "en" {
                            "zh"
                        } else {
                            "en"
                        }
                    } else {
                        s("language")
                    };
                    if !valid_language(language) {
                        return Err(Error::new(400, "语言仅支持中文或英文"));
                    }
                    if family.grouped
                        && let Some(d) = family.versions.iter().find(|d| d.language() == language)
                    {
                        return Ok(redirect(&with_return(&view_url(&d.uri), s("return_to"))));
                    }
                    r.write_page("language", id, uri, &self.nonce, q, None)?
                }
                "/document" => r.document_page(
                    uri,
                    &self.nonce,
                    &search_return(s("return_to")),
                    s("operation"),
                )?,
                "/rename" | "/move" => r.organize_page(
                    path.trim_start_matches('/'),
                    uri,
                    &self.nonce,
                    q,
                    "",
                    &json!({}),
                )?,
                "/search" => {
                    r.search_page(s("vault"), s("q"), number(q, "cursor", 0)?, &self.nonce)?
                }
                "/trash" => r.trash_page(s("vault"), s("done"), &self.nonce)?,
                "/lint" => r.lint_page(id, &self.nonce)?,
                "/api/vaults" => return Ok(response_json(200, r.list_vaults()?)),
                "/api/documents" => {
                    return Ok(response_json(
                        200,
                        r.list_documents(
                            id,
                            s("directory"),
                            number(q, "cursor", 0)?,
                            number(q, "limit", 50)?,
                        )?,
                    ));
                }
                "/api/search" => {
                    return Ok(response_json(
                        200,
                        r.search(
                            s("q"),
                            s("vault"),
                            number(q, "limit", 20)?,
                            number(q, "cursor", 0)?,
                        )?,
                    ));
                }
                "/api/document" | "/api/document/version" => {
                    let value = if path == "/api/document/version" {
                        let document = r.describe(r.document(uri)?);
                        json!({"version":document.version,"note_version":document.note_version})
                    } else {
                        r.read(
                            uri,
                            number(q, "offset", 0)?,
                            number(q, "max_chars", 16000)?,
                            q.get("heading").map(String::as_str),
                            s("version"),
                        )?
                    };
                    let mut response = response_json(200, value);
                    set_header(&mut response, "cache-control", "no-store");
                    return Ok(response);
                }
                "/download" => {
                    let (bytes, meta) = r.download(uri)?;
                    let mut response = response(200, "text/markdown; charset=utf-8", bytes);
                    set_header(
                        &mut response,
                        "etag",
                        &format!("\"{}\"", string(&meta["version"])),
                    );
                    set_header(
                        &mut response,
                        "content-disposition",
                        &format!(
                            "attachment; filename=\"document.md\"; filename*=UTF-8''{}",
                            encode_uri(string(&meta["filename"]))
                        ),
                    );
                    return Ok(response);
                }
                "/asset" => {
                    let (id, relative) = parse_uri(uri)?;
                    let mime = markdown::image_mime(&relative);
                    if mime.is_empty() {
                        return Err(Error::new(404, "附件不存在"));
                    }
                    let vault = r.vault(&id)?;
                    let mut bytes = None;
                    for candidate in markdown::decode_candidates(&relative) {
                        match read_bytes(&vault.root, &candidate) {
                            Ok(value) => {
                                bytes = Some(value);
                                break;
                            }
                            Err(e) if e.status == 404 => {}
                            Err(e) => return Err(e),
                        }
                    }
                    let mut response = response(
                        200,
                        mime,
                        bytes.ok_or_else(|| Error::new(404, "附件不存在"))?,
                    );
                    set_header(
                        &mut response,
                        "content-security-policy",
                        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                    );
                    return Ok(response);
                }
                _ => return Err(Error::new(404, "页面不存在")),
            };
            return Ok(response_html(200, page));
        }
        if method != Method::POST {
            return Err(Error::new(405, "不支持此请求方法"));
        }
        let mut fields = fields.clone();
        if path == "/languages/new"
            && field(&fields, "derive_language") == "1"
            && valid_language(field(&fields, "source_language"))
        {
            let language = if field(&fields, "source_language") == "en" {
                "zh"
            } else {
                "en"
            };
            fields.insert("language".into(), language.into());
        }
        let s = |key: &str| field(&fields, key);
        let uri = s("uri");
        let id = if s("vault").is_empty() {
            "default"
        } else {
            s("vault")
        };
        let return_to = search_return(s("return_to"));
        let json_response = header(headers, "accept") == "application/json";
        if path == "/todolists/new" || path == "/todolists/item" {
            if path == "/todolists/item"
                && s("operation") == "delete"
                && s("confirmed") != "1"
                && !json_response
            {
                return Ok(response_html(
                    200,
                    r.todo_delete_confirmation(&fields, &self.nonce)?,
                ));
            }
            let result = if path == "/todolists/new" {
                r.create_todolist(TodoFile {
                    title: s("title").trim().into(),
                    items: vec![],
                })
            } else {
                r.todo_item_action(&fields)
            };
            return match result {
                Ok(list) if json_response => {
                    Ok(response_json(200, serde_json::to_value(list).unwrap()))
                }
                Ok(list) => Ok(redirect(&todolist_url(&list.uri))),
                Err(error) if json_response => Err(error),
                Err(error) => Ok(response_html(
                    error.status,
                    r.todolists_page(uri, &self.nonce, &error.message, &fields)?,
                )),
            };
        }
        if !json_response
            && s("confirmed") != "1"
            && [
                "/delete",
                "/delete-directory",
                "/vaults/delete",
                "/trash/purge",
                "/trash/empty",
            ]
            .contains(&path)
        {
            return Ok(response_html(
                200,
                r.confirmation_page(path, &self.nonce, &fields)?,
            ));
        }
        let saved = |document: Document| {
            let target = with_return(&view_url(&document.uri), &return_to);
            if json_response {
                response_json(
                    200,
                    json!({"uri":document.uri,"version":document.version,"url":target}),
                )
            } else {
                redirect(&target)
            }
        };
        let result = (|| match path {
            "/vaults/new" => {
                let vault = r.create_named_vault(s("name"), s("description"))?;
                Ok(redirect(&format!("/?vault={}", encode_uri(&vault.id))))
            }
            "/vaults/delete" => {
                let receipt = r.delete_vault(id, s("version"))?;
                self.finish_web_result(r, json!({"trash":receipt}), "/")
            }
            "/directories/new" => {
                r.create_directory(id, s("directory"), s("name"))?;
                Ok(redirect(&directory_url(id, s("directory"))))
            }
            "/new" => {
                let (meta, body) = parse_markdown(s("content"))?;
                Ok(saved(r.create(
                    id,
                    s("title"),
                    &body,
                    meta,
                    s("filename"),
                    s("directory"),
                )?))
            }
            "/edit" => {
                if s("version").is_empty() {
                    return Err(Error::new(400, "缺少文档版本，请重新打开编辑页"));
                }
                Ok(saved(r.update(uri, s("content"), s("version"))?))
            }
            "/languages/new" => Ok(saved(r.create_language(
                uri,
                s("language"),
                s("content"),
                s("version"),
                s("source_language"),
                s("title"),
            )?)),
            "/rename" | "/move" => {
                let entry = r.entry(uri)?;
                let value = if path == "/move" {
                    if entry.kind != "document" {
                        return Err(Error::new(400, "仅支持移动笔记"));
                    }
                    safe_parts(s("directory"), true)?;
                    r.relocate(
                        uri,
                        &join(s("directory"), &entry.name),
                        s("version"),
                        s("note_version"),
                        true,
                        false,
                    )?
                } else {
                    r.rename(uri, s("name"), s("version"), s("note_version"), true)?
                };
                let mut target = format!(
                    "{}#{}",
                    directory_url(&entry.vault_id, parent(string(&value["path"]))),
                    document_anchor(string(&value["uri"]))
                );
                if s("from") == "document" && entry.kind == "document" {
                    let return_to = return_to.replace(
                        &format!("#{}", document_anchor(uri)),
                        &format!("#{}", document_anchor(string(&value["uri"]))),
                    );
                    target = with_return(&view_url(string(&value["uri"])), &return_to);
                } else if s("from") == "directory" && entry.kind == "directory" {
                    target = directory_url(&entry.vault_id, string(&value["path"]));
                }
                if value.get("operation_id").is_some()
                    && (value["updated_documents"]
                        .as_array()
                        .is_some_and(|a| !a.is_empty())
                        || value["unresolved_links"]
                            .as_array()
                            .is_some_and(|a| !a.is_empty()))
                {
                    target = add_query(&target, "operation", string(&value["operation_id"]));
                }
                if json_response {
                    let mut out = value;
                    out["url"] = target.into();
                    Ok(response_json(200, out))
                } else {
                    Ok(redirect(&target))
                }
            }
            "/delete" | "/delete-directory" => {
                let entry = r.entry(uri)?;
                let receipt = r.delete(
                    uri,
                    s("version"),
                    s("note_version"),
                    path == "/delete-directory",
                )?;
                self.finish_web_result(
                    r,
                    json!({"vault_id":entry.vault_id,"trash":receipt}),
                    &directory_url(&entry.vault_id, parent(&entry.relative)),
                )
            }
            "/trash/restore" | "/trash/purge" => {
                let purge = path == "/trash/purge";
                match s("scope") {
                    "vault" => r.restore_vault(id, s("version"), purge)?,
                    "item" => r.restore_trash(id, s("entry"), s("version"), purge)?,
                    _ => return Err(Error::new(400, "回收内容类型无效")),
                }
                Ok(redirect(&format!(
                    "/trash?{}",
                    query(&[
                        ("vault", s("filter")),
                        ("done", if purge { "purged" } else { "restored" })
                    ])
                )))
            }
            "/trash/empty" => {
                r.empty_trash(s("filter"), s("version"))?;
                Ok(redirect(&format!(
                    "/trash?{}",
                    query(&[("vault", s("filter")), ("done", "emptied")])
                )))
            }
            "/api/preview" => {
                let scan = r.scan(id)?;
                let context_uri = if s("uri").is_empty() {
                    s("context_uri")
                } else {
                    s("uri")
                };
                let current = if context_uri.is_empty() {
                    None
                } else {
                    Some(r.document(context_uri)?)
                };
                let (mut meta, body) = parse_markdown(s("markdown"))?;
                if !has_frontmatter(s("markdown"))
                    && !s("uri").is_empty()
                    && let Some(d) = &current
                {
                    meta = d.metadata.clone();
                }
                let language = if s("language").is_empty() && !s("uri").is_empty() {
                    current
                        .as_ref()
                        .filter(|d| valid_language_metadata(&d.metadata))
                        .map(Document::language)
                        .unwrap_or("")
                } else {
                    s("language")
                };
                if !language.is_empty() {
                    if !valid_language(language) {
                        return Err(Error::new(400, "语言仅支持中文或英文"));
                    }
                    meta.insert("coral_language".into(), language.into());
                }
                let (rendered, mut live_blocks) =
                    markdown::render_preview(&body, &scan.documents, current.as_ref(), &meta);
                let prefix = s("markdown")[..s("markdown").len() - body.len()]
                    .encode_utf16()
                    .count();
                for block in &mut live_blocks {
                    block.from += prefix;
                    block.to += prefix;
                    for cell in &mut block.cells {
                        cell.from += prefix;
                        cell.to += prefix;
                    }
                }
                Ok(response_json(
                    200,
                    json!({"html":rendered.html,"live_blocks":live_blocks}),
                ))
            }
            _ => Err(Error::new(404, "页面不存在")),
        })();
        Ok(result.unwrap_or_else(|error| {
            self.form_error(r, path, header(headers, "accept"), &fields, error)
        }))
    }
    fn form_error(
        &self,
        r: &Registry,
        path: &str,
        accept: &str,
        fields: &Fields,
        error: Error,
    ) -> Response {
        if accept == "application/json" || error.details["recovery"]["partial"] == true {
            return self.error(path, accept, error);
        }
        let id = if field(fields, "vault").is_empty() {
            "default"
        } else {
            field(fields, "vault")
        };
        let uri = field(fields, "uri");
        let page = match path {
            "/new" | "/edit" | "/languages/new" => r.write_page(
                if path == "/new" {
                    "new"
                } else if path == "/edit" {
                    "edit"
                } else {
                    "language"
                },
                id,
                uri,
                &self.nonce,
                fields,
                Some(&error),
            ),
            "/rename" | "/move" => r.organize_page(
                path.trim_start_matches('/'),
                uri,
                &self.nonce,
                fields,
                &error.message,
                &error.details,
            ),
            "/vaults/new" | "/directories/new" => r.simple_form(
                if path == "/vaults/new" {
                    "vault"
                } else {
                    "directory"
                },
                id,
                field(fields, "directory"),
                &self.nonce,
                fields,
                &error.message,
            ),
            _ => return self.error(path, accept, error),
        };
        match page {
            Ok(html) => response_html(error.status, html),
            Err(_) => self.error(path, accept, error),
        }
    }
    fn finish_web_result(&self, r: &Registry, result: Value, target: &str) -> Result<Response> {
        match r.save_web_result(result.clone()) {
            Ok(id) => Ok(redirect(&result_url(target, &id))),
            Err(_) => {
                let content = render_web_result(&result)
                    + &alert("操作已完成，但结果记录无法保存。请勿重新提交此页面。")
                    + &button(target, "返回", "arrow-left", false);
                Ok(response_html(
                    200,
                    r.layout(
                        "操作结果",
                        &content,
                        &self.nonce,
                        PageOptions {
                            header: r#"<div class="page-head"><h1>操作结果</h1></div>"#.into(),
                            ..Default::default()
                        },
                    )?,
                ))
            }
        }
    }
    fn upload(&self, r: &Registry, fields: &Fields, files: Vec<Upload>) -> Result<Response> {
        let id = if field(fields, "vault").is_empty() {
            "default"
        } else {
            field(fields, "vault")
        };
        let dir = field(fields, "directory");
        safe_parts(dir, true)?;
        r.vault(id)?;
        let mut imports = vec![];
        for mut upload in files {
            let name = upload.name;
            let mut item = json!({"name":name});
            let mut reason = upload.reason;
            if reason.is_empty() {
                if name.starts_with('.') || name.contains(['\\', '/']) || name.is_empty() {
                    reason = "文件名称无效".into();
                } else if !is_markdown(&name) {
                    reason = "仅支持 .md 或 .markdown 文件".into();
                } else {
                    let mut bytes = vec![];
                    use std::io::{Seek, SeekFrom};
                    upload.file.seek(SeekFrom::Start(0))?;
                    upload.file.read_to_end(&mut bytes)?;
                    match String::from_utf8(bytes) {
                        Err(_) => reason = "文件不是有效的 UTF-8 文本".into(),
                        Ok(raw) => match parse_markdown(&raw) {
                            Err(e) => reason = format!("YAML 属性无效：{}", e.message),
                            Ok((meta, body)) => match r.create(
                                id,
                                &title_for(&meta, stem(&name)),
                                &body,
                                meta,
                                stem(&name),
                                dir,
                            ) {
                                Ok(d) => {
                                    item["uri"] = d.uri.into();
                                    item["path"] = d.relative.into();
                                }
                                Err(e) => {
                                    reason = if e.status < 500 {
                                        e.message
                                    } else {
                                        "文件无法读取或保存，请重试".into()
                                    }
                                }
                            },
                        },
                    }
                }
            }
            if !reason.is_empty() {
                item["reason"] = reason.into();
            }
            imports.push(item);
        }
        self.finish_web_result(
            r,
            json!({"vault_id":id,"directory":dir,"imports":imports}),
            &directory_url(id, dir),
        )
    }
}
fn response(status: u16, mime: &str, body: impl Into<Body>) -> Response {
    Response::builder()
        .status(status)
        .header("content-type", mime)
        .body(body.into())
        .unwrap()
}
pub fn response_json(status: u16, value: Value) -> Response {
    response(status, "application/json; charset=utf-8", value.to_string())
}
fn response_html(status: u16, value: String) -> Response {
    response(status, "text/html; charset=utf-8", value)
}
fn redirect(target: &str) -> Response {
    let mut response = response(303, "text/html; charset=utf-8", String::new());
    set_header(&mut response, "location", target);
    response
}
fn header<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers
        .get(name)
        .and_then(|s| s.to_str().ok())
        .unwrap_or("")
}
fn browser_refresh(headers: &HeaderMap) -> bool {
    if header(headers, "sec-fetch-mode") != "navigate" {
        return false;
    }
    headers.get_all("cache-control").iter().any(|value| {
        value.to_str().is_ok_and(|value| {
            value.split(',').any(|directive| {
                let directive = directive.trim();
                directive.eq_ignore_ascii_case("no-cache")
                    || directive.split_once('=').is_some_and(|(key, value)| {
                        key.trim().eq_ignore_ascii_case("max-age")
                            && value.trim().trim_matches('"') == "0"
                    })
            })
        })
    }) || header(headers, "pragma")
        .split(',')
        .any(|directive| directive.trim().eq_ignore_ascii_case("no-cache"))
}
fn set_header(response: &mut Response, name: &'static str, value: &str) {
    if let Ok(value) = value.parse() {
        response.headers_mut().insert(name, value);
    }
}
fn number(fields: &Fields, key: &str, default: usize) -> Result<usize> {
    match fields.get(key) {
        Some(value) => value
            .parse::<isize>()
            .ok()
            .filter(|n| *n >= 0)
            .map(|n| n as usize)
            .ok_or_else(|| Error::new(400, "请求参数无效")),
        None => Ok(default),
    }
}
fn query_fields(value: &str) -> Result<Fields> {
    let mut fields = Fields::new();
    for (key, value) in url::form_urlencoded::parse(value.as_bytes()) {
        if fields.contains_key(key.as_ref())
            && ["cursor", "limit", "offset", "max_chars"].contains(&key.as_ref())
        {
            return Err(Error::new(400, "请求参数无效"));
        }
        fields
            .entry(key.into_owned())
            .or_insert_with(|| value.into_owned());
    }
    Ok(fields)
}
fn parse_fields(value: &str) -> Fields {
    url::form_urlencoded::parse(value.as_bytes())
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect()
}
fn add_query(target: &str, key: &str, value: &str) -> String {
    let mut url = url::Url::parse(&format!("http://coral.invalid{target}")).unwrap();
    let mut fields: Fields = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    fields.insert(key.into(), value.into());
    url.set_query(Some(
        &url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(fields)
            .finish(),
    ));
    format!(
        "{}{}{}",
        url.path(),
        url.query().map(|q| format!("?{q}")).unwrap_or_default(),
        url.fragment().map(|f| format!("#{f}")).unwrap_or_default()
    )
}
async fn handle(State(app): State<Arc<App>>, request: Request) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let query_string = request.uri().query().unwrap_or("").to_string();
    let headers = request.headers().clone();
    let accept = header(&headers, "accept").to_string();
    let header_bytes = method.as_str().len()
        + request.uri().to_string().len()
        + 12
        + headers
            .iter()
            .map(|(name, value)| name.as_str().len() + value.as_bytes().len() + 4)
            .sum::<usize>();
    let mut result = if header_bytes > 64 * 1024 {
        response(
            431,
            "text/plain; charset=utf-8",
            "Request headers exceed 64 KiB",
        )
    } else if ![Method::GET, Method::HEAD, Method::OPTIONS].contains(&method)
        && !header(&headers, "origin").is_empty()
        && url::Url::parse(header(&headers, "origin"))
            .ok()
            .and_then(|u| {
                u.host_str().map(|h| {
                    format!(
                        "{h}{}",
                        u.port().map(|p| format!(":{p}")).unwrap_or_default()
                    )
                })
            })
            .as_deref()
            != Some(header(&headers, "host"))
    {
        app.error(&path, &accept, Error::new(403, "请求来源无效"))
    } else if path.starts_with("/static/") {
        static_response(&path, &headers, &method)
    } else {
        let prepared = prepare_request(request, &path).await;
        match prepared {
            Err(error) => app.error(&path, &accept, error),
            Ok((body, fields, files)) => {
                let application = app.clone();
                let path_copy = path.clone();
                let method_copy = method.clone();
                let headers_copy = headers.clone();
                let accept_copy = accept.clone();
                match tokio::task::spawn_blocking(move || {
                    if path_copy == "/mcp" {
                        if method_copy != Method::POST {
                            let mut response = response_json(405, json!({"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Use Streamable HTTP POST"}}));
                            set_header(&mut response, "allow", "POST");
                            return response;
                        }
                        let request: Value = match serde_json::from_slice(&body) {
                            Ok(value) => value,
                            Err(_) => return response_json(400, json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})),
                        };
                        return match application.mcp(&request) {
                            Some(value) => response_json(200, value),
                            None => response(202, "application/json", String::new()),
                        };
                    }
                    if [Method::GET, Method::HEAD].contains(&method_copy)
                        && browser_refresh(&headers_copy)
                    {
                        application.refresh();
                    }
                    let read_only = method_copy != Method::POST || path_copy == "/api/preview";
                    let result = query_fields(&query_string).and_then(|query| application.execute(!read_only, |r| {
                        if path_copy == "/upload" && method_copy == Method::POST {
                            application.upload(r, &fields, files)
                        } else {
                            application.route(r, &method_copy, &path_copy, &headers_copy, &query, &fields)
                        }
                    }));
                    result.unwrap_or_else(|e| application.error(&path_copy, &accept_copy, e))
                }).await {
                    Ok(response) => response,
                    Err(_) => app.error(&path, &accept, Error::new(500, "暂时无法完成操作")),
                }
            }
        }
    };
    set_header(&mut result, "x-content-type-options", "nosniff");
    if !result.headers().contains_key("content-security-policy") {
        set_header(
            &mut result,
            "content-security-policy",
            &format!(
                "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-{}'; img-src 'self' https: http: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
                app.nonce
            ),
        );
    }
    result
}
async fn prepare_request(request: Request, path: &str) -> Result<(Vec<u8>, Fields, Vec<Upload>)> {
    if path == "/upload" && request.method() == Method::POST {
        let mut multipart = Multipart::from_request(request, &())
            .await
            .map_err(|_| Error::new(400, "请求参数无效"))?;
        let mut fields = Fields::new();
        let mut uploads = vec![];
        while let Some(mut field) = multipart
            .next_field()
            .await
            .map_err(|_| Error::new(400, "请求参数无效"))?
        {
            let name = field.name().unwrap_or("").to_string();
            if let Some(filename) = field.file_name().map(str::to_string) {
                if name != "files" {
                    continue;
                }
                if uploads.len() >= 20 {
                    return Err(Error::new(413, "上传文件过多或超过 16 MiB 限制"));
                }
                let mut file = tempfile::NamedTempFile::new()?;
                let mut size = 0;
                let mut reason = String::new();
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|_| Error::new(400, "文件无法读取，请重试"))?
                {
                    size += chunk.len();
                    if size > MAX_FILE_BYTES {
                        reason = "文件超过 16 MiB 大小限制".into();
                    } else {
                        file.write_all(&chunk)?;
                    }
                }
                uploads.push(Upload {
                    name: filename,
                    file,
                    reason,
                });
            } else {
                fields.insert(
                    name,
                    field
                        .text()
                        .await
                        .map_err(|_| Error::new(400, "请求参数无效"))?,
                );
            }
        }
        return Ok((vec![], fields, uploads));
    }
    let json_content = header(request.headers(), "content-type").starts_with("application/json");
    let body = to_bytes(request.into_body(), 18 * 1024 * 1024)
        .await
        .map_err(|_| Error::new(413, "请求内容超过大小限制"))?
        .to_vec();
    let fields = if path == "/mcp" || body.is_empty() {
        Fields::new()
    } else if json_content {
        let value: Value =
            serde_json::from_slice(&body).map_err(|_| Error::new(400, "请求参数无效"))?;
        let map = value
            .as_object()
            .ok_or_else(|| Error::new(400, "请求参数无效"))?;
        map.iter()
            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.into())))
            .collect()
    } else {
        parse_fields(&String::from_utf8_lossy(&body))
    };
    Ok((body, fields, vec![]))
}
fn static_response(path: &str, headers: &HeaderMap, method: &Method) -> Response {
    static HIGHLIGHT_TAG: OnceLock<String> = OnceLock::new();
    let relative = &path["/static/".len()..];
    if relative.split('/').any(|p| p == ".." || p == ".") {
        return response(404, "text/plain", "Not found");
    }
    let mime = mime_guess::from_path(relative)
        .first_or_octet_stream()
        .to_string();
    let (bytes, tag_slot) = if relative == "highlight.css" {
        (markdown::syntax_css().as_bytes(), &HIGHLIGHT_TAG)
    } else {
        let Some(file) = ASSETS.get_file(relative) else {
            return response(404, "text/plain", "Not found");
        };
        (file.contents(), &ASSET_TAGS[file.path()])
    };
    let tag = tag_slot
        .get_or_init(|| format!("\"{}\"", digest(bytes)))
        .as_str();
    let unchanged = [Method::GET, Method::HEAD].contains(method)
        && header(headers, "if-none-match")
            .split(',')
            .map(str::trim)
            .any(|value| value == "*" || value.trim_start_matches("W/") == tag);
    let mut response = if unchanged {
        let mut response = response(304, &mime, Body::empty());
        set_header(&mut response, "content-length", &bytes.len().to_string());
        response
    } else {
        response(
            200,
            if relative == "highlight.css" {
                "text/css; charset=utf-8"
            } else {
                &mime
            },
            bytes,
        )
    };
    set_header(&mut response, "etag", tag);
    set_header(
        &mut response,
        "cache-control",
        if relative.starts_with("chunks/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        },
    );
    if relative == "mermaid.html" {
        set_header(
            &mut response,
            "content-security-policy",
            "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
        );
    }
    if relative == "html-frame.html" {
        set_header(
            &mut response,
            "content-security-policy",
            "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
        );
    }
    response
}
