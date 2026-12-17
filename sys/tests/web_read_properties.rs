use axum::{
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use coral::{
    config::Config,
    content::{digest, resource_uri},
    web::App,
};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use serde_json::{Value, json};
use std::{fs, sync::Arc, time::Duration};
use tokio::time::timeout;

const SOURCE: &str =
    "# Intro\n012\n\n## Selected\nA😀中\n\n### Child\nNested Target.\n\n## Later\nTail.\n";
const URI: &str = "coral://vault/default/01.md";

fn fixture() -> (tempfile::TempDir, Arc<App>) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("obsdian/default");
    fs::create_dir_all(&root).unwrap();
    for name in ["01.md", "02.md", "03.md"] {
        fs::write(root.join(name), SOURCE).unwrap();
    }
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    (directory, app)
}

async fn get(app: &Arc<App>, target: &str) -> (u16, HeaderMap, Value) {
    timeout(Duration::from_secs(5), async {
        let request = Request::builder()
            .uri(target)
            .header("accept", "application/json")
            .body(Body::empty())
            .unwrap();
        let response = TowerToHyperService::new(app.clone().router())
            .call(request)
            .await
            .unwrap();
        let (parts, body) = response.into_parts();
        assert!(
            parts.headers["content-type"]
                .to_str()
                .unwrap()
                .starts_with("application/json")
        );
        let body = to_bytes(body, 1024 * 1024).await.unwrap();
        (
            parts.status.as_u16(),
            parts.headers,
            serde_json::from_slice(&body).unwrap(),
        )
    })
    .await
    .unwrap()
}

async fn document_version(app: &Arc<App>, uri: &str) -> Value {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("uri", uri)
        .finish();
    let (status, headers, version) = get(app, &format!("/api/document/version?{query}")).await;
    assert_eq!(status, 200, "{uri}: {version}");
    assert_eq!(headers["cache-control"], "no-store");
    let (status, headers, document) = get(app, &format!("/api/document?{query}&max_chars=1")).await;
    assert_eq!(status, 200, "{uri}: {document}");
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(
        version,
        json!({
            "version": document["version"],
            "note_version": document["note_version"].as_str().unwrap_or_default(),
        }),
        "{uri}"
    );
    version
}

#[tokio::test]
async fn generated_web_document_versions_keep_only_versions_for_unicode_titles() {
    for repeats in [1, 4096] {
        for newline in ["\n", "\r\n"] {
            let (directory, app) = fixture();
            let title = "版本 中文😀 e\u{301} ".repeat(repeats);
            let source = format!(
                "---\ntitle: {}\n---\n# {title}\n\nBody 中文😀.\n",
                serde_json::to_string(&title).unwrap()
            )
            .replace('\n', newline);
            let name = "标题 #%.md";
            let path = directory.path().join("obsdian/default").join(name);
            fs::write(&path, &source).unwrap();
            let uri = resource_uri("default", name);
            let version = document_version(&app, &uri).await;
            assert_eq!(version["version"], digest(source.as_bytes()));
            assert!(!version["note_version"].as_str().unwrap().is_empty());
            assert_eq!(document_version(&app, &uri).await, version);
            assert_eq!(fs::read(path).unwrap(), source.as_bytes());
        }
    }
}

#[tokio::test]
async fn generated_web_document_versions_follow_refresh_and_application_writes() {
    for (name, newline) in [("01.md", "\n"), ("中文😀 #%.md", "\r\n")] {
        let (directory, app) = fixture();
        let path = directory.path().join("obsdian/default").join(name);
        let uri = resource_uri("default", name);
        let initial_source = format!("# Initial{newline}中文😀.{newline}");
        fs::write(&path, &initial_source).unwrap();
        let initial = document_version(&app, &uri).await;
        assert_eq!(initial["version"], digest(initial_source.as_bytes()));
        let external_source = format!("# External{newline}Changed 中文😀.{newline}");
        fs::write(&path, &external_source).unwrap();
        assert_eq!(document_version(&app, &uri).await, initial);
        app.refresh();
        let external = document_version(&app, &uri).await;
        assert_eq!(external["version"], digest(external_source.as_bytes()));
        assert_ne!(external["version"], initial["version"]);
        assert_ne!(external["note_version"], initial["note_version"]);
        app.execute(true, |registry| {
            registry.update(
                &uri,
                "# Saved\nApplication write 中文😀.\n",
                external["version"].as_str().unwrap(),
            )
        })
        .unwrap();
        let saved_bytes = fs::read(&path).unwrap();
        assert!(
            std::str::from_utf8(&saved_bytes)
                .unwrap()
                .contains("Application write 中文😀.")
        );
        let saved = document_version(&app, &uri).await;
        assert_eq!(saved["version"], digest(&saved_bytes));
        assert_ne!(saved["version"], external["version"]);
        assert_ne!(saved["note_version"], external["note_version"]);
        assert_eq!(document_version(&app, &uri).await, saved);
    }
}

