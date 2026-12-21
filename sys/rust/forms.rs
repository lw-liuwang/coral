use crate::{
    Error, Result,
    content::*,
    markdown::{escape, view_url},
    string,
    vault::*,
    views::*,
};
use serde_json::Value;
use std::collections::HashSet;
pub fn writing_surface(content: &str, label: &str) -> String {
    let tools = [
        ("undo", "撤销", "undo-2"),
        ("redo", "重做", "redo-2"),
        ("heading", "二级标题", "heading-2"),
        ("bold", "加粗", "bold"),
        ("italic", "斜体", "italic"),
        ("link", "插入链接", "link"),
        ("list", "无序列表", "list"),
        ("task", "任务列表", "list-todo"),
        ("quote", "引用", "quote"),
        ("code", "代码块", "code"),
    ];
    let toolbar=tools.into_iter().map(|(command,label,symbol)|format!(r#"<button type="button" class="icon-btn" disabled data-editor-command="{command}" aria-label="{label}" title="{label}">{}</button>"#,icon(symbol))).collect::<String>();
    include_str!("writing-surface.html")
        .replace("{{toolbar}}", &toolbar)
        .replace("{{focusIcon}}", &icon("maximize-2"))
        .replace("{{label}}", &escape(label))
        .replace("{{content}}", &escape(content))
}
fn conflict_actions(target: &str, conflict: bool) -> String {
    format!(
        r#"<div id="conflict-actions" class="btns"{}><a class="btn" data-latest-document href="{}" target="_blank" rel="noopener">查看最新版本</a><button class="btn" type="button" data-download-draft hidden>下载我的草稿</button></div>"#,
        if conflict { "" } else { " hidden" },
        escape(target)
    )
}
fn language_options(selected: &str) -> String {
    format!(
        r#"<option value="zh"{}>中文</option><option value="en"{}>English</option>"#,
        if selected == "zh" { " selected" } else { "" },
        if selected == "en" { " selected" } else { "" }
    )
}
impl Registry {
    pub fn directory_picker(&self, id: &str, selected: &str, label: &str) -> Result<String> {
        let scan = self.scan(id)?;
        let mut found = false;
        let mut out = format!("<label>{}<select name=\"directory\">", escape(label));
        for directory in &scan.directories {
            let chosen = if directory == selected {
                found = true;
                " selected"
            } else {
                ""
            };
            out += &format!(
                r#"<option value="{}"{chosen}>{}</option>"#,
                escape(directory),
                escape(if directory.is_empty() {
                    "知识库根目录"
                } else {
                    directory
                })
            );
        }
        if !found {
            out += &format!(
                r#"<option value="{}" selected>{}（目录不可用）</option>"#,
                escape(selected),
                escape(selected)
            );
        }
        Ok(out + "</select></label>")
    }
    pub fn write_page(
        &self,
        kind: &str,
        id: &str,
        uri: &str,
        nonce: &str,
        fields: &Fields,
        error: Option<&crate::Error>,
    ) -> Result<String> {
        let message = error.map(|e| e.message.as_str()).unwrap_or("");
        let conflict = error.is_some_and(|e| e.status == 409);
        let return_to = search_return(field(fields, "return_to"));
        let mut title = field(fields, "title").to_string();
        let mut content = field(fields, "content").to_string();
        let mut dir = field(fields, "directory").to_string();
        let mut id = id.to_string();
        let mut options = PageOptions {
            vault_id: id.clone(),
            has_directory: true,
            query: return_query(&return_to),
            ..Default::default()
        };
        let mut back = directory_url(&id, &dir);
        let (mut heading, mut form_id, mut submit, mut label, mut action) =
            ("创建文档".into(), "write-form", "创建", "正文", "/new");
        let mut inputs = hidden("vault", &id);
        let mut preview = format!(
            r#"<input type="hidden" id="preview-vault" value="{}">"#,
            escape(&id)
        );
        let mut document_fields = String::new();
        if kind == "new" {
            let picker = self.directory_picker(&id, &dir, "保存目录")?;
            let location = if dir.is_empty() {
                "知识库根目录"
            } else {
                &dir
            };
            document_fields = format!(
                r#"<div class="document-fields"><label>标题<input name="title" placeholder="文档标题" value="{}" required maxlength="200" autofocus></label><div class="save-location"><span>保存到：<span data-save-location>{}</span></span><details><summary>更改位置</summary>{picker}</details></div></div>"#,
                escape(&title),
                escape(location)
            );
        } else {
            let d = self.document(uri)?;
            id = d.vault_id.clone();
            options.vault_id = id.clone();
            dir = parent(&d.relative).into();
            options.filename = filename(&d.relative).into();
            back = with_return(&view_url(uri), &return_to);
            let version = if field(fields, "version").is_empty() {
                d.version.as_str()
            } else {
                field(fields, "version")
            };
            inputs =
                hidden("uri", uri) + &hidden("version", version) + &hidden("return_to", &return_to);
            preview = format!(
                r#"<input type="hidden" id="preview-vault" value="{}">"#,
                escape(&id)
            );
            if kind == "edit" {
                heading = d.title.clone();
                form_id = "edit-form";
                submit = "保存";
                label = "Markdown 正文";
                action = "/edit";
                if !fields.contains_key("content") {
                    content = d.raw.to_string();
                }
                preview += &format!(
                    r#"<input type="hidden" id="preview-uri" value="{}">"#,
                    escape(uri)
                );
            } else {
                let family = self.family(uri)?;
                let source = if field(fields, "source_language").is_empty() {
                    d.language()
                } else {
                    field(fields, "source_language")
                };
                let mut language = if field(fields, "language").is_empty() {
                    if source == "en" { "zh" } else { "en" }
                } else {
                    field(fields, "language")
                };
                if !valid_language(source) || !valid_language(language) {
                    return Err(Error::new(400, "语言仅支持中文或英文"));
                }
                heading = "添加语言版本".into();
                form_id = "language-form";
                submit = "保存版本";
                label = "新版本正文";
                action = "/languages/new";
                if title.is_empty() {
                    title = d.title.clone();
                }
                let languages = if !family.grouped {
                    language = if source == "en" { "zh" } else { "en" };
                    format!(
                        r#"<label>原文语言<select name="source_language">{}</select></label>{}{}<p class="muted"><span data-target-language>新增另一种语言版本</span></p>"#,
                        language_options(source),
                        hidden("language", language),
                        hidden("derive_language", "1")
                    )
                } else {
                    hidden("source_language", source) + &hidden("language", language)
                };
                document_fields = format!(
                    r#"<div class="document-fields language-fields"><label>标题<input name="title" value="{}" required maxlength="200"></label>{languages}</div>"#,
                    escape(&title)
                );
                preview += &format!(
                    r#"<input type="hidden" id="preview-context-uri" value="{}">"#,
                    escape(uri)
                );
                dir = parent(&family.primary.relative).into();
                options.filename = filename(&family.primary.relative).into();
            }
        }
        options.directory = if safe_parts(&dir, true).is_ok() {
            dir.clone()
        } else {
            String::new()
        };
        self.vault(&id)?;
        options.header = format!(
            r#"<div class="page-head"><h1>{}</h1><div class="btns">{}<button class="btn primary" form="{form_id}" type="submit">{}{submit}</button></div></div>"#,
            escape(&heading),
            button(
                &back,
                if kind == "new" {
                    "返回"
                } else {
                    "返回阅读"
                },
                "arrow-left",
                false
            ),
            icon("save")
        );
        let out = alert(message)
            + &format!(
                r#"<form id="{form_id}" class="writing-form" action="{action}" method="post">{inputs}{document_fields}{preview}{}{} </form>"#,
                writing_surface(&content, label),
                if kind != "new" {
                    conflict_actions(&back, conflict)
                } else {
                    String::new()
                }
            );
        self.layout(&heading, &out, nonce, options)
    }
    pub fn organize_page(
        &self,
        kind: &str,
        uri: &str,
        nonce: &str,
        fields: &Fields,
        message: &str,
        details: &Value,
    ) -> Result<String> {
        let entry = self.entry(uri)?;
        let version = if field(fields, "version").is_empty() {
            entry.version.as_str()
        } else {
            field(fields, "version")
        };
        let mut note_version = field(fields, "note_version").to_string();
        if entry.kind == "document" {
            let family = self.family(uri)?;
            if note_version.is_empty() && family.grouped {
                note_version = family.signature();
            }
        }
        let directory = parent(&entry.relative);
        let from = field(fields, "from");
        let return_to = search_return(field(fields, "return_to"));
        let back = if from == "document" {
            with_return(&view_url(uri), &return_to)
        } else if from == "directory" {
            directory_url(&entry.vault_id, &entry.relative)
        } else {
            directory_url(&entry.vault_id, directory)
        };
        let (heading, submit, input) = if kind == "move" {
            (
                "移动笔记",
                "确认移动",
                self.directory_picker(
                    &entry.vault_id,
                    if fields.contains_key("directory") {
                        field(fields, "directory")
                    } else {
                        directory
                    },
                    "目标文件夹",
                )?,
            )
        } else {
            let (heading, label) = if entry.kind == "directory" {
                ("重命名文件夹", "文件夹名称")
            } else {
                ("重命名文件", "文件名称（含扩展名）")
            };
            let name = if fields.contains_key("name") {
                field(fields, "name")
            } else {
                entry.name.as_str()
            };
            (
                heading,
                "保存名称",
                format!(
                    r#"<label>{label}<input name="name" required maxlength="255" value="{}" autofocus></label>"#,
                    escape(name)
                ),
            )
        };
        let header = format!(
            r#"<div class="page-head"><h1>{heading}</h1><div class="btns">{}{}</div></div>"#,
            button(&back, "取消", "arrow-left", false),
            copy_button(uri, "")
        );
        let content = alert(message)
            + &recovery_notice(details)
            + &format!(
                r#"<form class="form" action="/{kind}" method="post">{}{}{}{}{}{input}<button class="btn primary" type="submit">{}{submit}</button></form>"#,
                hidden("uri", uri),
                hidden("version", version),
                hidden("note_version", &note_version),
                hidden("from", from),
                hidden("return_to", &return_to),
                icon("save")
            );
        self.layout(
            heading,
            &content,
            nonce,
            PageOptions {
                vault_id: entry.vault_id.clone(),
                directory: directory.into(),
                filename: entry.name.clone(),
                has_directory: true,
                header,
                ..Default::default()
            },
        )
    }
    pub fn simple_form(
        &self,
        kind: &str,
        id: &str,
        dir: &str,
        nonce: &str,
        fields: &Fields,
        message: &str,
    ) -> Result<String> {
        let (mut heading, mut back, mut action, mut inputs) =
            ("创建知识库", "/".into(), "/vaults/new", String::new());
        let mut options = PageOptions::default();
        let mut html = format!(
            r#"<label>知识库名称<input name="name" required maxlength="200" value="{}" autofocus></label><label>简介（选填）<textarea name="description" rows="3" maxlength="2000">{}</textarea></label>"#,
            escape(field(fields, "name")),
            escape(field(fields, "description"))
        );
        if kind == "directory" {
            self.browse(id, dir)?;
            heading = "创建文件夹";
            action = "/directories/new";
            back = directory_url(id, dir);
            inputs = hidden("vault", id) + &hidden("directory", dir);
            html = format!(
                r#"<label>文件夹名称<input name="name" required maxlength="255" value="{}" autofocus></label>"#,
                escape(field(fields, "name"))
            );
            options.vault_id = id.into();
            options.directory = dir.into();
            options.has_directory = true;
        }
        options.header = format!(
            r#"<div class="page-head"><h1>{heading}</h1>{}</div>"#,
            button(&back, "返回", "arrow-left", false)
        );
        let content = alert(message)
            + &format!(
                r#"<form class="form" action="{action}" method="post">{inputs}{html}<button class="btn primary" type="submit">{}{heading}</button></form>"#,
                icon("folder-plus")
            );
        self.layout(heading, &content, nonce, options)
    }
    pub fn trash_page(&self, id: &str, done: &str, nonce: &str) -> Result<String> {
        let listing = self.list_trash(id)?;
        let items = listing["items"].as_array().unwrap();
        let vaults = listing["vaults"].as_array().unwrap();
        let form = |action: &str,
                    scope: &str,
                    vault: &str,
                    entry: &str,
                    version: &str,
                    label: &str,
                    purge: bool| {
            format!(
                r#"<form action="/trash/{action}" method="post"{}>{}{}{}{}{}<button class="btn{}" aria-label="{}" title="{}">{}<span>{}</span></button></form>"#,
                if purge {
                    r#" data-confirm="彻底删除这些回收内容？此操作无法撤销。""#
                } else {
                    ""
                },
                hidden("scope", scope),
                hidden("vault", vault),
                hidden("entry", entry),
                hidden("version", version),
                hidden("filter", id),
                if purge { " danger" } else { "" },
                escape(label),
                escape(label),
                icon(if purge { "trash-2" } else { "rotate-ccw" }),
                if purge { "彻底删除" } else { "恢复" }
            )
        };
        let mut content = String::new();
        let notice = match done {
            "restored" => "已恢复。",
            "purged" => "已彻底删除回收内容。",
            "emptied" => "回收站已清空。",
            _ => "",
        };
        if !notice.is_empty() {
            content += &format!(r#"<div class="alert ok" role="status">{notice}</div>"#);
        }
        let mut rows = String::new();
        for v in vaults {
            let name = string(&v["name"]);
            let vid = string(&v["id"]);
            let version = string(&v["version"]);
            rows += &format!(
                r#"<li><div class="trash-description"><h2>{}{}</h2><p class="muted">知识库</p><time class="muted">{}</time></div><div class="btns">{}{}</div></li>"#,
                icon("library"),
                escape(name),
                escape(string(&v["deleted_at"])),
                form(
                    "restore",
                    "vault",
                    vid,
                    "",
                    version,
                    &format!("恢复知识库：{name}"),
                    false
                ),
                menu(
                    &format!("回收知识库操作：{name}"),
                    &form(
                        "purge",
                        "vault",
                        vid,
                        "",
                        version,
                        &format!("彻底删除知识库：{name}"),
                        true
                    ),
                    "",
                    ""
                )
            );
        }
        for item in items {
            let rel = string(&item["path"]);
            let vault = string(&item["vault_id"]);
            let entry = string(&item["id"]);
            let version = string(&item["version"]);
            rows += &format!(
                r#"<li><div class="trash-description"><h2>{}{}</h2><p class="muted">{} · {}</p><time class="muted">{}</time></div><div class="btns">{}{}</div></li>"#,
                icon("file-text"),
                escape(filename(rel)),
                escape(string(&item["vault_name"])),
                escape(rel),
                escape(string(&item["deleted_at"])),
                form(
                    "restore",
                    "item",
                    vault,
                    entry,
                    version,
                    &format!("恢复：{rel}"),
                    false
                ),
                menu(
                    &format!("回收内容操作：{rel}"),
                    &form(
                        "purge",
                        "item",
                        vault,
                        entry,
                        version,
                        &format!("彻底删除：{rel}"),
                        true
                    ),
                    "",
                    ""
                )
            );
        }
        if rows.is_empty() {
            content.push_str(r#"<div class="empty">回收站为空。</div>"#);
        } else {
            content += &format!(r#"<ul class="trash-list">{rows}</ul>"#);
        }
        let skipped = listing["skipped"].as_u64().unwrap_or(0);
        if skipped > 0 {
            content += &alert(&format!(
                "{skipped} 项回收内容无法读取，未被清空；原文件仍保留在磁盘。"
            ));
        }
        let available = !id.is_empty() && self.vault(id).is_ok();
        let back = if available {
            directory_url(id, "")
        } else {
            "/".into()
        };
        let mut header = format!(
            r#"<div class="page-head"><h1>回收站 <span class="muted">{} 项</span></h1><div class="btns">{}"#,
            items.len() + vaults.len(),
            button(&back, "返回知识库", "arrow-left", false)
        );
        if !rows.is_empty() {
            header += &menu(
                "回收站操作",
                &format!(
                    r#"<form action="/trash/empty" method="post" data-confirm="清空当前回收站中的全部内容？此操作无法恢复。">{}{}<button class="btn danger">{}清空回收站</button></form>"#,
                    hidden("filter", id),
                    hidden("version", string(&listing["version"])),
                    icon("trash-2")
                ),
                "",
                "",
            );
        }
        header.push_str("</div></div>");
        self.layout(
            "回收站",
            &content,
            nonce,
            PageOptions {
                vault_id: if available { id.into() } else { String::new() },
                header,
                ..Default::default()
            },
        )
    }
    pub fn lint_page(&self, id: &str, nonce: &str) -> Result<String> {
        let scan = self.scan(id)?;
        let links = self.links(id, &scan);
        let (mut inbound, mut outbound) = (HashSet::new(), HashSet::new());
        let mut broken = vec![];
        for d in &scan.documents {
            for target in d.wiki_targets().iter() {
                outbound.insert(d.uri.clone());
                if let Some(other) = links.resolve(target, Some(d), false) {
                    inbound.insert(other.uri.clone());
                } else {
                    broken.push(format!(
                        r#"<li><a href="{}">{}</a>：{}</li>"#,
                        escape(&view_url(&d.uri)),
                        escape(&d.title),
                        escape(target)
                    ));
                }
            }
        }
        let mut content = format!(
            r#"<section class="lint-section"><h2>断链 · {}</h2><ul>{}</ul></section>"#,
            broken.len(),
            if broken.is_empty() {
                "<li>没有断链。</li>".into()
            } else {
                broken.join("")
            }
        );
        for (label, set) in [("孤立文档", inbound), ("无出链文档", outbound)] {
            content += &format!(r#"<section class="lint-section"><h2>{label}</h2><ul>"#);
            for d in &scan.documents {
                if !set.contains(&d.uri) {
                    content += &format!(
                        r#"<li><a href="{}">{}</a></li>"#,
                        escape(&view_url(&d.uri)),
                        escape(&d.title)
                    );
                }
            }
            content.push_str("</ul></section>");
        }
        self.layout(
            "结构检查",
            &content,
            nonce,
            PageOptions {
                vault_id: id.into(),
                header: r#"<div class="page-head"><h1>结构检查</h1></div>"#.into(),
                ..Default::default()
            },
        )
    }
}
pub fn recovery_notice(details: &Value) -> String {
    let Some(recovery) = details.get("recovery") else {
        return String::new();
    };
    let mut out = format!(
        r#"<section class="recovery-result"><p>恢复编号：<code>{}</code></p>"#,
        escape(string(&recovery["operation_id"]))
    );
    if let Some(conflicts) = recovery["conflicts"].as_array() {
        out.push_str("<ul>");
        for c in conflicts {
            out += &format!(
                "<li>{}：{}</li>",
                escape(string(&c["uri"])),
                escape(string(&c["reason"]))
            );
        }
        out.push_str("</ul>");
    }
    out + "</section>"
}
