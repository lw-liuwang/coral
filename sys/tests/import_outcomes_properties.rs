use axum::{
    body::{Body, to_bytes},
    http::Request,
    response::Response,
};
use coral::{config::Config, web::App};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use serde_json::Value;
use std::{fs, sync::Arc, time::Duration};
use tokio::time::timeout;

const STEMS: [(&str, &str); 2] = [
    ("draft", "draft"),
    ("设计 note", "%E8%AE%BE%E8%AE%A1%20note"),
];
const DIRECTORIES: [(&str, &str); 2] = [
    ("", ""),
    ("folder/子目录", "folder/%E5%AD%90%E7%9B%AE%E5%BD%95/"),
];

struct Import {
    name: String,
    bytes: Vec<u8>,
    body: Option<&'static str>,
    reason: &'static str,
}

fn imports(stem: &str) -> Vec<Import> {
    vec![
        Import {
            name: format!("{stem}.md"),
            bytes: "# First\n\n中文 😀\n".as_bytes().to_vec(),
            body: Some("# First\n\n中文 😀\n"),
            reason: "",
        },
        Import {
            name: format!("{stem}.md"),
            bytes: b"# Second\r\n\r\nOther body.\r\n".to_vec(),
            body: Some("# Second\r\n\r\nOther body.\r\n"),
            reason: "",
        },
        Import {
            name: "broken.md".into(),
            bytes: b"---\nvalue: [\n---\n# Broken".to_vec(),
            body: None,
            reason: "YAML",
        },
        Import {
            name: "encoding.md".into(),
            bytes: vec![0xff, 0xfe],
            body: None,
            reason: "文件不是有效的 UTF-8 文本",
        },
        Import {
            name: "plain.txt".into(),
            bytes: b"Unsupported".to_vec(),
            body: None,
            reason: "仅支持 .md 或 .markdown 文件",
        },
    ]
}

fn permutations() -> Vec<Vec<usize>> {
    fn append(prefix: &mut Vec<usize>, output: &mut Vec<Vec<usize>>) {
        if prefix.len() == 5 {
            output.push(prefix.clone());
            return;
        }
        for index in 0..5 {
            if !prefix.contains(&index) {
                prefix.push(index);
                append(prefix, output);
                prefix.pop();
            }
        }
    }
    let mut output = vec![];
    append(&mut vec![], &mut output);
    assert_eq!(output.len(), 120);
    output
}

fn multipart(directory: &str, files: &[Import], order: &[usize]) -> Vec<u8> {
    let mut bytes = format!(
        "--coral-import-property\r\nContent-Disposition: form-data; name=\"vault\"\r\n\r\ndefault\r\n--coral-import-property\r\nContent-Disposition: form-data; name=\"directory\"\r\n\r\n{directory}\r\n"
    )
    .into_bytes();
    for index in order {
        let file = &files[*index];
        bytes.extend_from_slice(
            format!(
                "--coral-import-property\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{}\"\r\nContent-Type: application/octet-stream\r\n\r\n",
                file.name
            )
            .as_bytes(),
        );
        bytes.extend_from_slice(&file.bytes);
        bytes.extend_from_slice(b"\r\n");
    }
    bytes.extend_from_slice(b"--coral-import-property--\r\n");
    bytes
}

async fn call(app: &Arc<App>, request: Request<Body>) -> Response {
    timeout(Duration::from_secs(5), async {
        TowerToHyperService::new(app.clone().router())
            .call(request)
            .await
            .unwrap()
    })
    .await
    .unwrap()
}

