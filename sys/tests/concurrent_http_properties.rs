use coral::{config::Config, web::App};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{Barrier, oneshot},
    task::{JoinHandle, JoinSet},
    time::timeout,
};

const URI: &str = "coral://vault/default/Concurrent.md";

struct Server {
    directory: tempfile::TempDir,
    address: SocketAddr,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<coral::Result<()>>,
}

impl Server {
    async fn new(source: &str) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let app = App::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        fs::write(
            directory.path().join("obsdian/default/Concurrent.md"),
            source,
        )
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, stopped) = oneshot::channel();
        let task = tokio::spawn(coral::runtime::serve(listener, app.router(), stopped));
        Self {
            directory,
            address,
            stop: Some(stop),
            task,
        }
    }

    async fn stop(mut self) {
        self.stop.take().unwrap().send(()).unwrap();
        timeout(Duration::from_secs(5), &mut self.task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        drop(self.stop.take());
        self.task.abort();
    }
}

async fn request_text(
    address: SocketAddr,
    method: &str,
    target: &str,
    body: &str,
) -> (u16, String) {
    timeout(Duration::from_secs(5), async {
        let content_type = if target == "/edit" {
            "application/x-www-form-urlencoded"
        } else {
            "application/json"
        };
        let request = format!(
            "{method} {target} HTTP/1.1\r\nHost: {address}\r\nContent-Type: {content_type}\r\nAccept: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let mut connection = TcpStream::connect(address).await.unwrap();
        connection.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        connection.read_to_string(&mut response).await.unwrap();
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        let status = headers
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        (status, body.to_string())
    })
    .await
    .unwrap()
}

async fn request(address: SocketAddr, method: &str, target: &str, body: &str) -> (u16, Value) {
    let (status, body) = request_text(address, method, target, body).await;
    (status, serde_json::from_str(&body).unwrap())
}

async fn tool(address: SocketAddr, name: &str, arguments: Value) -> Value {
    let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}}).to_string();
    let (status, response) = request(address, "POST", "/mcp", &body).await;
    assert_eq!(status, 200, "{response}");
    assert!(response.get("error").is_none(), "{response}");
    assert_ne!(response["result"]["isError"], true, "{response}");
    response["result"]["structuredContent"].clone()
}

async fn read(address: SocketAddr, mcp: bool) -> Value {
    let (status, response) = if mcp {
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_document","arguments":{"uri":URI,"max_chars":64000}}}).to_string();
        request(address, "POST", "/mcp", &body).await
    } else {
        request(
            address,
            "GET",
            &format!("/api/document?uri={URI}&max_chars=64000"),
            "",
        )
        .await
    };
    assert_eq!(status, 200, "{response}");
    if mcp {
        assert!(response.get("error").is_none(), "{response}");
        assert_ne!(response["result"]["isError"], true, "{response}");
        response["result"]["structuredContent"].clone()
    } else {
        response
    }
}

async fn cached_views(address: SocketAddr, mcp: bool) -> Value {
    let document = read(address, mcp).await;
    let (directory, search) = if mcp {
        (
            tool(
                address,
                "browse_directory",
                json!({"vault_id":"default","directory":"external"}),
            )
            .await,
            tool(
                address,
                "search_documents",
                json!({"vault_id":"default","query":"afterneedle"}),
            )
            .await,
        )
    } else {
        let (status, html) =
            request_text(address, "GET", "/?vault=default&directory=external", "").await;
        assert_eq!(status, 200, "{html}");
        let (status, search) = request(
            address,
            "GET",
            "/api/search?vault=default&q=afterneedle",
            "",
        )
        .await;
        assert_eq!(status, 200, "{search}");
        (html.into(), search)
    };
    json!({"document":document,"directory":directory,"search":search})
}

fn edit_body(content: &str, version: &str) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .append_pair("uri", URI)
        .append_pair("version", version)
        .append_pair("content", content)
        .finish()
}