#[tokio::test]
async fn generated_web_document_versions_track_peers_and_keep_incomplete_families_readable() {
    for primary in [false, true] {
        let (directory, app) = fixture();
        let root = directory.path().join("obsdian/default");
        let selected = format!(
            "---\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: zh\ncoral_primary: {primary}\n---\n# 中文😀\n"
        );
        let peer = format!(
            "---\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: en\ncoral_primary: {}\n---\n# English\n",
            !primary
        );
        fs::write(root.join("01.md"), &selected).unwrap();
        fs::write(root.join("02.md"), &peer).unwrap();
        let initial = document_version(&app, URI).await;
        assert_eq!(initial["version"], digest(selected.as_bytes()));
        assert!(!initial["note_version"].as_str().unwrap().is_empty());
        fs::write(root.join("02.md"), format!("{peer}Peer changed 中文😀.\n")).unwrap();
        assert_eq!(document_version(&app, URI).await, initial);
        app.refresh();
        let changed_peer = document_version(&app, URI).await;
        assert_eq!(changed_peer["version"], initial["version"]);
        assert_ne!(changed_peer["note_version"], initial["note_version"]);
        fs::write(root.join("02.md"), [0xff]).unwrap();
        app.refresh();
        let incomplete = document_version(&app, URI).await;
        assert_eq!(
            incomplete,
            json!({"version": digest(selected.as_bytes()), "note_version": ""})
        );
        assert_eq!(fs::read(root.join("01.md")).unwrap(), selected.as_bytes());
    }
}

#[tokio::test]
async fn generated_web_document_versions_keep_read_errors_after_cached_file_deletion() {
    let (directory, app) = fixture();
    for (uri, expected_status) in [
        (None, 400),
        (Some("not-a-coral-uri"), 400),
        (Some("coral://vault/default/missing.md"), 404),
    ] {
        let query = uri.map_or_else(String::new, |uri| {
            url::form_urlencoded::Serializer::new(String::new())
                .append_pair("uri", uri)
                .finish()
        });
        let (status, _, actual) = get(&app, &format!("/api/document/version?{query}")).await;
        let (read_status, _, expected) = get(&app, &format!("/api/document?{query}")).await;
        assert_eq!(status, expected_status, "{uri:?}: {actual}");
        assert_eq!(read_status, expected_status, "{uri:?}: {expected}");
        assert_eq!(actual, expected);
    }
    document_version(&app, URI).await;
    fs::remove_file(directory.path().join("obsdian/default/01.md")).unwrap();
    let (status, _, actual) = get(&app, &format!("/api/document/version?uri={URI}")).await;
    let (read_status, _, expected) = get(&app, &format!("/api/document?uri={URI}")).await;
    assert_eq!(status, 404, "{actual}");
    assert_eq!(read_status, 404, "{expected}");
    assert_eq!(actual, expected);
}

fn assert_bytes(directory: &tempfile::TempDir) {
    for name in ["01.md", "02.md", "03.md"] {
        assert_eq!(
            fs::read(directory.path().join("obsdian/default").join(name)).unwrap(),
            SOURCE.as_bytes()
        );
    }
}

#[tokio::test]
async fn generated_web_exhausted_pages_keep_totals_and_end_cursors() {
    let (directory, app) = fixture();
    for (endpoint, field) in [
        ("/api/documents?vault=default", "documents"),
        ("/api/search?vault=default&q=Target", "results"),
    ] {
        for (cursor, name, next) in [(0, "01.md", 1), (1, "02.md", 2)] {
            let (status, _, page) = get(&app, &format!("{endpoint}&cursor={cursor}&limit=1")).await;
            assert_eq!(status, 200, "{endpoint}: {page}");
            assert_eq!(page["total"], 3);
            assert_eq!(page["next_cursor"], next);
            let documents = page[field].as_array().unwrap();
            assert_eq!(documents.len(), 1);
            assert_eq!(documents[0]["uri"], format!("coral://vault/default/{name}"));
        }
        for cursor in [3, 4, 99, isize::MAX as usize - 100, isize::MAX as usize] {
            for limit in [1, 2, 100] {
                let (status, _, page) =
                    get(&app, &format!("{endpoint}&cursor={cursor}&limit={limit}")).await;
                assert_eq!(status, 200, "{endpoint}, {cursor}, {limit}: {page}");
                assert_eq!(page["total"], 3);
                assert_eq!(page["next_cursor"], Value::Null);
                assert_eq!(page[field], json!([]));
            }
        }
    }
    assert_bytes(&directory);
}

