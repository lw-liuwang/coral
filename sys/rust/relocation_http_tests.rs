use crate::{config::Config, content::*, runtime, web::App};
use serde_json::{Value, json};
use std::{
    fs, io,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    time::timeout,
};

struct ExternalEdit {
    root: PathBuf,
    relative: String,
    bytes: Vec<u8>,
}

static EXTERNAL_EDITS: Mutex<Vec<ExternalEdit>> = Mutex::new(vec![]);

struct EditGuard(PathBuf);

impl Drop for EditGuard {
    fn drop(&mut self) {
        EXTERNAL_EDITS
            .lock()
            .unwrap()
            .retain(|edit| edit.root != self.0);
    }
}

pub(super) fn apply_external_edit(root: &Path) {
    let edit = {
        let mut edits = EXTERNAL_EDITS.lock().unwrap();
        edits
            .iter()
            .position(|edit| edit.root == root)
            .map(|index| edits.remove(index))
    };
    if let Some(edit) = edit {
        let temporary = root.join(format!("editor-{}", new_id()));
        fs::write(&temporary, edit.bytes).unwrap();
        fs::rename(temporary, root.join(edit.relative)).unwrap();
    }
}

#[test]
fn generated_external_additions_after_directory_moves_prevent_unsafe_rollback() {
    for name in [".external", "added.txt", "中文 #%.bin"] {
        for bytes in [
            b"Concurrent addition".as_slice(),
            b"",
            b"\xff\0\xfe\r\n",
            "中文 😀\r\n".as_bytes(),
        ] {
            for update_links in [false, true] {
                let directory = tempfile::tempdir().unwrap();
                let app = App::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let registry = &app.registry;
                let root = registry.vault("default").unwrap().root;
                fs::create_dir(root.join("docs")).unwrap();
                fs::write(root.join("docs/note.md"), b"# Note").unwrap();
                let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
                let added = format!("renamed/{name}");
                let guard = EditGuard(root.clone());
                EXTERNAL_EDITS.lock().unwrap().push(ExternalEdit {
                    root: root.clone(),
                    relative: added.clone(),
                    bytes: bytes.to_vec(),
                });
                let error = registry
                    .relocate(
                        &entry.uri,
                        "renamed",
                        &entry.version,
                        "",
                        update_links,
                        false,
                    )
                    .unwrap_err();
                assert!(
                    !EXTERNAL_EDITS
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|edit| edit.root == root)
                );
                drop(guard);
                assert_eq!(error.status, 409);
                assert_eq!(error.details["recovery"]["partial"], true);
                assert_eq!(fs::read(root.join(&added)).unwrap(), bytes);
                assert_eq!(fs::read(root.join("renamed/note.md")).unwrap(), b"# Note");
                assert!(!root.join("docs").exists());
                let uri = resource_uri("default", "renamed");
                assert_eq!(error.details["recovery"]["conflicts"][0]["uri"], uri);
                assert!(
                    error.details["recovery"]["affected_uris"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(uri))
                );
            }
        }
    }
}