fn assert_snapshot(value: &Value, source: &str, title: &str) {
    assert_eq!(value["uri"], URI);
    assert_eq!(value["vault_id"], "default");
    assert_eq!(value["path"], "Concurrent.md");
    assert_eq!(value["title"], title);
    assert_eq!(value["content"], source);
    assert_eq!(
        value["version"],
        format!("{:x}", Sha256::digest(source.as_bytes()))
    );
    assert_eq!(value["size_bytes"], source.len());
    assert_eq!(value["mime_type"], "text/markdown");
    assert_eq!(value["total_chars"], source.encode_utf16().count());
    assert_eq!(value["offset"], 0);
    assert_eq!(value["next_offset"], Value::Null);
    assert_eq!(value["truncated"], false);
}

fn assert_updated_source(source: &str, body: &str, dates: &[String; 2]) {
    let (header, saved_body) = source
        .strip_prefix("---\n")
        .unwrap()
        .split_once("\n---\n")
        .unwrap();
    assert_eq!(saved_body, body);
    let metadata: Value = serde_yaml::from_str(header).unwrap();
    let date = metadata["updated"].as_str().unwrap();
    assert!(dates.iter().any(|expected| expected == date));
    assert_eq!(
        metadata,
        json!({"created":"2001-01-01","marker":"new","title":"After","updated":date})
    );
}