#[tokio::test]
async fn generated_web_heading_offsets_keep_section_content_and_range_errors() {
    let (directory, app) = fixture();
    let endpoint = format!("/api/document?uri={URI}&heading=Selected");
    for (offset, limit, expected, next, line) in [
        (0, 1, "#", Some(1), 4),
        (1, 1, "#", Some(2), 4),
        (11, 1, "\n", Some(12), 4),
        (12, 1, "A", Some(13), 5),
        (13, 1, "😀", Some(15), 5),
        (15, 1, "中", Some(16), 5),
        (16, 1, "\n", Some(17), 5),
        (17, 1, "\n", Some(18), 6),
        (18, 10, "### Child\n", Some(28), 7),
        (28, 15, "Nested Target.\n", Some(43), 8),
        (43, 1, "\n", None, 9),
        (
            0,
            64000,
            "## Selected\nA😀中\n\n### Child\nNested Target.\n\n",
            None,
            4,
        ),
    ] {
        let (status, headers, page) = get(
            &app,
            &format!("{endpoint}&offset={offset}&max_chars={limit}"),
        )
        .await;
        assert_eq!(status, 200, "offset {offset}, limit {limit}: {page}");
        assert_eq!(headers["cache-control"], "no-store");
        assert_eq!(page["uri"], URI);
        assert_eq!(page["content"], expected);
        assert_eq!(page["offset"], offset);
        assert_eq!(page["next_offset"], json!(next));
        assert_eq!(page["total_chars"], 44);
        assert_eq!(page["start_line"], line);
        assert_eq!(page["truncated"], next.is_some());
        assert_eq!(page["headings"], json!([]));
    }
    for limit in [1, 2, 7, 64000] {
        let (status, headers, page) =
            get(&app, &format!("{endpoint}&offset=44&max_chars={limit}")).await;
        assert_eq!(status, 200, "limit {limit}: {page}");
        assert_eq!(headers["cache-control"], "no-store");
        assert_eq!(page["content"], "");
        assert_eq!(page["offset"], 44);
        assert_eq!(page["next_offset"], Value::Null);
        assert_eq!(page["total_chars"], 44);
        assert_eq!(page["start_line"], 10);
        assert_eq!(page["truncated"], false);
        for offset in [45, 46, 99, isize::MAX as usize - 100, isize::MAX as usize] {
            let (status, _, error) = get(
                &app,
                &format!("{endpoint}&offset={offset}&max_chars={limit}"),
            )
            .await;
            assert_eq!(status, 400, "offset {offset}, limit {limit}: {error}");
            assert_eq!(error["error"], "offset 超出文档范围");
        }
    }
    assert_bytes(&directory);
}

