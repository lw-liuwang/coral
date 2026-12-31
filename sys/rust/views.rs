use crate::{
    Result,
    content::*,
    forms::writing_surface,
    markdown::{RenderedHeading, escape, strip_extension, view_url},
    search::{query_hits, tokens},
    string,
    vault::*,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

pub type Fields = BTreeMap<String, String>;
pub fn field<'a>(fields: &'a Fields, key: &str) -> &'a str {
    fields.get(key).map(String::as_str).unwrap_or("")
}
pub fn query(values: &[(&str, &str)]) -> String {
    let ordered: BTreeMap<_, _> = values.iter().copied().collect();
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(ordered)
        .finish()
}
pub fn directory_url(id: &str, dir: &str) -> String {
    format!("/?{}", query(&[("vault", id), ("directory", dir)]))
}
pub fn document_anchor(uri: &str) -> String {
    format!("doc-{}", &digest(uri.as_bytes())[..16])
}
pub fn icon(name: &str) -> String {
    format!(
        r#"<i data-lucide="{}" aria-hidden="true"></i>"#,
        escape(name)
    )
}
pub fn button(href: &str, label: &str, symbol: &str, primary: bool) -> String {
    format!(
        r#"<a class="btn{}" href="{}">{}<span>{}</span></a>"#,
        if primary { " primary" } else { "" },
        escape(href),
        if symbol.is_empty() {
            String::new()
        } else {
            icon(symbol)
        },
        escape(label)
    )
}
pub fn copy_button(uri: &str, label: &str) -> String {
    let label = if label.is_empty() {
        "复制 Coral 链接"
    } else {
        label
    };
    format!(
        r#"<button class="btn" type="button" data-copy="{}" title="{}" aria-label="{}">{}<span>复制链接</span></button>"#,
        escape(uri),
        escape(label),
        escape(label),
        icon("copy")
    )
}
pub fn menu(label: &str, content: &str, text: &str, symbol: &str) -> String {
    format!(
        r#"<details class="tools-menu"><summary class="btn" aria-label="{}" title="{}">{}<span>{}</span></summary><div class="menu-content">{content}</div></details>"#,
        escape(label),
        escape(label),
        icon(if symbol.is_empty() {
            "ellipsis"
        } else {
            symbol
        }),
        escape(if text.is_empty() { "更多" } else { text })
    )
}
pub fn alert(message: &str) -> String {
    if message.is_empty() {
        String::new()
    } else {
        format!(
            r#"<div class="alert" role="alert">{}</div>"#,
            escape(message)
        )
    }
}
pub fn hidden(name: &str, value: &str) -> String {
    format!(
        r#"<input type="hidden" name="{name}" value="{}">"#,
        escape(value)
    )
}
pub fn drawer_button(name: &str, label: &str, id: &str) -> String {
    format!(
        r#"<button type="button" data-drawer-toggle="{name}" aria-label="收起{label}" title="收起{label}" aria-controls="{id}" aria-expanded="true">{label}</button>"#
    )
}
pub fn search_return(value: &str) -> String {
    if value.len() > 5000 || !(value == "/search" || value.starts_with("/search?")) {
        return String::new();
    }
    let Ok(url) = url::Url::parse(&format!("http://coral.invalid{value}")) else {
        return String::new();
    };
    if url.path() != "/search" || url.host_str() != Some("coral.invalid") {
        return String::new();
    }
    let values: Fields = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let q = field(&values, "q");
    let vault = field(&values, "vault");
    let cursor = if field(&values, "cursor").is_empty() {
        "0"
    } else {
        field(&values, "cursor")
    };
    if q.encode_utf16().count() > 500
        || !vault.is_empty() && !crate::config::valid_id(vault)
        || cursor.len() > 9
        || cursor.parse::<usize>().is_err()
    {
        return String::new();
    }
    let fragment = url
        .fragment()
        .filter(|s| s.len() == 20 && s.starts_with("doc-"))
        .map(|s| format!("#{s}"))
        .unwrap_or_default();
    format!(
        "/search?{}{fragment}",
        query(&[("q", q), ("vault", vault), ("cursor", cursor)])
    )
}
pub fn with_return(target: &str, return_to: &str) -> String {
    let valid = search_return(return_to);
    if valid.is_empty() {
        target.into()
    } else {
        format!(
            "{target}{}return_to={}",
            if target.contains('?') { "&" } else { "?" },
            encode_uri(&valid)
        )
    }
}
pub fn return_query(return_to: &str) -> String {
    url::Url::parse(&format!("http://coral.invalid{return_to}"))
        .ok()
        .and_then(|u| {
            u.query_pairs()
                .find(|(k, _)| k == "q")
                .map(|(_, v)| v.into_owned())
        })
        .unwrap_or_default()
}
pub fn action_link(action: &str, uri: &str, label: &str, from: &str, return_to: &str) -> String {
    format!(
        r#"<a class="btn" href="{}" title="{}" aria-label="{}">{}<span>{}</span></a>"#,
        escape(&with_return(
            &format!("/{action}?{}", query(&[("uri", uri), ("from", from)])),
            return_to
        )),
        escape(label),
        escape(label),
        icon(if action == "rename" {
            "text-cursor-input"
        } else {
            "folder-input"
        }),
        if action == "rename" {
            "重命名"
        } else {
            "移动"
        }
    )
}
pub fn delete_form(
    action: &str,
    uri: &str,
    version: &str,
    note_version: &str,
    message: &str,
    label: &str,
) -> String {
    format!(
        r#"<form class="row-delete" action="{action}" method="post" data-confirm="{}">{}{}{}<button type="submit" class="btn danger" title="{}" aria-label="{}">{}<span>删除</span></button></form>"#,
        escape(message),
        hidden("uri", uri),
        hidden("version", version),
        hidden("note_version", note_version),
        escape(label),
        escape(label),
        icon("trash-2")
    )
}
#[derive(Default)]
pub struct PageOptions {
    pub vault_id: String,
    pub directory: String,
    pub filename: String,
    pub query: String,
    pub header: String,
    pub has_directory: bool,
    pub search_scope: bool,
    pub document_count: Option<usize>,
    pub outline: Vec<RenderedHeading>,
    pub notes: Option<Vec<Document>>,
    pub current_note: String,
    pub return_to: String,
}
impl Registry {
    pub fn layout(
        &self,
        title: &str,
        content: &str,
        nonce: &str,
        o: PageOptions,
    ) -> Result<String> {
        let vaults = self.vaults()?;
        let name = vaults
            .iter()
            .find(|v| v.id == o.vault_id)
            .map_or("知识库", |v| v.name.as_str());
        let mut search = format!(
            r#"<form class="search-form" role="search" action="/search" method="get"><div class="search-query"><input type="search" name="q" aria-label="搜索知识库" placeholder="搜索笔记…" maxlength="500" value="{}"><button class="icon-btn" type="submit" aria-label="搜索" title="搜索">{}</button></div>"#,
            escape(&o.query),
            icon("search")
        );
        if o.search_scope {
            search.push_str(r#"<select name="vault" aria-label="搜索范围"><option value="">全部知识库</option>"#);
            for v in &vaults {
                search.push_str(&format!(
                    r#"<option value="{}"{}>{}</option>"#,
                    escape(&v.id),
                    if v.id == o.vault_id { " selected" } else { "" },
                    escape(&v.name)
                ));
            }
            search.push_str("</select>");
        }
        search.push_str("</form>");
        let mut vault_links = format!(
            r#"<nav class="sidebar-nav" aria-label="知识库列表"><a href="/" aria-label="管理知识库">{}<span>全部知识库</span></a>"#,
            icon("library")
        );
        for v in &vaults {
            vault_links.push_str(&format!(
                r#"<a href="{}" aria-label="打开知识库：{}"{}>{}<span>{}</span></a>"#,
                escape(&directory_url(&v.id, "")),
                escape(&v.name),
                if v.id == o.vault_id {
                    r#" aria-current="true""#
                } else {
                    ""
                },
                icon("folder"),
                escape(&v.name)
            ));
        }
        vault_links.push_str("</nav>");
        let tree = if !o.vault_id.is_empty() && o.has_directory {
            self.folder_tree(&o.vault_id, &o.directory)?
        } else {
            String::new()
        };
        let trash = if o.vault_id.is_empty() {
            "/trash".into()
        } else {
            format!("/trash?vault={}", encode_uri(&o.vault_id))
        };
        let sidebar = format!(
            r#"<aside class="sidebar" id="folder-drawer" data-drawer="folders" aria-label="知识库导航"><a class="brand" href="/" aria-label="coral · 全部知识库">{} coral</a><a class="sidebar-todos" href="/todolists">{}待办</a>{search}{}<div class="sidebar-scroll">{tree}</div><a class="sidebar-trash" href="{}">{}回收站</a></aside>"#,
            icon("library"),
            icon("list-todo"),
            menu("切换知识库", &vault_links, name, "library"),
            escape(&trash),
            icon("trash-2")
        );
        let mut crumbs = String::new();
        if !o.vault_id.is_empty() {
            let mut cc = vec![
                ("全部知识库".into(), "/".into()),
                (name.to_string(), directory_url(&o.vault_id, "")),
            ];
            let parts = safe_parts(&o.directory, true)?;
            for (i, p) in parts.iter().enumerate() {
                cc.push((
                    p.to_string(),
                    directory_url(&o.vault_id, &parts[..=i].join("/")),
                ));
            }
            if !o.filename.is_empty() {
                cc.push((o.filename.clone(), String::new()));
            }
            crumbs.push_str(r#"<nav class="breadcrumbs" aria-label="当前位置">"#);
            for (i, (label, href)) in cc.iter().enumerate() {
                if i > 0 {
                    crumbs.push_str(r#"<span aria-hidden="true">/</span>"#);
                }
                let last = i + 1 == cc.len();
                let current = if last { r#" aria-current="page""# } else { "" };
                let mut value = if href.is_empty() {
                    format!("<span{current}>{}</span>", escape(label))
                } else {
                    format!(
                        r#"<a href="{}"{current}>{}</a>"#,
                        escape(href),
                        escape(label)
                    )
                };
                if last && let Some(count) = o.document_count {
                    value = format!(r#"<h1>{value}<span class="muted">{count} 个文档</span></h1>"#);
                }
                crumbs.push_str(&value);
            }
            crumbs.push_str("</nav>");
        }
        let mut note_list = String::new();
        let mut class = "app-shell".to_string();
        if let Some(notes) = &o.notes {
            class.push_str(" has-note-list");
            let mut titles = HashMap::new();
            for d in notes {
                *titles.entry(&d.title).or_insert(0) += 1;
            }
            note_list.push_str(r#"<aside class="reading-notes" id="note-drawer" data-drawer="notes" aria-label="笔记导航"><nav class="note-list-scroll" aria-label="当前文件夹笔记"><ul>"#);
            for d in notes {
                let duplicate = titles[&d.title] > 1;
                let label = format!(
                    "打开笔记：{}{}",
                    d.title,
                    if duplicate {
                        format!("（{}）", filename(&d.relative))
                    } else {
                        String::new()
                    }
                );
                note_list.push_str(&format!(
                    r#"<li><a href="{}" aria-label="{}" title="{}"{}><span>{}</span>{}</a></li>"#,
                    escape(&with_return(&view_url(&d.uri), &o.return_to)),
                    escape(&label),
                    escape(filename(&d.relative)),
                    if d.uri == o.current_note {
                        r#" aria-current="page""#
                    } else {
                        ""
                    },
                    escape(&d.title),
                    if duplicate {
                        format!("<small>{}</small>", escape(filename(&d.relative)))
                    } else {
                        String::new()
                    }
                ));
            }
            note_list.push_str("</ul></nav></aside>");
        }
        let mut outline = String::new();
        if !o.outline.is_empty() || o.notes.is_some() {
            class.push_str(" has-article-outline");
            outline.push_str(r#"<aside class="reading-outline" id="chapter-drawer" data-drawer="chapters" aria-label="文章导航"><nav class="article-toc-scroll" data-article-toc aria-label="文章目录"><ol>"#);
            let mut levels = vec![];
            for h in &o.outline {
                while levels.last().is_some_and(|level| *level >= h.level) {
                    levels.pop();
                }
                outline.push_str(&format!(
                    r##"<li class="toc-depth-{}"><a href="#{}">{}</a></li>"##,
                    levels.len(),
                    escape(&encode_uri(&h.id)),
                    escape(&h.title)
                ));
                levels.push(h.level);
            }
            outline.push_str("</ol></nav></aside>");
        }
        let mut controls = drawer_button("folders", "目录", "folder-drawer");
        if !note_list.is_empty() {
            controls += &drawer_button("notes", "笔记", "note-drawer");
        }
        if !outline.is_empty() {
            controls += &drawer_button("chapters", "章节", "chapter-drawer");
        }
        let navigation = format!(
            r#"<div class="drawer-controls" role="group" aria-label="侧栏" hidden>{controls}</div>"#
        );
        let mut header = if crumbs.is_empty() {
            format!(
                r#"<div class="workspace-header">{navigation}<div class="header-content">{}</div></div>"#,
                o.header
            )
        } else {
            format!(
                r#"<div class="workspace-header">{navigation}<div class="header-content">{crumbs}</div></div>{}"#,
                o.header
            )
        };
        let top_class = if o.document_count.is_some() {
            header = format!(r#"<div class="page-head">{header}</div>"#);
            "topbar directory-header"
        } else {
            "topbar"
        };
        Ok(format!(
            r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="editor-style-nonce" content="{}"><title>{} · coral</title><link rel="icon" type="image/svg+xml" href="/static/coral.svg"><script src="/static/drawers.js"></script><link rel="stylesheet" href="/static/coral.css"><link rel="stylesheet" href="/static/highlight.css"><link rel="stylesheet" href="/static/katex/katex.min.css"></head><body class="{class}">{sidebar}{note_list}{outline}<main class="workspace"><header class="{top_class}">{header}</header><div class="page-content">{content}</div></main><script type="module" src="/static/client.js"></script></body></html>"#,
            escape(nonce),
            escape(title)
        ))
    }
    pub fn folder_tree(&self, id: &str, dir: &str) -> Result<String> {
        let scan = self.scan(id)?;
        let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
        for d in &scan.directories {
            if !d.is_empty() {
                children.entry(parent(d)).or_default().push(d);
            }
        }
        fn link(id: &str, path: &str, label: &str, dir: &str) -> String {
            let accessible = if path.is_empty() { "根目录" } else { path };
            format!(
                r#"<a href="{}" aria-label="打开文件夹：{}" title="{}"{}>{}<span>{}</span></a>"#,
                escape(&directory_url(id, path)),
                escape(accessible),
                escape(accessible),
                if path == dir {
                    r#" aria-current="page""#
                } else {
                    ""
                },
                icon("folder"),
                escape(label)
            )
        }
        fn branch(
            id: &str,
            path: &str,
            dir: &str,
            children: &HashMap<&str, Vec<&str>>,
            html: &mut String,
        ) {
            html.push_str("<li>");
            if let Some(nodes) = children.get(path) {
                html.push_str(&format!(
                    r#"<details{}><summary aria-label="展开或收起文件夹：{}">{}</summary><ul>"#,
                    if path == dir || dir.starts_with(&format!("{path}/")) {
                        " open"
                    } else {
                        ""
                    },
                    escape(path),
                    link(id, path, filename(path), dir)
                ));
                for node in nodes {
                    branch(id, node, dir, children, html);
                }
                html.push_str("</ul></details>");
            } else {
                html.push_str(&link(id, path, filename(path), dir));
            }
            html.push_str("</li>");
        }
        let mut html = format!(
            r#"<nav class="folder-tree" aria-label="目录树">{}<ul>"#,
            link(id, "", "根目录", dir)
        );
        if let Some(nodes) = children.get("") {
            for node in nodes {
                branch(id, node, dir, &children, &mut html);
            }
        }
        html.push_str("</ul></nav>");
        Ok(html)
    }
    pub fn catalog(&self, nonce: &str, trashed: bool, result: &str) -> Result<String> {
        let listing = self.list_vaults()?;
        let vaults = listing["vaults"].as_array().unwrap();
        let header = format!(
            r#"<div class="page-head"><h1>知识库 <span class="muted">{} 个</span></h1><div class="btns">{}</div></div>"#,
            vaults.len(),
            button("/vaults/new", "创建知识库", "folder-plus", true)
        );
        let mut content = self.web_result_notice(result);
        if trashed {
            content.push_str(r#"<div class="alert ok" role="status">知识库已移入回收站。</div>"#);
        }
        content.push_str(r#"<ul class="vault-list">"#);
        for v in vaults {
            let name = string(&v["name"]);
            let available = v["available"] == true;
            let title = if available {
                format!(
                    r#"<a href="/?vault={}">{}</a>"#,
                    encode_uri(string(&v["id"])),
                    escape(name)
                )
            } else {
                escape(name)
            };
            let count = if available {
                format!("{} 个文档", v["document_count"])
            } else {
                "暂不可用".into()
            };
            let mut actions = copy_button(string(&v["uri"]), &format!("复制 Coral 链接：{name}"));
            if available || v["external"] == true {
                let message = if v["external"] == true {
                    format!("移除外部知识库「{name}」的注册？原文件保留。")
                } else {
                    format!("将知识库「{name}」及全部内容移入回收站？")
                };
                actions += &format!(
                    r#"<form action="/vaults/delete" method="post" data-confirm="{}">{}{}<button class="btn danger" aria-label="删除知识库：{}">{}<span>删除</span></button></form>"#,
                    escape(&message),
                    hidden("vault", string(&v["id"])),
                    hidden("version", string(&v["version"])),
                    escape(name),
                    icon("trash-2")
                );
            }
            content += &format!(
                r#"<li><div class="vault-description"><h2>{title}</h2>{}</div><span class="muted">{count}</span><div class="row-actions">{}</div></li>"#,
                if string(&v["description"]).is_empty() {
                    String::new()
                } else {
                    format!("<p>{}</p>", escape(string(&v["description"])))
                },
                menu(&format!("知识库操作：{name}"), &actions, "", "")
            );
        }
        content.push_str("</ul>");
        self.layout(
            "知识库",
            &content,
            nonce,
            PageOptions {
                header,
                ..Default::default()
            },
        )
    }
    pub fn home(&self, id: &str, dir: &str, nonce: &str, q: &Fields) -> Result<String> {
        let vault = self.vault(id)?;
        let listing = self.browse(id, dir)?;
        let mut content = self.web_result_notice(field(q, "result"));
        content += &self.operation_notice(id, field(q, "operation"));
        content += &format!(
            r#"<section data-directory-drafts data-vault="{}" data-directory="{}" hidden></section><section class="reading-resume" data-reading-resume hidden aria-label="阅读进度"><div><a data-resume-title></a></div><div class="btns"><a class="btn" data-resume-open>继续阅读</a><a class="btn primary" data-resume-next>下一篇</a></div></section>"#,
            escape(id),
            escape(dir)
        );
        if field(q, "deleted") == "1" {
            content.push_str(r#"<div class="alert ok" role="status">已移入知识库回收站。</div>"#);
        }
        if listing.skipped > 0 {
            content += &alert(&format!(
                "{} 个文档无法读取或超过大小限制。",
                listing.skipped
            ));
        }
        let row = |d: &Document| {
            let file = filename(&d.relative);
            let label = if strip_extension(file) != d.title {
                format!(r#"<span class="muted">{}</span>"#, escape(file))
            } else {
                String::new()
            };
            let actions = copy_button(&d.uri, &format!("复制文档 URI：{}", d.title))
                + &action_link(
                    "rename",
                    &d.uri,
                    &format!("重命名文档：{}", d.title),
                    "",
                    "",
                )
                + &action_link("move", &d.uri, &format!("移动文档：{}", d.title), "", "")
                + &delete_form(
                    "/delete",
                    &d.uri,
                    &d.version,
                    &d.note_version,
                    &format!("将笔记「{}」及全部语言版本移入知识库回收站？", d.relative),
                    &format!("删除文档：{}", d.title),
                );
            let updated = d
                .metadata
                .get("updated")
                .map(value_text)
                .unwrap_or_default();
            format!(
                r#"<li id="{}" data-document-uri="{}"><div class="file-entry"><a class="page-link" href="{}">{}{}</a><span class="reading-marker" hidden>上次阅读</span>{label}</div><span class="muted file-updated">{}</span><div class="row-actions">{}</div></li>"#,
                document_anchor(&d.uri),
                escape(&d.uri),
                escape(&view_url(&d.uri)),
                icon("file-text"),
                escape(&d.title),
                escape(&updated),
                menu(&format!("文档操作：{}", d.title), &actions, "", "")
            )
        };
        content += &format!(
            r#"<ul class="page-list file-list" data-reading-list="{}">"#,
            escape(&resource_uri(id, dir))
        );
        if !dir.is_empty() {
            content += &format!(
                r#"<li><a href="{}">{}上级目录</a></li>"#,
                escape(&directory_url(id, parent(dir))),
                icon("corner-left-up")
            );
        }
        for d in listing.documents.iter().filter(|d| is_index(&d.relative)) {
            content += &row(d);
        }
        for folder in &listing.directories {
            let actions = copy_button(&folder.uri, &format!("复制文件夹 URI：{}", folder.name))
                + &action_link(
                    "rename",
                    &folder.uri,
                    &format!("重命名文件夹：{}", folder.name),
                    "",
                    "",
                )
                + &delete_form(
                    "/delete-directory",
                    &folder.uri,
                    &folder.version,
                    "",
                    &format!(
                        "删除文件夹「{}」？其中全部 {} 个文件（含附件）和子目录将一起移入知识库回收站。",
                        folder.relative, folder.file_count
                    ),
                    &format!("删除文件夹：{}", folder.name),
                );
            content += &format!(
                r#"<li><div class="file-entry"><a class="page-link" href="{}">{}{}</a><span class="muted">{} 个文档</span></div><div class="row-actions">{}</div></li>"#,
                escape(&directory_url(id, &folder.relative)),
                icon("folder"),
                escape(&folder.name),
                folder.document_count,
                menu(&format!("文件夹操作：{}", folder.name), &actions, "", "")
            );
        }
        for d in listing.documents.iter().filter(|d| !is_index(&d.relative)) {
            content += &row(d);
        }
        content.push_str("</ul>");
        if listing.documents.is_empty() && listing.directories.is_empty() {
            content.push_str(r#"<div class="empty"><p>此目录暂无文档。</p></div>"#);
        }
        let import = format!(
            r#"<form class="kb-upload" action="/upload" method="post" enctype="multipart/form-data">{}{}<input type="file" name="files" accept=".md,.markdown" multiple required aria-label="Markdown 文档"><button class="btn" type="submit">{}上传 Markdown</button></form>"#,
            hidden("vault", id),
            hidden("directory", dir),
            icon("upload")
        );
        let mut tools = button(
            &format!(
                "/directories/new?{}",
                query(&[("vault", id), ("directory", dir)])
            ),
            "创建文件夹",
            "folder-plus",
            false,
        );
        if !dir.is_empty() {
            tools += &action_link(
                "rename",
                &resource_uri(id, dir),
                "重命名当前文件夹",
                "directory",
                "",
            );
        }
        tools += &copy_button(&resource_uri(id, dir), "");
        tools += &button(
            &format!("/lint?vault={}", encode_uri(id)),
            "结构检查",
            "scan-search",
            false,
        );
        let header = format!(
            r#"<div class="btns">{}{}{}</div>"#,
            button(
                &format!("/new?{}", query(&[("vault", id), ("directory", dir)])),
                "创建文档",
                "file-plus",
                true
            ),
            menu("导入文档", &import, "导入", "upload"),
            menu("知识库工具", &tools, "", "")
        );
        self.layout(
            &vault.name,
            &content,
            nonce,
            PageOptions {
                vault_id: id.into(),
                directory: dir.into(),
                has_directory: true,
                header,
                document_count: Some(if dir.is_empty() {
                    listing.total
                } else {
                    listing.documents.len()
                }),
                ..Default::default()
            },
        )
    }
    pub fn operation_notice(&self, id: &str, op: &str) -> String {
        if op.is_empty() {
            return String::new();
        }
        let Ok(report) = self.report(id, op) else {
            return String::new();
        };
        let mut out = r#"<section class="operation-result" aria-label="整理结果">"#.to_string();
        if let Some(items) = report["updated_documents"]
            .as_array()
            .filter(|a| !a.is_empty())
        {
            out += &format!(
                "<details><summary>已更新 {} 篇笔记的链接</summary><ul>",
                items.len()
            );
            for d in items {
                let uri = string(&d["uri"]);
                let label = parse_uri(uri)
                    .map(|(id, rel)| format!("{id}/{rel}"))
                    .unwrap_or_default();
                out += &format!(
                    r#"<li><a href="{}">{}</a></li>"#,
                    escape(&view_url(uri)),
                    escape(&label)
                );
            }
            out.push_str("</ul></details>");
        }
        if let Some(items) = report["unresolved_links"]
            .as_array()
            .filter(|a| !a.is_empty())
        {
            out += &format!(
                "<details><summary>有 {} 处引用未处理</summary><ul>",
                items.len()
            );
            for d in items {
                let uri = string(&d["uri"]);
                out += &format!(
                    r#"<li><a href="{}">{}</a>：{} · {}</li>"#,
                    escape(&view_url(uri)),
                    escape(uri),
                    escape(string(&d["target"])),
                    escape(string(&d["reason"]))
                );
            }
            out.push_str("</ul></details>");
        }
        out + "</section>"
    }
    pub fn document_page(
        &self,
        uri: &str,
        nonce: &str,
        return_to: &str,
        op: &str,
    ) -> Result<String> {
        let (id, relative) = parse_uri(uri)?;
        let uri = resource_uri(&id, &relative);
        let family = self.family(&uri)?;
        let d = family.versions.iter().find(|v| v.uri == uri).unwrap();
        let dir = parent(&family.primary.relative);
        let scan = self.scan(&d.vault_id)?;
        let links = self.links(&d.vault_id, &scan);
        let mut rendered = self.render_document(&scan, d, &links);
        let mut title_anchor = String::new();
        if rendered.html.starts_with("<h1 ")
            && let Some(end) = rendered.html.find("</h1>")
        {
            if !rendered.headings.is_empty() {
                title_anchor = format!(r#" id="{}""#, escape(&rendered.headings.remove(0).id));
            }
            rendered.html = rendered.html[end + 5..].trim_start_matches('\n').into();
        }
        let (other, other_label, button_label) = if d.language() == "en" {
            ("zh", "中文", "中文")
        } else {
            ("en", "英文", "English")
        };
        let mut language_link = String::new();
        for version in &family.versions {
            if version.language() == other {
                language_link = format!(
                    r#"<a class="btn" href="{}" aria-label="切换到{other_label}"><span lang="{other}">{button_label}</span></a>"#,
                    escape(&with_return(&view_url(&version.uri), return_to))
                );
            }
        }
        let return_url = format!(
            "{}#{}",
            directory_url(&d.vault_id, dir),
            document_anchor(&family.primary.uri)
        );
        let mut actions = button(&return_url, "所在目录", "folder", false);
        if language_link.is_empty() {
            let target = if family.grouped {
                format!(
                    "/languages/new?{}",
                    query(&[("uri", &d.uri), ("language", other)])
                )
            } else {
                format!("/languages/new?{}", query(&[("uri", &d.uri)]))
            };
            actions += &button(
                &with_return(&target, return_to),
                &if family.grouped {
                    format!("添加{other_label}版")
                } else {
                    "添加语言版本".into()
                },
                "",
                false,
            );
        }
        actions += &copy_button(&d.uri, "");
        actions += &action_link(
            "rename",
            &family.primary.uri,
            "重命名",
            "document",
            return_to,
        );
        actions += &action_link("move", &family.primary.uri, "移动", "document", return_to);
        actions += &button(
            &format!("/download?uri={}", encode_uri(&d.uri)),
            "下载",
            "download",
            false,
        );
        actions += &delete_form(
            "/delete",
            &family.primary.uri,
            &family.primary.version,
            &family.signature(),
            "将这篇笔记的全部语言版本移入知识库回收站？",
            "删除",
        );
        let edit_button = format!(
            r#"<button class="icon-btn" data-inline-edit-toggle hidden type="button" aria-label="编辑" title="编辑">{}</button>"#,
            icon("pencil")
        );
        let save_button = format!(
            r#"<button class="btn primary" data-inline-save hidden form="document-edit-form" type="submit">{}<span>保存</span></button>"#,
            icon("save")
        );
        let return_button = format!(
            r#"<a class="btn" data-inline-return hidden href="{}">{}<span>返回阅读</span></a>"#,
            escape(&with_return(&view_url(&d.uri), return_to)),
            icon("arrow-left")
        );
        let header = format!(
            r#"<div class="page-head"><h1{title_anchor}>{}</h1><div class="btns">{}{}{}{}{}{}</div></div>"#,
            escape(&d.title),
            if return_to.is_empty() {
                String::new()
            } else {
                button(return_to, "返回搜索", "arrow-left", false)
            },
            language_link,
            edit_button,
            return_button,
            save_button,
            menu("文档操作", &actions, "", "")
        );
        let preview = format!(
            r#"<input type="hidden" id="preview-vault" value="{}"><input type="hidden" id="preview-uri" value="{}">"#,
            escape(&d.vault_id),
            escape(&d.uri)
        );
        let edit_form = format!(
            r#"<form id="document-edit-form" class="writing-form inline-writing-form" action="/edit" method="post" hidden data-inline-edit-form>{}{}{}{}{}{}</form>"#,
            hidden("uri", &d.uri),
            hidden("version", &d.version),
            hidden("return_to", return_to),
            preview,
            writing_surface(&d.raw, "Markdown 正文"),
            format_args!(
                r#"<div id="conflict-actions" class="btns" hidden><a class="btn" data-latest-document href="{}" target="_blank" rel="noopener">查看最新版本</a><button class="btn" type="button" data-download-draft hidden>下载我的草稿</button></div>"#,
                escape(&with_return(&view_url(&d.uri), return_to))
            )
        );
        let native_writing = format!(
            r#"<noscript><style nonce="{}">[data-inline-edit-form][hidden]{{display:block!important}}[data-inline-save][hidden]{{display:inline-flex!important}}</style></noscript>"#,
            escape(nonce)
        );
        let mut content = self.operation_notice(&d.vault_id, op)
            + &alert(&d.warning)
            + &native_writing
            + &format!(
                r#"<div class="update-notice alert" role="alert" data-document-update-error hidden></div><div class="update-notice" data-reading-update hidden role="status"><span>笔记已更新</span><button class="btn" type="button" data-load-update>加载更新</button></div><article class="md-body" lang="{}" data-inline-edit-trigger data-reading-version="{}" data-reading-note-version="{}" data-reading-note="{}" data-reading-document="{}" data-reading-directory="{}">{}</article>{edit_form}"#,
                d.language(),
                d.version,
                family.signature(),
                escape(&family.primary.uri),
                escape(&d.uri),
                escape(&resource_uri(&d.vault_id, dir)),
                rendered.html
            );
        let siblings: Vec<_> = scan
            .primary_documents()
            .filter(|n| parent(&n.relative) == dir)
            .map(|n| scan.groups[&n.uri].describe(n.clone()))
            .collect();
        if let Some(index) = siblings.iter().position(|n| n.uri == family.primary.uri) {
            let neighbor = |at: Option<usize>, next: bool| {
                let Some(other) = at.and_then(|at| siblings.get(at)) else {
                    return r#"<div aria-hidden="true"></div>"#.into();
                };
                let (label, rel, symbol, extra) = if next {
                    ("下一篇", "next", "chevron-right", " reading-next")
                } else {
                    ("上一篇", "prev", "chevron-left", "")
                };
                format!(
                    r#"<a class="reading-neighbor{extra}" rel="{rel}" href="{}"><span class="reading-direction">{}{label}</span><span class="reading-title">{}</span></a>"#,
                    escape(&with_return(
                        &format!("{}&reading=start", view_url(&other.uri)),
                        return_to
                    )),
                    icon(symbol),
                    escape(&other.title)
                )
            };
            content += &format!(
                r#"<nav class="reading-nav reading-nav-bottom" aria-label="文末阅读导航">{}<div class="reading-position"><span>第 {} / {} 篇</span><a href="{}">返回目录</a></div>{}</nav>"#,
                neighbor(index.checked_sub(1), false),
                index + 1,
                siblings.len(),
                escape(&return_url),
                neighbor(Some(index + 1), true)
            );
        }
        let targets: HashSet<_> = family.versions.iter().map(|d| d.uri.clone()).collect();
        let mut backlinks = vec![];
        let mut seen = HashSet::new();
        for other in &scan.documents {
            let mut previous = None;
            if other.wiki_targets().iter().any(|t| {
                if previous == Some(t) {
                    return false;
                }
                previous = Some(t);
                links
                    .resolve(t, Some(other), false)
                    .is_some_and(|d| targets.contains(&d.uri))
            }) {
                let primary = &scan.groups[&other.uri].primary;
                if primary.uri != family.primary.uri && seen.insert(primary.uri.clone()) {
                    backlinks.push(primary);
                }
            }
        }
        if !backlinks.is_empty() {
            content += &format!(
                r#"<section class="backlinks"><h2>反向链接 <span class="muted">{}</span></h2><ul>"#,
                backlinks.len()
            );
            for other in backlinks {
                content += &format!(
                    r#"<li><a href="{}">{}</a></li>"#,
                    escape(&view_url(&other.uri)),
                    escape(&other.title)
                );
            }
            content.push_str("</ul></section>");
        }
        let properties: Vec<_> = d
            .metadata
            .iter()
            .filter(|(key, _)| {
                !["title", "coral_note_id", "coral_language", "coral_primary"]
                    .contains(&key.as_str())
            })
            .collect();
        if !properties.is_empty() {
            content.push_str(r#"<details class="meta"><summary>文档属性</summary><dl>"#);
            for (key, value) in properties {
                content += &format!(
                    "<dt>{}</dt><dd>{}</dd>",
                    escape(key),
                    escape(&value_text(value))
                );
            }
            content.push_str("</dl></details>");
        }
        self.layout(
            &d.title,
            &content,
            nonce,
            PageOptions {
                vault_id: d.vault_id.clone(),
                directory: dir.into(),
                filename: filename(&family.primary.relative).into(),
                has_directory: true,
                header,
                outline: rendered.headings,
                query: return_query(return_to),
                notes: Some(siblings),
                current_note: family.primary.uri.clone(),
                return_to: return_to.into(),
                ..Default::default()
            },
        )
    }
    pub fn search_page(&self, id: &str, q: &str, cursor: usize, nonce: &str) -> Result<String> {
        let id = id.trim();
        let found = if q.trim().is_empty() {
            json!({"results":[],"total":0,"next_cursor":null,"unavailable_vaults":[],"skipped_documents":0})
        } else {
            self.search(q, id, self.config.search.results_per_page, cursor)?
        };
        let results = found["results"].as_array().unwrap();
        let page_url = |offset: usize| {
            format!(
                "/search?{}",
                query(&[("q", q), ("vault", id), ("cursor", &offset.to_string())])
            )
        };
        let vaults = self.vaults()?;
        let mut content = String::new();
        let unavailable = found["unavailable_vaults"].as_array().unwrap();
        if !unavailable.is_empty() {
            let unavailable_names: Vec<_> = vaults
                .iter()
                .filter(|vault| unavailable.contains(&json!(resource_uri(&vault.id, ""))))
                .map(|vault| vault.name.as_str())
                .collect();
            content += &alert(&format!(
                "部分知识库暂不可用，未包含在搜索结果中：{}。",
                unavailable_names.join("、")
            ));
        }
        let skipped = found["skipped_documents"].as_u64().unwrap_or(0);
        if skipped > 0 {
            content += &alert(&format!(
                "{skipped} 个文档无法读取或超过大小限制，未包含在搜索结果中。"
            ));
        }
        let names: HashMap<_, _> = vaults.into_iter().map(|v| (v.id, v.name)).collect();
        for item in results {
            let uri = string(&item["uri"]);
            let note = if string(&item["note_uri"]).is_empty() {
                uri
            } else {
                string(&item["note_uri"])
            };
            let rel = parse_uri(note)?.1;
            let vault = string(&item["vault_id"]);
            content += &format!(
                r#"<div class="result-item" id="{}" data-document-uri="{}"><a href="{}">{}</a>{}<a class="result-location" href="{}" aria-label="打开结果目录：{}">{} / {}</a><p class="snippet">{}</p></div>"#,
                document_anchor(note),
                escape(note),
                escape(&with_return(
                    &view_url(uri),
                    &format!("{}#{}", page_url(cursor), document_anchor(note))
                )),
                highlight(string(&item["title"]), q),
                copy_button(uri, &format!("复制 Coral 链接：{}", string(&item["title"]))),
                escape(&format!(
                    "{}#{}",
                    directory_url(vault, parent(&rel)),
                    document_anchor(note)
                )),
                escape(&rel),
                escape(names.get(vault).map(String::as_str).unwrap_or("")),
                highlight(&rel, q),
                highlight(string(&item["snippet"]), q)
            );
        }
        if results.is_empty() {
            content += &format!(
                r#"<div class="empty">{}</div>"#,
                if q.is_empty() {
                    "输入标题、正文或路径关键词搜索笔记。"
                } else {
                    "没有找到匹配的内容。"
                }
            );
        }
        content.push_str(r#"<nav class="pagination" aria-label="搜索分页">"#);
        if cursor > 0 {
            content += &button(
                &page_url(cursor.saturating_sub(self.config.search.results_per_page)),
                "上一页",
                "chevron-left",
                false,
            );
        }
        if let Some(next) = found["next_cursor"].as_u64() {
            content += &button(&page_url(next as usize), "下一页", "chevron-right", false);
        }
        content.push_str("</nav>");
        let header = format!(
            r#"<div class="page-head"><h1>搜索 <span class="muted">{} 条结果</span></h1></div>"#,
            found["total"]
        );
        self.layout(
            "搜索",
            &content,
            nonce,
            PageOptions {
                vault_id: id.into(),
                query: q.into(),
                search_scope: true,
                header,
                ..Default::default()
            },
        )
    }
}
pub fn highlight(text: &str, query: &str) -> String {
    let phrases: Vec<_> = query.split_whitespace().map(tokens).collect();
    let hits = query_hits(&tokens(text), &phrases);
    let mut out = String::new();
    let mut offset = 0;
    for hit in hits {
        if hit.end <= offset {
            continue;
        }
        let start = hit.start.max(offset);
        out += &escape(&text[offset..start]);
        out += "<mark>";
        out += &escape(&text[start..hit.end]);
        out += "</mark>";
        offset = hit.end;
    }
    out + &escape(&text[offset..])
}
pub fn value_text(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| value.to_string())
}
