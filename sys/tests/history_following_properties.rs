use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use coral::{config::Config, web::App};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use std::{fs, time::Duration};
use tokio::time::timeout;

#[tokio::test]
async fn generated_reading_uri_spellings_keep_the_selected_member_and_complete_page() {
    for (name, canonical, aliases) in [
        ("plain.md", "plain.md", ["%70lain.md", "pl%61in.md"]),
        (
            "中文 空格.md",
            "%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.md",
            ["中文 空格.md", "%e4%b8%ad%e6%96%87%20%e7%a9%ba%e6%a0%bc.md"],
        ),
        (
            "emoji😀+100%.md",
            "emoji%F0%9F%98%80%2B100%25.md",
            [
                "emoji%f0%9f%98%80%2b100%25.md",
                "%65moji%F0%9F%98%80%2B100%25.md",
            ],
        ),
    ] {
        for grouped in [false, true] {
            for newline in ["\n", "\r\n"] {
                let directory = tempfile::tempdir().unwrap();
                let root = directory.path().join("obsdian/default");
                fs::create_dir_all(&root).unwrap();
                let metadata = if grouped {
                    "---\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: en\ncoral_primary: false\n---\n"
                } else {
                    ""
                };
                let raw =
                    format!("{metadata}# Selected page\n\nSelected body.\n").replace('\n', newline);
                let primary = "---\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: zh\ncoral_primary: true\n---\n# Primary page\n\nPrimary body.\n";
                fs::write(root.join(name), &raw).unwrap();
                if grouped {
                    fs::write(root.join("primary.md"), primary).unwrap();
                }
                let app = App::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let mut expected = None;
                for spelling in [canonical, aliases[0], aliases[1]] {
                    let uri = format!("coral://vault/default/{spelling}");
                    let target = format!("/document?{}", coral::views::query(&[("uri", &uri)]));
                    let html = timeout(Duration::from_secs(5), async {
                        let response = TowerToHyperService::new(app.clone().router())
                            .call(Request::builder().uri(target).body(Body::empty()).unwrap())
                            .await
                            .unwrap();
                        assert_eq!(response.status(), 200, "{uri}, grouped={grouped}");
                        String::from_utf8(
                            to_bytes(response.into_body(), 1024 * 1024)
                                .await
                                .unwrap()
                                .to_vec(),
                        )
                        .unwrap()
                    })
                    .await
                    .unwrap();
                    assert!(html.contains("Selected body."));
                    assert!(html.contains(&format!(
                        "data-reading-document=\"coral://vault/default/{canonical}\""
                    )));
                    assert!(html.contains(&format!(
                        "data-reading-note=\"coral://vault/default/{}\"",
                        if grouped { "primary.md" } else { canonical }
                    )));
                    if let Some(expected) = &expected {
                        assert_eq!(&html, expected, "{uri}, grouped={grouped}");
                    } else {
                        expected = Some(html);
                    }
                }
                assert_eq!(fs::read(root.join(name)).unwrap(), raw.as_bytes());
                if grouped {
                    assert_eq!(
                        fs::read(root.join("primary.md")).unwrap(),
                        primary.as_bytes()
                    );
                }
            }
        }
    }
}