async fn post(
    address: SocketAddr,
    path: &str,
    content_type: &str,
    accept: &str,
    body: &str,
) -> io::Result<(u16, String)> {
    let mut connection = TcpStream::connect(address).await?;
    connection
        .write_all(
            format!(
                "POST {path} HTTP/1.1\r\nHost: {address}\r\nContent-Type: {content_type}\r\nAccept: {accept}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await?;
    let mut response = vec![];
    connection.read_to_end(&mut response).await?;
    let offset = response
        .windows(4)
        .position(|bytes| bytes == b"\r\n\r\n")
        .ok_or_else(|| io::Error::other("HTTP response has no header boundary"))?;
    let headers = std::str::from_utf8(&response[..offset]).map_err(io::Error::other)?;
    let status = headers
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| io::Error::other("HTTP response has no status"))?
        .parse()
        .map_err(io::Error::other)?;
    let body = String::from_utf8(response[offset + 4..].to_vec()).map_err(io::Error::other)?;
    Ok((status, body))
}

async fn assert_partial_recovery(transport: &str) {
    for name in ["source.md", "中文 😀 #%.md"] {
        for edited_location in ["source", "target"] {
            for external in [
                "# External\r\n\r\n中文 😀\r\n",
                "\u{feff}# External\n\n% # [body]\n",
            ] {
                let directory = tempfile::tempdir().unwrap();
                let app = App::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let root = app.registry.vault("default").unwrap().root;
                fs::create_dir(root.join("docs")).unwrap();
                fs::create_dir_all(root.join("archive/deep")).unwrap();
                fs::write(root.join("target.md"), "# Target\n").unwrap();
                let source = format!("docs/{name}");
                let target = format!("archive/deep/{name}");
                let original = "# Source\r\n\r\n[Target](../target.md)\r\n";
                fs::write(root.join(&source), original).unwrap();
                let uri = resource_uri("default", &source);
                let target_uri = resource_uri("default", &target);
                let document = app.registry.document(&uri).unwrap();
                let edit_path = if edited_location == "source" {
                    &source
                } else {
                    &target
                };
                EXTERNAL_EDITS.lock().unwrap().push(ExternalEdit {
                    root: root.clone(),
                    relative: edit_path.clone(),
                    bytes: external.as_bytes().to_vec(),
                });
                let edit_guard = EditGuard(root.clone());
                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let address = listener.local_addr().unwrap();
                let (stop, stopped) = oneshot::channel();
                let mut server = tokio::spawn(runtime::serve(listener, app.router(), stopped));
                let requests = timeout(Duration::from_secs(7), async {
                    if transport == "mcp" {
                        let initialize = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"recovery-test","version":"1"}}});
                        let initialized = post(address, "/mcp", "application/json", "application/json", &initialize.to_string()).await?;
                        let notification = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
                        let notified = post(address, "/mcp", "application/json", "application/json", &notification.to_string()).await?;
                        let request = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"move_document","arguments":{"uri":uri,"version":document.version,"directory":"archive/deep","update_links":true}}});
                        let response = post(address, "/mcp", "application/json", "application/json", &request.to_string()).await?;
                        Ok::<_, io::Error>(vec![initialized, notified, response])
                    } else {
                        let body = url::form_urlencoded::Serializer::new(String::new())
                            .extend_pairs([("uri", uri.as_str()), ("version", document.version.as_str()), ("directory", "archive/deep"), ("from", "document")])
                            .finish();
                        let accept = if transport == "json" { "application/json" } else { "text/html" };
                        let response = post(address, "/move", "application/x-www-form-urlencoded", accept, &body).await?;
                        Ok(vec![response])
                    }
                }).await;
                let cancellation = stop.send(());
                let shutdown = timeout(Duration::from_secs(5), &mut server).await;
                if shutdown.is_err() {
                    server.abort();
                    let _ = server.await;
                }
                assert!(cancellation.is_ok());
                assert!(matches!(shutdown, Ok(Ok(Ok(())))));
                let responses = requests.unwrap().unwrap();
                assert!(
                    !EXTERNAL_EDITS
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|edit| edit.root == root)
                );
                drop(edit_guard);
                let (status, body) = responses.last().unwrap();
                assert!(!body.contains(&directory.path().to_string_lossy().into_owned()));
                let operations: Vec<_> = fs::read_dir(root.join(".coral-backups"))
                    .unwrap()
                    .map(|entry| entry.unwrap().path())
                    .collect();
                assert_eq!(operations.len(), 1);
                let operation = operations[0].file_name().unwrap().to_str().unwrap();
                assert!(valid_uuid(operation));
                let recovery = json!({
                    "operation_id":operation,
                    "partial":true,
                    "conflicts":[{"uri":target_uri,"reason":"整理期间发生外部修改，保留当前位置和备份"}],
                    "affected_uris":[target_uri]
                });
                let message =
                    "整理期间发生外部修改，内容已保留；部分更改未撤回，备份及操作记录已保留";
                if transport == "html" {
                    assert_eq!(*status, 409);
                    assert!(body.contains(message));
                    assert!(body.contains("恢复编号"));
                    assert!(body.contains(operation));
                    assert!(!body.contains("action=\"/move\""), "{body}");
                    assert!(body.contains("返回知识库"));
                    assert!(body.contains("href=\"/\""));
                } else {
                    let mut value: Value = serde_json::from_str(body).unwrap();
                    if transport == "mcp" {
                        assert_eq!(responses[0].0, 200);
                        assert_eq!(
                            serde_json::from_str::<Value>(&responses[0].1).unwrap()["result"]["protocolVersion"],
                            "2025-11-25"
                        );
                        assert_eq!(responses[1], (202, String::new()));
                        assert_eq!(*status, 200);
                        assert_eq!(value["jsonrpc"], "2.0");
                        assert_eq!(value["id"], 2);
                        assert_eq!(value["result"]["isError"], true);
                        assert_eq!(
                            value["result"]["content"],
                            json!([{"type":"text","text":message}])
                        );
                        value = value["result"]["structuredContent"].clone();
                    } else {
                        assert_eq!(*status, 409);
                    }
                    assert_eq!(value, json!({"error":message,"recovery":recovery}));
                }
                assert_eq!(fs::read(root.join(edit_path)).unwrap(), external.as_bytes());
                if edited_location == "source" {
                    assert_eq!(fs::read(root.join(&target)).unwrap(), original.as_bytes());
                } else {
                    assert!(!root.join(&source).exists());
                }
                assert_eq!(
                    fs::read(operations[0].join("0.md")).unwrap(),
                    original.as_bytes()
                );
                let state: Value =
                    serde_json::from_slice(&fs::read(operations[0].join("state.json")).unwrap())
                        .unwrap();
                assert_eq!(state["status"], "partial");
                assert_eq!(state["operation_id"], operation);
                assert_eq!(state["moves"], json!({source:target}));
                assert_eq!(state["changes"], json!([]));
            }
        }
    }
}

#[tokio::test]
async fn generated_partial_recovery_reaches_web_json_over_http() {
    assert_partial_recovery("json").await;
}

#[tokio::test]
async fn generated_partial_recovery_reaches_web_html_without_retry_over_http() {
    assert_partial_recovery("html").await;
}

#[tokio::test]
async fn generated_partial_recovery_reaches_mcp_structured_content_over_http() {
    assert_partial_recovery("mcp").await;
}
