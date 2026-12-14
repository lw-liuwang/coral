use axum::{
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use coral::{config::Config, web::App};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use tokio::{sync::Barrier, task::JoinSet, time::timeout};

async fn request_asset(
    app: &Arc<App>,
    target: &str,
    method: &str,
    condition: Option<&str>,
) -> (u16, HeaderMap, Vec<u8>) {
    timeout(Duration::from_secs(5), async {
        let mut request = Request::builder().method(method).uri(target);
        if let Some(value) = condition {
            request = request.header("if-none-match", value);
        }
        let response = TowerToHyperService::new(app.clone().router())
            .call(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let (parts, body) = response.into_parts();
        let body = to_bytes(body, 8 * 1024 * 1024).await.unwrap();
        (parts.status.as_u16(), parts.headers, body.to_vec())
    })
    .await
    .unwrap()
}

fn embedded_files<'a>(directory: &'a include_dir::Dir<'a>) -> Vec<&'a include_dir::File<'a>> {
    directory
        .files()
        .chain(directory.dirs().flat_map(embedded_files))
        .collect()
}

#[tokio::test]
async fn generated_static_assets_keep_conditional_cache_and_frame_policies() {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let embedded = include_dir::include_dir!("$CARGO_MANIFEST_DIR/internal/assets/web");
    let mut assets: Vec<_> = embedded_files(&embedded)
        .into_iter()
        .map(|file| {
            let relative = file.path().to_str().unwrap();
            (
                format!("/static/{relative}"),
                if relative.starts_with("chunks/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                },
                file.contents(),
            )
        })
        .collect();
    assets.push((
        "/static/highlight.css".into(),
        "no-cache",
        coral::markdown::syntax_css().as_bytes(),
    ));
    assets.sort_by(|a, b| a.0.cmp(&b.0));
    let stale = "\"coral-property-absent-build\"";
    let other_stale = "\"coral-property-another-absent-build\"";
    for (target, cache_control, expected_body) in assets {
        let (status, baseline_headers, baseline_body) =
            request_asset(&app, &target, "GET", None).await;
        assert_eq!(status, 200, "{target}");
        assert!(!baseline_body.is_empty(), "{target}");
        assert_eq!(baseline_headers["cache-control"], cache_control, "{target}");
        assert_eq!(baseline_headers["x-content-type-options"], "nosniff");
        assert_eq!(baseline_body, expected_body, "{target}");
        assert_eq!(
            baseline_headers["content-length"],
            expected_body.len().to_string(),
            "{target}"
        );
        let policy = match target.as_str() {
            "/static/html-frame.html" => Some(
                "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
            ),
            "/static/mermaid.html" => Some(
                "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
            ),
            _ => None,
        };
        if let Some(expected) = policy {
            assert_eq!(baseline_headers["content-security-policy"], expected);
        }
        let tag = format!("\"{:x}\"", Sha256::digest(expected_body));
        assert_eq!(baseline_headers["etag"], tag, "{target}");
        assert_ne!(tag, stale);
        assert_ne!(tag, other_stale);
        for (name, condition, expected_status) in [
            ("unconditional", None, 200),
            ("strong", Some(tag.to_owned()), 304),
            ("weak", Some(format!("W/{tag}")), 304),
            ("list-first", Some(format!("{tag}, {stale}")), 304),
            ("list-last", Some(format!("{stale}, W/{tag}")), 304),
            ("wildcard", Some("*".to_owned()), 304),
            ("stale", Some(stale.to_owned()), 200),
            ("stale-list", Some(format!("{stale}, W/{other_stale}")), 200),
        ] {
            let (get_status, get_headers, get_body) =
                request_asset(&app, &target, "GET", condition.as_deref()).await;
            let (head_status, head_headers, head_body) =
                request_asset(&app, &target, "HEAD", condition.as_deref()).await;
            assert_eq!(get_status, expected_status, "{target}, {name}");
            assert_eq!(head_status, expected_status, "{target}, {name}");
            assert_eq!(
                get_headers["content-length"],
                expected_body.len().to_string(),
                "{target}, {name}"
            );
            assert!(head_body.is_empty(), "{target}, {name}");
            if expected_status == 304 {
                assert!(get_body.is_empty(), "{target}, {name}");
            } else {
                assert_eq!(get_body, baseline_body, "{target}, {name}");
            }
            for header in [
                "etag",
                "cache-control",
                "content-type",
                "content-length",
                "content-security-policy",
                "x-content-type-options",
            ] {
                assert_eq!(
                    get_headers.get(header),
                    head_headers.get(header),
                    "{target}, {name}, {header}"
                );
            }
            for header in [
                "etag",
                "cache-control",
                "content-security-policy",
                "x-content-type-options",
            ] {
                assert_eq!(
                    get_headers.get(header),
                    baseline_headers.get(header),
                    "{target}, {name}, {header}"
                );
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn generated_concurrent_asset_requests_keep_bytes_and_tags_across_apps() {
    let directories = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let apps: Vec<_> = directories
        .iter()
        .map(|directory| {
            let mut app = App::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            Arc::get_mut(&mut app).unwrap().nonce = "coral-asset-property".into();
            app
        })
        .collect();
    let assets = [
        (
            "/static/client.js",
            include_bytes!("../internal/assets/web/client.js").as_slice(),
        ),
        (
            "/static/html-frame.html",
            include_bytes!("../internal/assets/web/html-frame.html").as_slice(),
        ),
        (
            "/static/highlight.css",
            coral::markdown::syntax_css().as_bytes(),
        ),
    ];
    let tags: Vec<_> = assets
        .iter()
        .map(|(_, bytes)| format!("\"{:x}\"", Sha256::digest(bytes)))
        .collect();
    let start = Arc::new(Barrier::new(apps.len() * assets.len() * 4 + 1));
    let mut requests = JoinSet::new();
    for (app_index, app) in apps.iter().enumerate() {
        for (asset_index, (target, _)) in assets.iter().enumerate() {
            let tag = &tags[asset_index];
            let other_tag = &tags[(asset_index + 1) % tags.len()];
            assert_ne!(tag, other_tag, "{target}");
            for (case, condition, expected_status) in [
                (0, None, 200),
                (1, Some(tag.clone()), 304),
                (2, Some(format!("W/{tag}")), 304),
                (3, Some(other_tag.clone()), 200),
            ] {
                let start = start.clone();
                let app = app.clone();
                let target = *target;
                requests.spawn(async move {
                    start.wait().await;
                    (
                        app_index,
                        asset_index,
                        case,
                        expected_status,
                        request_asset(&app, target, "GET", condition.as_deref()).await,
                    )
                });
            }
        }
    }
    start.wait().await;
    let mut responses = BTreeMap::new();
    timeout(Duration::from_secs(10), async {
        while let Some(result) = requests.join_next().await {
            let (app_index, asset_index, case, expected_status, (status, headers, body)) =
                result.unwrap();
            let (target, expected_body) = assets[asset_index];
            assert_eq!(status, expected_status, "{target}, {app_index}, {case}");
            assert_eq!(headers["etag"], tags[asset_index], "{target}");
            assert_eq!(
                headers["content-length"],
                expected_body.len().to_string(),
                "{target}"
            );
            if expected_status == 304 {
                assert!(body.is_empty(), "{target}, {app_index}, {case}");
            } else {
                assert_eq!(body, expected_body, "{target}, {app_index}, {case}");
            }
            if let Some(previous) = responses.insert((asset_index, case), (headers, body)) {
                assert_eq!(
                    responses[&(asset_index, case)],
                    previous,
                    "{target}, {app_index}, {case}"
                );
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(responses.len(), assets.len() * 4);
    for (asset_index, (target, _)) in assets.iter().enumerate() {
        assert_eq!(
            responses[&(asset_index, 0)],
            responses[&(asset_index, 3)],
            "{target}, stale condition"
        );
        assert_eq!(
            responses[&(asset_index, 1)],
            responses[&(asset_index, 2)],
            "{target}, strong and weak conditions"
        );
        let baseline = &responses[&(asset_index, 0)].0;
        for case in 1..4 {
            let headers = &responses[&(asset_index, case)].0;
            for header in [
                "etag",
                "cache-control",
                "content-length",
                "content-security-policy",
                "x-content-type-options",
            ] {
                assert_eq!(
                    headers.get(header),
                    baseline.get(header),
                    "{target}, {case}, {header}"
                );
            }
        }
    }
}

#[tokio::test]
async fn generated_head_responses_keep_get_lengths_without_payloads() {
    for ending in ["\n", "\r\n"] {
        for text in ["# Note\nSimple body.", "# 中文 😀\nNon-ASCII bytes."] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().join("obsdian/default");
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join("note.md"), text.replace('\n', ending)).unwrap();
            std::fs::write(root.join("image.png"), b"\x89PNG\r\n\x00\xff").unwrap();
            let app = App::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            for (target, expected_status) in [
                ("/", 200),
                ("/?vault=default", 200),
                ("/document?uri=coral://vault/default/note.md", 200),
                ("/api/documents?vault=default", 200),
                ("/api/document?uri=coral://vault/default/note.md", 200),
                ("/download?uri=coral://vault/default/note.md", 200),
                ("/asset?uri=coral://vault/default/image.png", 200),
                ("/api/documents?limit=invalid", 400),
                ("/missing", 404),
                ("/static/missing", 404),
                ("/mcp", 405),
            ] {
                let (get_status, get_headers, get_body) =
                    request_asset(&app, target, "GET", None).await;
                let (head_status, head_headers, head_body) =
                    request_asset(&app, target, "HEAD", None).await;
                assert_eq!(get_status, expected_status, "{target}");
                assert_eq!(head_status, expected_status, "{target}");
                assert!(!get_body.is_empty(), "{target}");
                assert!(head_body.is_empty(), "{target}");
                assert_eq!(get_headers["content-length"], get_body.len().to_string());
                assert_eq!(head_headers, get_headers, "{target}");
            }
        }
    }
}