async fn text(response: Response) -> String {
    String::from_utf8(
        to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap()
}

async fn check_import_order(
    stem: &str,
    encoded_stem: &str,
    directory: &str,
    encoded_directory: &str,
    files: &[Import],
    order: &[usize],
    blocked_report: bool,
) {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("obsdian/default");
    let destination = root.join(directory);
    fs::create_dir_all(&destination).unwrap();
    let existing_path = destination.join(format!("{stem}.md"));
    let existing = b"Keep existing note.\r\n";
    fs::write(&existing_path, existing).unwrap();
    fs::write(root.join("sentinel.bin"), b"Keep attachment.\0\xff").unwrap();
    let app = App::new(Config {
        data_dir: fixture.path().into(),
        ..Config::default()
    })
    .unwrap();
    let result_directory = fixture.path().join(".coral/web-results");
    if blocked_report {
        fs::create_dir_all(result_directory.parent().unwrap()).unwrap();
        fs::write(&result_directory, b"Keep blocked report path.").unwrap();
    }
    let response = call(
        &app,
        Request::builder()
            .method("POST")
            .uri("/upload")
            .header(
                "content-type",
                "multipart/form-data; boundary=coral-import-property",
            )
            .body(Body::from(multipart(directory, files, order)))
            .unwrap(),
    )
    .await;
    let (html, stored) = if blocked_report {
        assert_eq!(response.status(), 200, "{stem} {directory} {order:?}");
        assert!(response.headers().get("location").is_none());
        let html = text(response).await;
        assert!(html.contains("操作已完成，但结果记录无法保存"));
        assert_eq!(
            fs::read(&result_directory).unwrap(),
            b"Keep blocked report path."
        );
        (html, None)
    } else {
        assert_eq!(response.status(), 303, "{stem} {directory} {order:?}");
        let location = response.headers()["location"].to_str().unwrap();
        let url = url::Url::parse(&format!("http://coral.invalid{location}")).unwrap();
        assert_eq!(url.path(), "/");
        let fields = url.query_pairs().collect::<Vec<_>>();
        assert_eq!(fields.len(), 3);
        let query = fields
            .into_iter()
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(query.len(), 3);
        assert_eq!(query["vault"], "default");
        assert_eq!(query["directory"], directory);
        let id = uuid::Uuid::parse_str(&query["result"]).unwrap();
        let stored: Value =
            serde_json::from_slice(&fs::read(result_directory.join(format!("{id}.json"))).unwrap())
                .unwrap();
        assert_eq!(stored["id"], id.to_string());
        assert_eq!(stored["vault_id"], "default");
        assert_eq!(stored["directory"], directory);
        assert_eq!(stored["imports"].as_array().unwrap().len(), order.len());
        let response = call(
            &app,
            Request::builder()
                .uri(location)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(response.status(), 200);
        (text(response).await, Some(stored))
    };
    let report = html
        .split_once("aria-label=\"导入结果\">")
        .unwrap()
        .1
        .split_once("</section>")
        .unwrap()
        .0;
    assert!(report.contains(&format!(
        "已导入 2 个文档，{} 个文件未导入",
        order.len() - 2
    )));
    assert!(report.contains("<summary>查看逐文件结果</summary>"));
    assert_eq!(report.matches("<li>").count(), order.len());
    let rows = report.split("<li>").skip(1).collect::<Vec<_>>();
    let mut saved = 0;
    for (position, index) in order.iter().enumerate() {
        let expected = &files[*index];
        let row = rows[position].split_once("</li>").unwrap().0;
        assert!(row.starts_with(&format!("<span>{}</span>：", expected.name)));
        let item = stored.as_ref().map(|result| &result["imports"][position]);
        if let Some(item) = item {
            assert_eq!(item["name"], expected.name);
        }
        if let Some(body) = expected.body {
            let suffix = ["-2.md", "-3.md"][saved];
            saved += 1;
            let name = format!("{stem}{suffix}");
            let path = if directory.is_empty() {
                name.clone()
            } else {
                format!("{directory}/{name}")
            };
            let uri = format!("coral://vault/default/{encoded_directory}{encoded_stem}{suffix}");
            assert!(row.contains(&format!(">{path}</a>")));
            assert_eq!(row.matches("<a href=").count(), 1);
            if let Some(item) = item {
                assert_eq!(item["path"], path);
                assert_eq!(item["uri"], uri);
                assert!(item.get("reason").is_none());
            }
            let document = app.registry.document(&uri).unwrap();
            assert_eq!(&*document.body, body);
            assert_eq!(document.metadata["title"], stem);
            let bytes = fs::read(root.join(&path)).unwrap();
            assert_eq!(bytes, document.raw.as_bytes());
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("uri", &uri)
                .finish();
            for endpoint in ["/document", "/api/document"] {
                let response = call(
                    &app,
                    Request::builder()
                        .uri(format!("{endpoint}?{query}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await;
                assert_eq!(response.status(), 200);
                if endpoint == "/api/document" {
                    let result: Value = serde_json::from_str(&text(response).await).unwrap();
                    assert_eq!(result["content"], &*document.raw);
                }
            }
            let response = call(
                &app,
                Request::builder()
                    .uri(format!("/download?{query}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(response.status(), 200);
            assert_eq!(
                to_bytes(response.into_body(), 1024 * 1024)
                    .await
                    .unwrap()
                    .as_ref(),
                bytes
            );
        } else {
            assert!(row.contains(expected.reason));
            assert!(!row.contains("<a "));
            assert!(!destination.join(&expected.name).exists());
            if let Some(item) = item {
                assert!(item["reason"].as_str().unwrap().contains(expected.reason));
                assert!(item.get("path").is_none());
                assert!(item.get("uri").is_none());
            }
        }
    }
    assert_eq!(saved, 2);
    assert_eq!(fs::read(existing_path).unwrap(), existing);
    assert_eq!(
        fs::read(root.join("sentinel.bin")).unwrap(),
        b"Keep attachment.\0\xff"
    );
    let mut paths = app
        .registry
        .scan("default")
        .unwrap()
        .documents
        .iter()
        .map(|document| document.relative.clone())
        .collect::<Vec<_>>();
    paths.sort();
    let mut expected = [".md", "-2.md", "-3.md"]
        .map(|suffix| {
            if directory.is_empty() {
                format!("{stem}{suffix}")
            } else {
                format!("{directory}/{stem}{suffix}")
            }
        })
        .to_vec();
    expected.sort();
    assert_eq!(paths, expected);
}

#[tokio::test]
async fn generated_mixed_imports_keep_every_ordered_outcome_and_saved_body() {
    for (stem, encoded) in STEMS {
        let files = imports(stem);
        for (directory, encoded_directory) in DIRECTORIES {
            for order in permutations() {
                check_import_order(
                    stem,
                    encoded,
                    directory,
                    encoded_directory,
                    &files,
                    &order,
                    false,
                )
                .await;
            }
        }
    }
}

#[tokio::test]
async fn generated_failed_report_storage_keeps_completed_import_outcomes_visible() {
    for (stem, encoded) in STEMS {
        let files = imports(stem);
        for (directory, encoded_directory) in DIRECTORIES {
            for shift in 0..5 {
                for reverse in [false, true] {
                    let mut order = (0..5).map(|index| (index + shift) % 5).collect::<Vec<_>>();
                    if reverse {
                        order.reverse();
                    }
                    check_import_order(
                        stem,
                        encoded,
                        directory,
                        encoded_directory,
                        &files,
                        &order,
                        true,
                    )
                    .await;
                }
            }
        }
    }
}

#[tokio::test]
async fn generated_oversized_imports_keep_other_outcomes_in_every_batch_position() {
    for (stem, encoded) in STEMS {
        let mut files = imports(stem);
        files.push(Import {
            name: "large.md".into(),
            bytes: vec![b'a'; 16 * 1024 * 1024 + 1],
            body: None,
            reason: "文件超过 16 MiB 大小限制",
        });
        for (directory, encoded_directory) in DIRECTORIES {
            for position in 0..6 {
                let mut order = vec![0, 1, 2, 3, 4];
                order.insert(position, 5);
                check_import_order(
                    stem,
                    encoded,
                    directory,
                    encoded_directory,
                    &files,
                    &order,
                    false,
                )
                .await;
            }
        }
    }
}
