#[path = "support/disk.rs"]
mod disk_snapshot;
use disk_snapshot::disk_state;

use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use coral::{config::Config, content::resource_uri, web::App};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use serde_json::{Value, json};
use std::{fs, sync::Arc, time::Duration};
use tokio::time::timeout;

struct Fixture {
    directory: tempfile::TempDir,
    app: Arc<App>,
    document_uri: String,
    directory_uri: String,
}

impl Fixture {
    fn new(name: &str, directory: &str, extension: &str) -> Self {
        let data = tempfile::tempdir().unwrap();
        let app = App::new(Config {
            data_dir: data.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = app.registry.vault("default").unwrap();
        fs::create_dir_all(vault.root.join(directory)).unwrap();
        let relative = format!("{directory}/{name}.{extension}");
        fs::write(
            vault.root.join(&relative),
            "\u{feff}---\r\ntitle: Original\r\n---\r\n# Original\r\n\r\nUnchanged 中文 😀.\r\n",
        )
        .unwrap();
        fs::write(
            vault.root.join(directory).join("payload.bin"),
            [0, 255, 13, 10],
        )
        .unwrap();
        let backup = vault.root.join(".coral-backups/retained/originals");
        fs::create_dir_all(&backup).unwrap();
        fs::write(backup.join("original.md"), b"Retained backup.\r\n").unwrap();
        let trash = vault
            .root
            .join(".trash/00000000-0000-4000-8000-000000000001");
        fs::create_dir_all(&trash).unwrap();
        fs::write(trash.join("discarded.md"), b"Retained trash.\r\n").unwrap();
        fs::write(
            trash.join(".coral-trash.json"),
            br#"{"path":"discarded.md","kind":"file","deleted_at":"2026-01-01T00:00:00Z"}"#,
        )
        .unwrap();
        fs::create_dir_all(data.path().join(".coral")).unwrap();
        fs::write(
            data.path().join(".coral/write.lock"),
            b"Retained lock bytes.\r\n",
        )
        .unwrap();
        Self {
            directory: data,
            app,
            document_uri: resource_uri("default", &relative),
            directory_uri: resource_uri("default", directory),
        }
    }
}

#[test]
fn generated_tool_relocations_keep_validation_order_without_disk_changes() {
    for name in ["Original", "中文", "space name"] {
        for directory in ["docs", "目录 空格"] {
            for extension in ["md", "markdown"] {
                let fixture = Fixture::new(name, directory, extension);
                let before = disk_state(fixture.directory.path());
                let invalid_name = format!("{name}.txt");
                let valid_name = format!("{name} renamed.{extension}");
                for (tool, uri, requested_name, destination, status, message) in [
                    (
                        "rename_document",
                        fixture.document_uri.as_str(),
                        invalid_name.as_str(),
                        "",
                        400,
                        "文件名称必须保留 .md 或 .markdown 扩展名",
                    ),
                    (
                        "rename_document",
                        fixture.document_uri.as_str(),
                        valid_name.as_str(),
                        "",
                        409,
                        "内容已修改，请刷新后重试",
                    ),
                    (
                        "rename_directory",
                        fixture.document_uri.as_str(),
                        "invalid/name",
                        "",
                        400,
                        "资源类型不匹配",
                    ),
                    (
                        "rename_document",
                        fixture.directory_uri.as_str(),
                        "invalid/name",
                        "",
                        400,
                        "资源类型不匹配",
                    ),
                    (
                        "move_document",
                        fixture.directory_uri.as_str(),
                        "",
                        "../outside",
                        400,
                        "资源类型不匹配",
                    ),
                    (
                        "move_document",
                        fixture.document_uri.as_str(),
                        "",
                        "../outside",
                        400,
                        "无效的知识库相对路径",
                    ),
                ] {
                    let args = json!({
                        "uri": uri,
                        "name": requested_name,
                        "directory": destination,
                        "version": "stale"
                    });
                    let case = format!("{tool}, {args}");
                    let result = fixture.app.registry.call_tool(tool, &args);
                    assert_eq!(disk_state(fixture.directory.path()), before, "{case}");
                    let error = result.unwrap_err();
                    assert_eq!(error.status, status, "{case}: {error}");
                    assert_eq!(error.message, message, "{case}: {error}");
                }
            }
        }
    }
}

async fn rename(app: &Arc<App>, uri: &str, name: &str) -> (u16, Value) {
    timeout(Duration::from_secs(5), async {
        let form = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs([("uri", uri), ("name", name), ("version", "stale")])
            .finish();
        let request = Request::builder()
            .method("POST")
            .uri("/rename")
            .header("accept", "application/json")
            .header("content-type", "application/x-www-form-urlencoded")
            .body(Body::from(form))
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
        let bytes = to_bytes(body, 1024 * 1024).await.unwrap();
        (
            parts.status.as_u16(),
            serde_json::from_slice(&bytes).unwrap(),
        )
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn generated_web_renames_keep_validation_order_without_disk_changes() {
    for name in ["Original", "中文", "space name"] {
        for directory in ["docs", "目录 空格"] {
            for extension in ["md", "markdown"] {
                let fixture = Fixture::new(name, directory, extension);
                let before = disk_state(fixture.directory.path());
                for (requested_name, status, message) in [
                    (
                        format!("{name}.txt"),
                        400,
                        "文件名称必须保留 .md 或 .markdown 扩展名",
                    ),
                    (
                        format!("{name} renamed.{extension}"),
                        409,
                        "内容已修改，请刷新后重试",
                    ),
                ] {
                    let (actual_status, body) =
                        rename(&fixture.app, &fixture.document_uri, &requested_name).await;
                    let case = format!("{}, {requested_name}", fixture.document_uri);
                    assert_eq!(disk_state(fixture.directory.path()), before, "{case}");
                    assert_eq!(actual_status, status, "{case}: {body}");
                    assert_eq!(body["error"], message, "{case}: {body}");
                }
            }
        }
    }
}
