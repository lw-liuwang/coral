use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use coral::{config::Config, web::App};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use std::{fs, sync::Arc, time::Duration};
use tokio::time::timeout;

async fn reading_page(app: &Arc<App>, target: &str) -> String {
    timeout(Duration::from_secs(5), async {
        let response = TowerToHyperService::new(app.clone().router())
            .call(Request::builder().uri(target).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{target}");
        assert!(
            response.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        String::from_utf8(
            to_bytes(response.into_body(), 1024 * 1024)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap()
    })
    .await
    .unwrap()
}

fn article(html: &str) -> &str {
    html.split_once("<article ")
        .unwrap()
        .1
        .split_once('>')
        .unwrap()
        .1
        .split_once("</article>")
        .unwrap()
        .0
}

#[tokio::test]
async fn generated_reference_links_open_local_notes_while_wiki_links_open_root_notes() {
    let anchors = regex::Regex::new(r#"<a href="([^"]*)""#).unwrap();
    for (name, encoded) in [
        ("space name", "space%20name"),
        ("设计", "%E8%AE%BE%E8%AE%A1"),
    ] {
        for extension in ["md", "markdown"] {
            for newline in ["\n", "\r\n"] {
                for definitions_first in [false, true] {
                    for (links, local_label, root_label) in [
                        (
                            "[Local][local-ref] [Root][root-ref]",
                            "local-ref",
                            "root-ref",
                        ),
                        ("[Local][] [Root][]", "Local", "Root"),
                        ("[Local] [Root]", "Local", "Root"),
                    ] {
                        let directory = tempfile::tempdir().unwrap();
                        let root = directory.path().join("obsdian/default");
                        fs::create_dir_all(root.join("docs")).unwrap();
                        let filename = format!("{name}.{extension}");
                        let local_path = format!("docs/{filename}");
                        let definitions = format!(
                            "[{local_label}]: {encoded}.{extension}#Part%20One \"Local title\"\n[{root_label}]: ../{encoded}.{extension}#Part%20One \"Root title\""
                        );
                        let links = format!("{links} [[{name}#Part One|Wiki]]");
                        let source = if definitions_first {
                            format!("# Source\n\n{definitions}\n\n{links}\n")
                        } else {
                            format!("# Source\n\n{links}\n\n{definitions}\n")
                        }
                        .replace('\n', newline);
                        let root_raw = "# Root\n\n## Part One\n\nRoot-only body.\n";
                        let local_raw = "# Local\n\n## Part One\n\nLocal-only body.\n";
                        let files = [
                            (filename.as_str(), root_raw),
                            (local_path.as_str(), local_raw),
                            ("docs/current.md", source.as_str()),
                            ("sentinel.bin", "Keep these fixture bytes.\r\n"),
                        ];
                        for (path, bytes) in files {
                            fs::write(root.join(path), bytes).unwrap();
                        }
                        let app = App::new(Config {
                            data_dir: directory.path().into(),
                            ..Config::default()
                        })
                        .unwrap();
                        let html = reading_page(
                            &app,
                            "/document?uri=coral%3A%2F%2Fvault%2Fdefault%2Fdocs%2Fcurrent.md",
                        )
                        .await;
                        let body = article(&html);
                        assert!(!body.contains("class=\"broken\""), "{source}: {body}");
                        let actual = anchors
                            .captures_iter(body)
                            .map(|capture| {
                                url::Url::parse(&format!("http://coral.invalid{}", &capture[1]))
                                    .unwrap()
                            })
                            .collect::<Vec<_>>();
                        assert_eq!(actual.len(), 3, "{source}: {body}");
                        let local_uri = format!("coral://vault/default/docs/{encoded}.{extension}");
                        let root_uri = format!("coral://vault/default/{encoded}.{extension}");
                        for (url, uri, expected_body, excluded_body) in [
                            (
                                &actual[0],
                                local_uri.as_str(),
                                "Local-only body.",
                                "Root-only body.",
                            ),
                            (
                                &actual[1],
                                root_uri.as_str(),
                                "Root-only body.",
                                "Local-only body.",
                            ),
                            (
                                &actual[2],
                                root_uri.as_str(),
                                "Root-only body.",
                                "Local-only body.",
                            ),
                        ] {
                            assert_eq!(
                                url.origin().ascii_serialization(),
                                "http://coral.invalid",
                                "{source}: {url}"
                            );
                            assert_eq!(url.path(), "/document", "{source}: {url}");
                            assert_eq!(
                                url.query_pairs().collect::<Vec<_>>(),
                                [("uri".into(), uri.into())],
                                "{source}: {url}"
                            );
                            assert_eq!(url.fragment(), Some("part-one"), "{source}: {url}");
                            let target = format!("{}?{}", url.path(), url.query().unwrap());
                            let opened = reading_page(&app, &target).await;
                            let opened = article(&opened);
                            assert!(opened.contains(expected_body), "{source}: {opened}");
                            assert!(!opened.contains(excluded_body), "{source}: {opened}");
                        }
                        for (path, bytes) in files {
                            assert_eq!(fs::read(root.join(path)).unwrap(), bytes.as_bytes());
                        }
                    }
                }
            }
        }
    }
}
