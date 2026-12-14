use coral::{config::Config, vault::Registry, web::App};
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::timeout,
};

const SOURCE: &str = "# Intro\n012\n\n## Selected\nABCDE Target\n\n## Later\nTail.\n";
const URI: &str = "coral://vault/default/01.md";

fn notes() -> tempfile::TempDir {
    let directory = tempfile::tempdir().unwrap();
    let vault = directory.path().join("obsdian/default");
    fs::create_dir_all(&vault).unwrap();
    for name in ["01.md", "02.md", "03.md"] {
        fs::write(vault.join(name), SOURCE).unwrap();
    }
    directory
}

struct Server {
    directory: tempfile::TempDir,
    address: SocketAddr,
    task: JoinHandle<()>,
}

impl Server {
    async fn new() -> Self {
        let directory = notes();
        let app = App::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(listener, app.router()).await.unwrap();
        });
        let server = Self {
            directory,
            address,
            task,
        };
        let initialized = server
            .rpc(
                "initialize",
                r#"{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"number-properties","version":"1"}}"#,
            )
            .await;
        assert_eq!(initialized["result"]["protocolVersion"], "2025-11-25");
        server
    }

    async fn rpc(&self, method: &str, params: &str) -> Value {
        timeout(Duration::from_secs(5), async {
            let body = format!(
                r#"{{"jsonrpc":"2.0","id":1,"method":{},"params":{params}}}"#,
                json!(method)
            );
            let request = format!(
                "POST /mcp HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nAccept: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                self.address,
                body.len()
            );
            let mut connection = TcpStream::connect(self.address).await.unwrap();
            connection.write_all(request.as_bytes()).await.unwrap();
            let mut response = String::new();
            connection.read_to_string(&mut response).await.unwrap();
            let (headers, body) = response.split_once("\r\n\r\n").unwrap();
            assert!(headers.starts_with("HTTP/1.1 200 "), "{response}");
            serde_json::from_str(body).unwrap()
        })
        .await
        .unwrap()
    }

    async fn number(&self, name: &str, arguments: &Value, key: &str, token: &str) -> Value {
        let mut arguments = serde_json::to_string(arguments).unwrap();
        assert_eq!(arguments.pop(), Some('}'));
        if arguments.len() > 1 {
            arguments.push(',');
        }
        arguments.push_str(&format!("{}:{token}}}", json!(key)));
        let params = format!(r#"{{"name":{},"arguments":{arguments}}}"#, json!(name));
        let response = self.rpc("tools/call", &params).await;
        response.get("result").unwrap().clone()
    }

    fn assert_bytes(&self) {
        for name in ["01.md", "02.md", "03.md"] {
            assert_eq!(
                fs::read(self.directory.path().join("obsdian/default").join(name)).unwrap(),
                SOURCE.as_bytes()
            );
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn representations(value: usize) -> [String; 4] {
    [
        value.to_string(),
        format!("{value}.0"),
        format!("{value}e0"),
        format!("{}e-2", value * 100),
    ]
}

fn listings() -> [(&'static str, &'static str, Value); 3] {
    [
        ("list_documents", "documents", json!({"vault_id":"default"})),
        (
            "search_documents",
            "results",
            json!({"vault_id":"default","query":"Target"}),
        ),
        ("browse_directory", "entries", json!({"vault_id":"default"})),
    ]
}

fn reads() -> [Value; 2] {
    [
        json!({"uri":URI,"max_chars":1}),
        json!({"uri":URI,"max_chars":1,"heading":"Selected"}),
    ]
}

fn assert_page(result: &Value, field: &str, names: &[&str], next: Option<usize>) {
    assert_ne!(result["isError"], true, "{result}");
    let page = &result["structuredContent"];
    assert_eq!(page["total"], 3);
    assert_eq!(page["next_cursor"], json!(next));
    let uris = page[field]
        .as_array()
        .unwrap()
        .iter()
        .map(|document| document["uri"].as_str().unwrap())
        .collect::<Vec<_>>();
    let expected = names
        .iter()
        .map(|name| format!("coral://vault/default/{name}"))
        .collect::<Vec<_>>();
    assert_eq!(uris, expected);
}

#[tokio::test]
async fn generated_integer_representations_keep_page_and_read_values() {
    let server = Server::new().await;
    for (name, field, mut arguments) in listings() {
        arguments["limit"] = 1.into();
        for (cursor, expected, next) in [
            (0, &["01.md"][..], Some(1)),
            (1, &["02.md"][..], Some(2)),
            (2, &["03.md"][..], None),
            (3, &[][..], None),
            (99, &[][..], None),
        ] {
            let baseline = server
                .number(name, &arguments, "cursor", &cursor.to_string())
                .await;
            assert_page(&baseline, field, expected, next);
            for token in representations(cursor) {
                let actual = server.number(name, &arguments, "cursor", &token).await;
                assert_eq!(actual, baseline, "{name}, cursor {token}");
            }
        }
    }
    for arguments in reads() {
        for offset in [0, 1, 2] {
            let baseline = server
                .number("read_document", &arguments, "offset", &offset.to_string())
                .await;
            assert_ne!(baseline["isError"], true, "{baseline}");
            assert_eq!(baseline["structuredContent"]["offset"], offset);
            assert_eq!(baseline["structuredContent"]["next_offset"], offset + 1);
            if offset == 1 {
                assert_eq!(
                    baseline["structuredContent"]["content"],
                    if arguments.get("heading").is_some() {
                        "#"
                    } else {
                        " "
                    }
                );
            }
            for token in representations(offset) {
                let actual = server
                    .number("read_document", &arguments, "offset", &token)
                    .await;
                assert_eq!(actual, baseline, "{arguments}, offset {token}");
            }
        }
    }
    server.assert_bytes();
}

#[tokio::test]
async fn generated_integer_representations_keep_requested_limits() {
    let server = Server::new().await;
    for (name, field, arguments) in listings() {
        for (limit, expected, next) in [
            (1, &["01.md"][..], Some(1)),
            (2, &["01.md", "02.md"][..], Some(2)),
            (100, &["01.md", "02.md", "03.md"][..], None),
        ] {
            for token in representations(limit) {
                let actual = server.number(name, &arguments, "limit", &token).await;
                assert_page(&actual, field, expected, next);
            }
        }
    }
    for (limit, expected) in [(1, "#"), (2, "# "), (8, "# Intro\n"), (64000, SOURCE)] {
        for token in representations(limit) {
            let actual = server
                .number("read_document", &json!({"uri":URI}), "max_chars", &token)
                .await;
            assert_ne!(actual["isError"], true, "{actual}");
            assert_eq!(actual["structuredContent"]["content"], expected, "{token}");
            assert_eq!(actual["structuredContent"]["offset"], 0);
            assert_eq!(
                actual["structuredContent"]["next_offset"],
                if limit == 64000 {
                    Value::Null
                } else {
                    json!(limit)
                }
            );
        }
    }
    server.assert_bytes();
}

#[tokio::test]
async fn generated_extreme_cursors_end_pages_and_offsets_fail_without_resetting() {
    let server = Server::new().await;
    for token in [
        "9007199254740993",
        "9223372036854775807",
        "18446744073709551615",
        "18446744073709551616",
        "1e100",
        "1.7976931348623157e308",
    ] {
        for (name, field, arguments) in listings() {
            let actual = server.number(name, &arguments, "cursor", token).await;
            assert_page(&actual, field, &[], None);
        }
        for arguments in reads() {
            let actual = server
                .number("read_document", &arguments, "offset", token)
                .await;
            assert_eq!(actual["isError"], true, "{arguments}, {token}: {actual}");
            assert_eq!(actual["content"][0]["text"], "offset 超出文档范围");
        }
    }
    server.assert_bytes();
}

#[tokio::test]
async fn generated_invalid_numeric_inputs_still_fail_the_public_schema() {
    let server = Server::new().await;
    for token in [
        "-1", "-1.0", "0.5", "1.5", "null", "true", "\"1\"", "[]", "{}",
    ] {
        for (name, _, arguments) in listings() {
            let actual = server.number(name, &arguments, "cursor", token).await;
            assert_eq!(actual["isError"], true, "{name}, {token}: {actual}");
            assert!(
                actual["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .starts_with("请求参数无效：")
            );
        }
        for arguments in reads() {
            let actual = server
                .number("read_document", &arguments, "offset", token)
                .await;
            assert_eq!(actual["isError"], true, "{arguments}, {token}: {actual}");
            assert!(
                actual["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .starts_with("请求参数无效：")
            );
        }
    }
    for (name, key, arguments, maximum) in [
        (
            "list_documents",
            "limit",
            json!({"vault_id":"default"}),
            "101.0",
        ),
        ("read_document", "max_chars", json!({"uri":URI}), "64001.0"),
    ] {
        for token in ["0", "0.0", "1.5", maximum, "1e100"] {
            let actual = server.number(name, &arguments, key, token).await;
            assert_eq!(actual["isError"], true, "{name}, {key} {token}: {actual}");
        }
    }
    server.assert_bytes();
}

#[test]
fn direct_tool_calls_keep_defaults_for_negative_and_fractional_values() {
    let directory = notes();
    let registry = Registry::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    for invalid in [-1.0, 0.5, 1.5] {
        let listed = registry
            .call_tool(
                "list_documents",
                &json!({"vault_id":"default","limit":invalid}),
            )
            .unwrap();
        assert_eq!(listed["documents"].as_array().unwrap().len(), 3);
        let read = registry
            .call_tool("read_document", &json!({"uri":URI,"max_chars":invalid}))
            .unwrap();
        assert_eq!(read["content"], SOURCE);
    }
}