#[cfg(unix)]
#[tokio::test]
async fn generated_web_root_link_changes_keep_the_current_request_context() {
    use coral::config::VaultConfig;
    use std::os::unix::fs::symlink;

    let raw = "---\ntitle: Alias probe\n---\nFixed body.\n";
    let version = "26a311f21c49ca5d74a888175d8066f8a6fafa07fa54fecf69ee4cbf02167706";
    let files = [
        ("a.md", "a.md"),
        ("中文😀.md", "%E4%B8%AD%E6%96%87%F0%9F%98%80.md"),
        ("space #%.md", "space%20%23%25.md"),
    ];
    for first_inner in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("shared");
        let inner = root.join("sub");
        fs::create_dir_all(&inner).unwrap();
        for (name, _) in files {
            fs::write(inner.join(name), raw).unwrap();
        }
        let configured = directory.path().join("configured-root");
        symlink(if first_inner { &inner } else { &root }, &configured).unwrap();
        let mut config = Config {
            data_dir: directory.path().join("data"),
            ..Config::default()
        };
        config.vaults.insert(
            "alias".into(),
            VaultConfig {
                path: configured.clone(),
                ..VaultConfig::default()
            },
        );
        let app = App::new(config.clone()).unwrap();
        for use_inner in [first_inner, !first_inner, first_inner, !first_inner] {
            let replacement = directory.path().join("next-root");
            symlink(if use_inner { &inner } else { &root }, &replacement).unwrap();
            fs::rename(&replacement, &configured).unwrap();
            let fresh = App::new(config.clone()).unwrap();
            let prefix = if use_inner { "" } else { "sub/" };
            for (target, field, total) in [
                ("/api/documents?vault=alias&limit=100", "documents", 3),
                ("/api/search?vault=alias&q=Fixed&limit=100", "results", 3),
                (
                    "/api/search?vault=alias&q=sub&limit=100",
                    "results",
                    if use_inner { 0 } else { 3 },
                ),
            ] {
                let (status, _, actual) = get(&app, target).await;
                let (fresh_status, _, expected) = get(&fresh, target).await;
                assert_eq!(status, 200, "{target}: {actual}");
                assert_eq!(fresh_status, 200, "{target}: {expected}");
                assert_eq!(actual, expected);
                assert_eq!(actual["total"], total);
                assert_eq!(actual["next_cursor"], Value::Null);
                assert_eq!(actual["skipped_documents"], 0);
                let entries = actual[field].as_array().unwrap();
                assert_eq!(entries.len(), total as usize);
                if total == 0 {
                    continue;
                }
                for (name, encoded) in files {
                    let uri = format!("coral://vault/alias/{prefix}{encoded}");
                    let document = entries.iter().find(|entry| entry["uri"] == uri).unwrap();
                    assert_eq!(document["vault_id"], "alias");
                    assert_eq!(document["path"], format!("{prefix}{name}"));
                    assert_eq!(document["version"], version);
                    assert_eq!(document["title"], "Alias probe");
                    assert_eq!(document["size_bytes"], 39);
                }
            }
            for (name, encoded) in files {
                let uri = format!("coral://vault/alias/{prefix}{encoded}");
                let query = url::form_urlencoded::Serializer::new(String::new())
                    .append_pair("uri", &uri)
                    .append_pair("max_chars", "64000")
                    .finish();
                let target = format!("/api/document?{query}");
                let (status, headers, actual) = get(&app, &target).await;
                let (fresh_status, _, expected) = get(&fresh, &target).await;
                assert_eq!(status, 200, "{target}: {actual}");
                assert_eq!(fresh_status, 200, "{target}: {expected}");
                assert_eq!(headers["cache-control"], "no-store");
                assert_eq!(actual, expected);
                assert_eq!(actual["uri"], uri);
                assert_eq!(actual["vault_id"], "alias");
                assert_eq!(actual["path"], format!("{prefix}{name}"));
                assert_eq!(actual["content"], raw);
                assert_eq!(actual["version"], version);
                assert_eq!(actual["title"], "Alias probe");
                assert_eq!(actual["next_offset"], Value::Null);
                assert!(actual.get("language_info_incomplete").is_none());
                assert_eq!(fs::read(inner.join(name)).unwrap(), raw.as_bytes());
            }
            assert_eq!(app.registry.config.vaults["alias"].path, configured);
            assert_eq!(
                fs::read_link(&configured).unwrap(),
                if use_inner {
                    inner.clone()
                } else {
                    root.clone()
                }
            );
        }
    }
}

#[test]
fn generated_search_returns_keep_scoped_queries_cursors_and_result_anchors() {
    for query in ["KV 带宽", "A😀&+=#?"] {
        for vault in ["research", ""] {
            for cursor in ["0", "20"] {
                for anchor in ["doc-1234567890abcdef", "doc-0000000000000000"] {
                    let parameters = url::form_urlencoded::Serializer::new(String::new())
                        .append_pair("q", query)
                        .append_pair("vault", vault)
                        .append_pair("cursor", cursor)
                        .append_pair("ignored", "value")
                        .finish();
                    let target = format!("/search?{parameters}#{anchor}");
                    let normalized = coral::views::search_return(&target);
                    let returned =
                        url::Url::parse(&format!("http://coral.invalid{normalized}")).unwrap();
                    assert_eq!(returned.path(), "/search");
                    assert_eq!(returned.fragment(), Some(anchor));
                    let parameters: std::collections::BTreeMap<_, _> =
                        returned.query_pairs().into_owned().collect();
                    assert_eq!(parameters.len(), 3);
                    assert_eq!(parameters["q"], query);
                    assert_eq!(parameters["vault"], vault);
                    assert_eq!(parameters["cursor"], cursor);
                    assert!(!parameters.contains_key("ignored"));
                    let edit = coral::views::with_return("/edit?uri=note", &target);
                    let edit = url::Url::parse(&format!("http://coral.invalid{edit}")).unwrap();
                    assert_eq!(edit.path(), "/edit");
                    let parameters: std::collections::BTreeMap<_, _> =
                        edit.query_pairs().into_owned().collect();
                    assert_eq!(parameters.len(), 2);
                    assert_eq!(parameters["uri"], "note");
                    assert_eq!(parameters["return_to"], normalized);
                }
            }
        }
    }
}

#[test]
fn generated_search_returns_reject_external_and_invalid_destinations() {
    for target in [
        "https://example.com/search?q=x".to_owned(),
        "//example.com/search".to_owned(),
        "/searching?q=x".to_owned(),
        "/edit?uri=x".to_owned(),
        "/search?cursor=-1".to_owned(),
        "/search?vault=../x".to_owned(),
        format!("/search?q={}", "x".repeat(501)),
    ] {
        assert!(coral::views::search_return(&target).is_empty(), "{target}");
        assert_eq!(
            coral::views::with_return("/document?uri=note", &target),
            "/document?uri=note",
            "{target}"
        );
    }
}