#[tokio::test]
async fn generated_reading_titles_keep_promoted_anchors_and_later_heading_content() {
    let titles = [
        (
            "First Title",
            "first-title",
            "first-title",
            "First Title",
            "First Title",
        ),
        (
            "设计 笔记",
            "设计-笔记",
            "%E8%AE%BE%E8%AE%A1-%E7%AC%94%E8%AE%B0",
            "设计 笔记",
            "设计 笔记",
        ),
        (
            "API `v2` & More",
            "api-v2-more",
            "api-v2-more",
            "API <code>v2</code> &amp; More",
            "API v2 &amp; More",
        ),
    ];
    let page_title = regex::Regex::new(r#"<div class="page-head"><h1([^>]*)>(.*?)</h1>"#).unwrap();
    let headings = regex::Regex::new(r#"<h([1-6]) id="([^"]*)">([\s\S]*?)</h[1-6]>"#).unwrap();
    let outline_links = regex::Regex::new(r##"<a href="#([^"]*)">(.*?)</a>"##).unwrap();
    for (source, id, fragment, rendered_title, outline_title) in titles {
        for setext in [false, true] {
            for leading in [false, true] {
                for newline in ["\n", "\r\n"] {
                    for bom in ["", "\u{feff}"] {
                        let directory = tempfile::tempdir().unwrap();
                        let root = directory.path().join("obsdian/default");
                        fs::create_dir_all(&root).unwrap();
                        let heading = if setext {
                            format!("{source}\n================")
                        } else {
                            format!("# {source}")
                        };
                        let opening = if leading {
                            ""
                        } else {
                            "Opening paragraph.\n\n"
                        };
                        let raw = format!(
                            "{bom}---\ntitle: 'Reading title & <safe>'\n---\n{opening}{heading}\n\nRetained body.\n\n## {source}\n\nSection body.\n\n# Later chapter\n\nLast body.\n"
                        )
                        .replace('\n', newline);
                        let sentinel = b"Keep these bytes.\r\n\0\xff";
                        fs::write(root.join("note.md"), &raw).unwrap();
                        fs::write(root.join("sentinel.bin"), sentinel).unwrap();
                        let app = App::new(Config {
                            data_dir: directory.path().into(),
                            ..Config::default()
                        })
                        .unwrap();
                        let html = timeout(Duration::from_secs(5), async {
                            let response = TowerToHyperService::new(app.router())
                                .call(
                                    Request::builder()
                                        .uri(
                                            "/document?uri=coral%3A%2F%2Fvault%2Fdefault%2Fnote.md",
                                        )
                                        .body(Body::empty())
                                        .unwrap(),
                                )
                                .await
                                .unwrap();
                            assert_eq!(response.status(), 200, "{raw}");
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
                        .unwrap();
                        let title = page_title.captures(&html).unwrap();
                        assert_eq!(page_title.captures_iter(&html).count(), 1, "{raw}");
                        assert_eq!(&title[2], "Reading title &amp; &lt;safe&gt;", "{raw}");
                        assert_eq!(
                            title[1].to_string(),
                            if leading {
                                format!(r#" id="{id}""#)
                            } else {
                                String::new()
                            },
                            "{raw}"
                        );
                        let article = html
                            .split_once("<article ")
                            .unwrap()
                            .1
                            .split_once('>')
                            .unwrap()
                            .1
                            .split_once("</article>")
                            .unwrap()
                            .0;
                        let actual_headings = headings
                            .captures_iter(article)
                            .map(|capture| {
                                (
                                    capture[1].to_string(),
                                    capture[2].to_string(),
                                    capture[3].to_string(),
                                )
                            })
                            .collect::<Vec<_>>();
                        let mut expected_headings = Vec::new();
                        if !leading {
                            expected_headings.push(("1".into(), id.into(), rendered_title.into()));
                        }
                        expected_headings.extend([
                            ("2".into(), format!("{id}-1"), rendered_title.into()),
                            ("1".into(), "later-chapter".into(), "Later chapter".into()),
                        ]);
                        assert_eq!(actual_headings, expected_headings, "{raw}: {article}");
                        assert_eq!(article.contains("Opening paragraph."), !leading, "{raw}");
                        for text in ["Retained body.", "Section body.", "Last body."] {
                            assert_eq!(article.matches(text).count(), 1, "{raw}: {article}");
                        }
                        let outline = html
                            .split_once(r#"aria-label="文章导航">"#)
                            .unwrap()
                            .1
                            .split_once("</aside>")
                            .unwrap()
                            .0;
                        let actual_links = outline_links
                            .captures_iter(outline)
                            .map(|capture| (capture[1].to_string(), capture[2].to_string()))
                            .collect::<Vec<_>>();
                        let mut expected_links = Vec::new();
                        if !leading {
                            expected_links.push((fragment.into(), outline_title.into()));
                        }
                        expected_links.extend([
                            (format!("{fragment}-1"), outline_title.into()),
                            ("later-chapter".into(), "Later chapter".into()),
                        ]);
                        assert_eq!(actual_links, expected_links, "{raw}: {outline}");
                        assert!(!article.contains("<safe>"), "{raw}: {article}");
                        assert_eq!(fs::read(root.join("note.md")).unwrap(), raw.as_bytes());
                        assert_eq!(fs::read(root.join("sentinel.bin")).unwrap(), sentinel);
                    }
                }
            }
        }
    }
}