enum Completed {
    Read(Value),
    Write(Value),
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn generated_failed_http_mcp_writes_replace_shared_read_views() {
    assert_failed_http_mcp_write_replaces_views(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn generated_http_mcp_write_lock_errors_replace_shared_read_views() {
    assert_failed_http_mcp_write_replaces_views(true).await;
}

async fn assert_failed_http_mcp_write_replaces_views(blocked_state: bool) {
    for (before_body, after_body) in [
        ("Original body.\n", "afterneedle updated body.\n"),
        ("旧内容 😀\r\n", "afterneedle 新内容 中😀\r\n"),
    ] {
        for mcp_first in [false, true] {
            let original = format!("---\ntitle: Before\n---\n{before_body}");
            let external = format!("---\ntitle: After\n---\n{after_body}");
            let server = Server::new(&original).await;
            let root = server.directory.path().join("obsdian/default");
            fs::create_dir(root.join("external")).unwrap();
            let order = [mcp_first, !mcp_first];
            let mut before = Vec::new();
            for mcp in order {
                let view = cached_views(server.address, mcp).await;
                assert_snapshot(&view["document"], &original, "Before");
                assert_eq!(view["search"]["total"], 0);
                if mcp {
                    assert_eq!(view["directory"]["entries"], json!([]));
                } else {
                    assert!(
                        !view["directory"]
                            .as_str()
                            .unwrap()
                            .contains("Added external note")
                    );
                }
                before.push(view);
            }
            let child = "---\ntitle: Added external note\n---\nChild content.\n";
            fs::write(root.join("Concurrent.md"), &external).unwrap();
            fs::write(root.join("external/Added.md"), child).unwrap();
            for (mcp, expected) in order.into_iter().zip(&before) {
                assert_eq!(cached_views(server.address, mcp).await, *expected);
            }
            let state = server.directory.path().join(".coral");
            if blocked_state {
                if state.exists() {
                    fs::rename(&state, server.directory.path().join("saved-state")).unwrap();
                }
                fs::write(&state, b"Keep this blocking file.\r\n").unwrap();
            }
            let blocked_tree = blocked_state.then(|| data_tree(server.directory.path()));
            let stale = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"delete_document","arguments":{"uri":URI,"version":before[0]["document"]["version"]}}}).to_string();
            let (status, response) = request(server.address, "POST", "/mcp", &stale).await;
            assert_eq!(status, 200, "{response}");
            assert!(response.get("error").is_none(), "{response}");
            assert_eq!(response["result"]["isError"], true, "{response}");
            assert_eq!(
                response["result"]["content"][0]["text"],
                if blocked_state {
                    "暂时无法完成操作"
                } else {
                    "内容已修改，请刷新后重试"
                }
            );
            assert_eq!(
                fs::read(root.join("Concurrent.md")).unwrap(),
                external.as_bytes()
            );
            assert_eq!(
                fs::read(root.join("external/Added.md")).unwrap(),
                child.as_bytes()
            );
            if let Some(expected) = blocked_tree {
                assert_eq!(data_tree(server.directory.path()), expected);
            }
            for mcp in order {
                let view = cached_views(server.address, mcp).await;
                assert_snapshot(&view["document"], &external, "After");
                assert_ne!(
                    view["document"]["version"],
                    before[0]["document"]["version"]
                );
                assert_eq!(view["search"]["total"], 1);
                assert_eq!(view["search"]["results"][0]["uri"], URI);
                assert_eq!(
                    view["search"]["results"][0]["version"],
                    view["document"]["version"]
                );
                if mcp {
                    assert_eq!(view["directory"]["total"], 1);
                    assert_eq!(
                        view["directory"]["entries"][0]["uri"],
                        "coral://vault/default/external/Added.md"
                    );
                } else {
                    assert!(
                        view["directory"]
                            .as_str()
                            .unwrap()
                            .contains("Added external note")
                    );
                }
            }
            if blocked_state {
                assert_eq!(fs::read(state).unwrap(), b"Keep this blocking file.\r\n");
            } else {
                assert_eq!(
                    tool(server.address, "list_trash", json!({"vault_id":"default"})).await["items"],
                    json!([])
                );
            }
            server.stop().await;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn generated_web_and_mcp_reads_keep_complete_snapshots_during_versioned_web_writes() {
    for (before_body, after_body) in [
        ("Original body.\n".into(), "Updated body.\n".into()),
        ("旧内容 😀\r\n".repeat(128), "新内容 中😀\r\n".repeat(128)),
        (
            "Before alpha beta gamma.\n".repeat(1024),
            "After delta epsilon zeta.\n".repeat(1024),
        ),
    ] {
        let original = format!(
            "---\ncreated: '2001-01-01'\nmarker: old\ntitle: Before\nupdated: '2001-01-01'\n---\n{before_body}"
        );
        let submitted = format!(
            "---\ncreated: '2001-01-01'\nmarker: new\ntitle: After\nupdated: '2001-01-01'\n---\n{after_body}"
        );
        let server = Server::new(&original).await;
        let initialize = json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"concurrent-http-properties","version":"1"}}}).to_string();
        let (status, initialized) = request(server.address, "POST", "/mcp", &initialize).await;
        assert_eq!(status, 200, "{initialized}");
        assert_eq!(initialized["result"]["protocolVersion"], "2025-11-25");
        let before = read(server.address, false).await;
        assert_snapshot(&before, &original, "Before");
        assert_eq!(read(server.address, true).await, before);
        let version = before["version"].as_str().unwrap();
        let body = edit_body(&submitted, version);
        let date_before = chrono::Local::now().format("%Y-%m-%d").to_string();
        let start = Arc::new(Barrier::new(10));
        let mut tasks = JoinSet::new();
        for _ in 0..4 {
            for mcp in [false, true] {
                let start = start.clone();
                let address = server.address;
                tasks.spawn(async move {
                    start.wait().await;
                    Completed::Read(read(address, mcp).await)
                });
            }
        }
        let write_start = start.clone();
        let address = server.address;
        tasks.spawn(async move {
            write_start.wait().await;
            let (status, response) = request(address, "POST", "/edit", &body).await;
            assert_eq!(status, 200, "{response}");
            Completed::Write(response)
        });
        start.wait().await;
        let mut reads = vec![];
        let mut writes = vec![];
        timeout(Duration::from_secs(10), async {
            while let Some(result) = tasks.join_next().await {
                match result.unwrap() {
                    Completed::Read(value) => reads.push(value),
                    Completed::Write(value) => writes.push(value),
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(reads.len(), 8);
        assert_eq!(writes.len(), 1);
        let date_after = chrono::Local::now().format("%Y-%m-%d").to_string();
        let path = server
            .directory
            .path()
            .join("obsdian/default/Concurrent.md");
        let saved = fs::read(&path).unwrap();
        let saved_source = std::str::from_utf8(&saved).unwrap();
        assert_updated_source(saved_source, &after_body, &[date_before, date_after]);
        let after = read(server.address, false).await;
        assert_snapshot(&after, saved_source, "After");
        assert_eq!(read(server.address, true).await, after);
        assert_eq!(writes[0]["uri"], URI);
        assert_eq!(writes[0]["version"], after["version"]);
        assert_ne!(before["version"], after["version"]);
        for value in reads {
            if value["content"] == original {
                assert_snapshot(&value, &original, "Before");
                assert_eq!(value, before);
            } else {
                assert_snapshot(&value, saved_source, "After");
                assert_eq!(value, after);
            }
        }
        let (status, error) = request(
            server.address,
            "POST",
            "/edit",
            &edit_body("Stale overwrite", version),
        )
        .await;
        assert_eq!(status, 409, "{error}");
        assert_eq!(error["error"], "文档已被修改，请重新打开后再保存");
        assert_eq!(fs::read(path).unwrap(), saved);
        assert_eq!(read(server.address, false).await, after);
        assert_eq!(read(server.address, true).await, after);
        server.stop().await;
    }
}

fn data_tree(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    let mut state = BTreeMap::new();
    let mut pending = vec![PathBuf::new()];
    while let Some(relative) = pending.pop() {
        let path = root.join(&relative);
        if path.is_dir() {
            for entry in fs::read_dir(path).unwrap() {
                pending.push(relative.join(entry.unwrap().file_name()));
            }
            state.insert(relative, None);
        } else {
            state.insert(relative, Some(fs::read(path).unwrap()));
        }
    }
    state
}

fn assert_lock_held(path: &Path) {
    let contender = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap();
    let error = fs2::FileExt::try_lock_exclusive(&contender).unwrap_err();
    assert_eq!(
        error.raw_os_error(),
        fs2::lock_contended_error().raw_os_error()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn generated_previews_create_no_write_lock_and_finish_while_a_writer_holds_it() {
    for held in [false, true] {
        let server = Server::new("# Keep\n\nOriginal bytes.\n").await;
        let lock_path = server.directory.path().join(".coral/write.lock");
        if held {
            fs::create_dir_all(lock_path.parent().unwrap()).unwrap();
            fs::write(&lock_path, b"Keep the existing lock bytes.\n").unwrap();
        } else {
            assert!(!lock_path.exists());
        }
        let before = data_tree(server.directory.path());
        for markdown in ["# Preview\n\nKeep this text.", "# 预览\n\n中文 😀 text."] {
            let holder = if held {
                let file = fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(&lock_path)
                    .unwrap();
                fs2::FileExt::lock_exclusive(&file).unwrap();
                assert_lock_held(&lock_path);
                Some(file)
            } else {
                None
            };
            let body = json!({"vault":"default","markdown":markdown}).to_string();
            let (status, preview) = request(server.address, "POST", "/api/preview", &body).await;
            assert_eq!(status, 200, "{preview}");
            let html = preview["html"].as_str().unwrap();
            assert!(html.contains(if markdown.starts_with("# Preview") {
                "Preview"
            } else {
                "预览"
            }));
            assert_eq!(lock_path.exists(), held);
            if held {
                assert_lock_held(&lock_path);
            }
            drop(holder);
            assert_eq!(data_tree(server.directory.path()), before);
        }
        server.stop().await;
    }
}
