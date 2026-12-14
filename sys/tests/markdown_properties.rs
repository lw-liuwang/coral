use coral::{config::Config, content::Metadata, markdown, vault::Registry};
use std::{collections::HashSet, fs, sync::LazyLock};

fn rendered_document_targets(html: &str) -> Vec<(String, String)> {
    static LINKS: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"<a href="([^"]*)""#).unwrap());
    LINKS
        .captures_iter(html)
        .map(|capture| {
            let url = url::Url::parse(&format!("http://coral.invalid{}", &capture[1])).unwrap();
            assert_eq!(url.path(), "/document", "{html}");
            let uri = url
                .query_pairs()
                .find(|(key, _)| key == "uri")
                .unwrap()
                .1
                .into_owned();
            (uri, url.fragment().unwrap_or("").into())
        })
        .collect()
}

#[test]
fn generated_relative_and_wiki_links_keep_distinct_targets_after_relocation() {
    for (name, encoded, uri_name) in [
        ("design", "d%65sign", "design"),
        ("space name", "space%20name", "space%20name"),
        ("rate%20note", "rate%2520note", "rate%2520note"),
        ("设计", "%E8%AE%BE%E8%AE%A1", "%E8%AE%BE%E8%AE%A1"),
    ] {
        for extension in ["md", "markdown"] {
            for (markdown_fragment, wiki_fragment, fragment) in
                [("", "", ""), ("#Part%20One", "#Part One", "part-one")]
            {
                let directory = tempfile::tempdir().unwrap();
                let registry = Registry::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let vault = registry.vault("default").unwrap();
                for folder in ["docs", "archive"] {
                    fs::create_dir(vault.root.join(folder)).unwrap();
                }
                let filename = format!("{name}.{extension}");
                let local_path = format!("docs/{filename}");
                let archived_path = format!("archive/{filename}");
                let root_uri = format!("coral://vault/default/{uri_name}.{extension}");
                let local_uri = format!("coral://vault/default/docs/{uri_name}.{extension}");
                let archived_uri = format!("coral://vault/default/archive/{uri_name}.{extension}");
                let local_raw = "---\naliases: [stable alias]\n---\n# Local\n\n## Part One\n";
                fs::write(vault.root.join(&filename), "# Root\n\n## Part One\n").unwrap();
                fs::write(vault.root.join(&local_path), local_raw).unwrap();
                let source = [name, encoded]
                    .into_iter()
                    .map(|spelling| {
                        format!(
                            "[Local](<{spelling}.{extension}{markdown_fragment}>)\n\n[Root](<../{spelling}.{extension}{markdown_fragment}>)\n\n[[{spelling}{wiki_fragment}|Root wiki]]\n\n[[{spelling}.{extension}{wiki_fragment}|Root extension]]\n\n[[stable alias{wiki_fragment}|Local alias]]\n\n"
                        )
                    })
                    .collect::<String>();
                fs::write(vault.root.join("docs/current.md"), &source).unwrap();

                for (move_target, expected_local) in [(false, &local_uri), (true, &archived_uri)] {
                    if move_target {
                        let target = registry.document(&local_uri).unwrap();
                        let result = registry
                            .relocate(&local_uri, &archived_path, &target.version, "", true, false)
                            .unwrap();
                        assert_eq!(result["uri"], archived_uri);
                        assert_eq!(
                            fs::read_to_string(vault.root.join(&archived_path)).unwrap(),
                            local_raw
                        );
                        assert!(!vault.root.join(&local_path).exists());
                    }
                    let current = registry
                        .document("coral://vault/default/docs/current.md")
                        .unwrap();
                    let scan = registry.scan("default").unwrap();
                    let rendered = markdown::render(
                        &current.body,
                        &scan.documents,
                        Some(&current),
                        &current.metadata,
                    );
                    let expected = [
                        expected_local,
                        &root_uri,
                        &root_uri,
                        &root_uri,
                        expected_local,
                    ]
                    .repeat(2)
                    .into_iter()
                    .map(|uri| (uri.clone(), fragment.to_string()))
                    .collect::<Vec<_>>();
                    assert_eq!(
                        rendered_document_targets(&rendered.html),
                        expected,
                        "{name:?}, {extension}, {markdown_fragment}, {expected_local}"
                    );
                    if !move_target && name == "design" && extension == "md" && fragment.is_empty()
                    {
                        let rendered = markdown::render(
                            "[Local](design.md) [Root](../design.md)",
                            &scan.documents,
                            Some(&current),
                            &current.metadata,
                        );
                        assert_eq!(
                            rendered_document_targets(&rendered.html),
                            [
                                (expected_local.to_string(), String::new()),
                                (root_uri.clone(), String::new()),
                            ]
                        );
                    }
                    for target in [
                        format!("../../{encoded}.{extension}"),
                        format!("stable%20alias.{extension}"),
                    ] {
                        let rendered = markdown::render(
                            &format!("[Missing](<{target}>)"),
                            &scan.documents,
                            Some(&current),
                            &current.metadata,
                        );
                        assert_eq!(
                            rendered.html,
                            format!("<p><a href=\"{target}\" class=\"broken\">Missing</a></p>\n")
                        );
                    }
                }
                assert_eq!(
                    fs::read_to_string(vault.root.join(&filename)).unwrap(),
                    "# Root\n\n## Part One\n"
                );
            }
        }
    }
}

#[tokio::test]
async fn special_name_relocations_keep_rendered_links_images_and_labels_bound() {
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use hyper::service::Service;
    use hyper_util::service::TowerToHyperService;
    let directory = tempfile::tempdir().unwrap();
    let registry = Registry::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let vault = registry.vault("default").unwrap();
    fs::create_dir_all(vault.root.join("docs/assets")).unwrap();
    fs::write(vault.root.join("docs/day.md"), "# Day").unwrap();
    fs::write(vault.root.join("docs/note.md"), "# Note").unwrap();
    fs::write(
        vault.root.join("docs/design.md"),
        "---\naliases: [架构]\n---\n# 设计 标题",
    )
    .unwrap();
    fs::write(vault.root.join("docs/assets/pixel.png"), [8, 9]).unwrap();
    fs::write(vault.root.join("source.md"), "[[docs/day#part|显示文字]] [day](docs/day.md#part)\n\n![[docs/assets/pixel.png|300]] ![pixel](docs/assets/pixel.png)").unwrap();
    let cases = [
        (
            "docs/day.md",
            "coral://vault/default/docs/day.md",
            "coral://vault/default/docs/assets/pixel.png",
        ),
        (
            "docs/每日 #100%[x].md",
            "coral://vault/default/docs/%E6%AF%8F%E6%97%A5%20%23100%25%5Bx%5D.md",
            "coral://vault/default/docs/assets/pixel.png",
        ),
        (
            "资料 #50%[a]/每日 #100%[x].md",
            "coral://vault/default/%E8%B5%84%E6%96%99%20%2350%25%5Ba%5D/%E6%AF%8F%E6%97%A5%20%23100%25%5Bx%5D.md",
            "coral://vault/default/%E8%B5%84%E6%96%99%20%2350%25%5Ba%5D/assets/pixel.png",
        ),
    ];
    let images = regex::Regex::new(r#"<img src="([^"]*)" alt="([^"]*)""#).unwrap();
    for (step, (path, expected_uri, asset_uri)) in cases.iter().enumerate() {
        if step == 1 {
            let document = registry.document(cases[0].1).unwrap();
            registry
                .rename(
                    &document.uri,
                    "每日 #100%[x].md",
                    &document.version,
                    "",
                    true,
                )
                .unwrap();
        } else if step == 2 {
            fs::create_dir_all(vault.root.join("资料 %2350%25%5Ba%5D/assets/pixel.png")).unwrap();
            let entry = registry.entry("coral://vault/default/docs").unwrap();
            registry
                .rename(&entry.uri, "资料 #50%[a]", &entry.version, "", true)
                .unwrap();
        }
        let current = registry
            .document("coral://vault/default/source.md")
            .unwrap();
        let scan = registry.scan("default").unwrap();
        let rendered = markdown::render(
            &current.body,
            &scan.documents,
            Some(&current),
            &current.metadata,
        );
        assert_eq!(
            rendered_document_targets(&rendered.html),
            vec![(expected_uri.to_string(), "part".into()); 2]
        );
        assert!(rendered.html.contains(">显示文字</a> <a href="));
        assert!(rendered.html.contains(">day</a>"));
        assert!(!rendered.html.contains("class=\"broken\""));
        assert!(rendered.html.contains(" width=\"300\""));
        let sources: Vec<_> = images
            .captures_iter(&rendered.html)
            .map(|image| {
                let url = url::Url::parse(&format!("http://coral.invalid{}", &image[1])).unwrap();
                assert_eq!(url.path(), "/asset");
                url.query_pairs()
                    .find(|(key, _)| key == "uri")
                    .unwrap()
                    .1
                    .into_owned()
            })
            .collect();
        let wiki_asset_uri = if step == 2 {
            "coral://vault/default/%E8%B5%84%E6%96%99%20%252350%2525%255Ba%255D/assets/pixel.png"
        } else {
            asset_uri
        };
        assert_eq!(sources, [wiki_asset_uri.to_string(), asset_uri.to_string()]);
        let app = coral::web::App::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        for literal_present in [false, true] {
            if literal_present {
                if step != 2 {
                    continue;
                }
                let literal = vault.root.join("资料 %2350%25%5Ba%5D/assets/pixel.png");
                fs::remove_dir(&literal).unwrap();
                fs::write(literal, [10, 11]).unwrap();
            }
            for (index, image) in images.captures_iter(&rendered.html).enumerate() {
                let response = TowerToHyperService::new(app.clone().router())
                    .call(Request::get(&image[1]).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                assert_eq!(response.status(), 200);
                assert_eq!(
                    to_bytes(response.into_body(), usize::MAX)
                        .await
                        .unwrap()
                        .as_ref(),
                    if literal_present && index == 0 {
                        [10, 11]
                    } else {
                        [8, 9]
                    }
                );
            }
        }
        assert_eq!(fs::read_to_string(vault.root.join(path)).unwrap(), "# Day");
        let wiki_source = if step == 0 {
            "[[docs/design#设计 标题|别名]] [[Missing]] `[[Not a link]]`\n\n<script>alert(1)</script>"
        } else {
            "[[架构#设计 标题|别名]] [[Missing]] `[[Not a link]]`\n\n<script>alert(1)</script>"
        };
        let wiki = markdown::render(
            wiki_source,
            &scan.documents,
            Some(&current),
            &current.metadata,
        );
        assert!(wiki.html.contains(">别名</a>"));
        assert!(
            wiki.html
                .contains("#%E8%AE%BE%E8%AE%A1-%E6%A0%87%E9%A2%98\"")
        );
        assert!(
            wiki.html
                .contains("class=\"broken\" title=\"页面不存在\">Missing</a>")
        );
        assert!(wiki.html.contains("<code>[[Not a link]]</code>"));
        assert!(!wiki.html.contains("<script>"));
        assert!(!wiki.html.contains("title=Not"));
        if step == 0 {
            let reference = markdown::render(
                "> [note][n]\n>\n> [n]:\n>   docs/note.md\n",
                &scan.documents,
                Some(&current),
                &current.metadata,
            );
            assert_eq!(
                rendered_document_targets(&reference.html),
                [("coral://vault/default/docs/note.md".into(), String::new())]
            );
        }
    }
}

#[test]
fn preexisting_literal_encoded_asset_refuses_ambiguous_folder_rename_without_writes() {
    for decoy in [
        "资料 %2350%25%5Ba%5D/assets/pixel.png",
        "资料 %2350%25%5Ba%5D",
    ] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = registry.vault("default").unwrap();
        fs::create_dir_all(vault.root.join("docs/assets")).unwrap();
        fs::write(vault.root.join("docs/assets/pixel.png"), [8, 9]).unwrap();
        let literal = vault.root.join(decoy);
        fs::create_dir_all(literal.parent().unwrap()).unwrap();
        fs::write(&literal, [10, 11]).unwrap();
        let source = "![[docs/assets/pixel.png|300]]\n";
        fs::write(vault.root.join("source.md"), source).unwrap();
        let entry = registry.entry("coral://vault/default/docs").unwrap();
        let result = registry.rename(&entry.uri, "资料 #50%[a]", &entry.version, "", true);
        assert!(
            result.is_err(),
            "{decoy}: ambiguous rename succeeded: {result:?}"
        );
        assert_eq!(result.unwrap_err().status, 409);
        assert_eq!(
            fs::read_to_string(vault.root.join("source.md")).unwrap(),
            source
        );
        assert_eq!(
            fs::read(vault.root.join("docs/assets/pixel.png")).unwrap(),
            [8, 9]
        );
        assert_eq!(fs::read(literal).unwrap(), [10, 11]);
        assert!(!vault.root.join("资料 #50%[a]").exists());
    }
}

#[test]
fn generated_link_resolution_keeps_path_alias_and_decoding_priority() {
    for (name, encoded) in [
        ("design", "d%65sign"),
        ("space name", "space%20name"),
        ("设计", "%E8%AE%BE%E8%AE%A1"),
    ] {
        for folder in ["docs", "资料"] {
            for extension in ["md", "markdown"] {
                let directory = tempfile::tempdir().unwrap();
                let registry = Registry::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let vault = registry.vault("default").unwrap();
                fs::create_dir(vault.root.join(folder)).unwrap();
                fs::create_dir(vault.root.join("other")).unwrap();
                fs::create_dir_all(vault.root.join("docs")).unwrap();
                fs::create_dir(vault.root.join("wiki")).unwrap();
                let current_path = format!("{folder}/current.{extension}");
                let global_path = format!("{name}.{extension}");
                let local_path = format!("{folder}/{name}.{extension}");
                let raw_global_path = format!("{encoded}.{extension}");
                let raw_local_path = format!("{folder}/{encoded}.{extension}");
                let local_only_path = format!("{folder}/local.{extension}");
                let unique_path = format!("other/unique.{extension}");
                let second_path = format!("other/second.{extension}");
                let suffix_path = format!("other/suffix.{extension}");
                let root_only_path = format!("root-only.{extension}");
                let literal_percent_path = String::from("docs/a%20b.md");
                let space_path = String::from("docs/a b.md");
                let origin_path = String::from("Origin.md");
                let wiki_path = String::from("wiki/Origin.md");
                for (path, metadata) in [
                    (&current_path, ""),
                    (&global_path, ""),
                    (&local_path, ""),
                    (&raw_global_path, ""),
                    (&raw_local_path, ""),
                    (&local_only_path, ""),
                    (&unique_path, "aliases: [stable alias, ambiguous alias]"),
                    (&second_path, "aliases: [ambiguous alias]"),
                    (&suffix_path, ""),
                    (&root_only_path, ""),
                    (&literal_percent_path, ""),
                    (&space_path, ""),
                    (&origin_path, ""),
                    (&wiki_path, ""),
                ] {
                    fs::write(
                        vault.root.join(path),
                        format!("---\n{metadata}\n---\n# Fixture\n"),
                    )
                    .unwrap();
                }
                let scan = registry.scan("default").unwrap();
                let mut documents = scan.documents.clone();
                let named_file = format!("{name}.{extension}");
                let encoded_file = format!("{encoded}.{extension}");
                let local_file = format!("./local.{extension}");
                let parent_file = format!("../{name}.{extension}");
                let cases = [
                    ("", false, true, Some(current_path.as_str())),
                    ("#heading", false, true, Some(current_path.as_str())),
                    ("", true, true, Some(current_path.as_str())),
                    ("#heading", true, true, Some(current_path.as_str())),
                    (name, false, true, Some(global_path.as_str())),
                    (name, true, true, Some(local_path.as_str())),
                    (named_file.as_str(), false, true, Some(global_path.as_str())),
                    (named_file.as_str(), true, true, Some(local_path.as_str())),
                    (encoded, false, true, Some(raw_global_path.as_str())),
                    (encoded, true, true, Some(local_path.as_str())),
                    (
                        encoded_file.as_str(),
                        false,
                        true,
                        Some(raw_global_path.as_str()),
                    ),
                    (encoded_file.as_str(), true, true, Some(local_path.as_str())),
                    ("local", false, true, Some(local_only_path.as_str())),
                    ("local", true, true, Some(local_only_path.as_str())),
                    (
                        local_file.as_str(),
                        false,
                        true,
                        Some(local_only_path.as_str()),
                    ),
                    (
                        local_file.as_str(),
                        true,
                        true,
                        Some(local_only_path.as_str()),
                    ),
                    (
                        parent_file.as_str(),
                        false,
                        true,
                        Some(global_path.as_str()),
                    ),
                    (parent_file.as_str(), true, true, Some(global_path.as_str())),
                    ("stable alias", false, true, Some(unique_path.as_str())),
                    ("stable%20alias", false, true, Some(unique_path.as_str())),
                    ("stable alias", true, true, None),
                    ("ambiguous alias", false, true, None),
                    ("ambiguous alias", true, true, None),
                    ("suffix", false, true, Some(suffix_path.as_str())),
                    ("suffix", true, true, None),
                    ("root-only", false, true, Some(root_only_path.as_str())),
                    ("root-only", true, true, None),
                    ("docs/a%20b", false, true, Some("docs/a%20b.md")),
                    ("docs/a%2520b", false, true, Some("docs/a%20b.md")),
                    ("docs/a%20b", false, false, Some("docs/a%20b.md")),
                    ("docs/a%2520b", false, false, Some("docs/a%20b.md")),
                    ("wiki/Origin", false, true, Some("wiki/Origin.md")),
                    ("missing", false, true, None),
                    ("missing", true, true, None),
                    ("", false, false, None),
                    ("#heading", true, false, None),
                    (name, false, false, Some(global_path.as_str())),
                    (name, true, false, None),
                    ("local", false, false, Some(local_only_path.as_str())),
                    ("stable alias", false, false, Some(unique_path.as_str())),
                    ("ambiguous alias", false, false, None),
                ];
                for reversed in [false, true] {
                    if reversed {
                        documents.reverse();
                    }
                    let current = documents
                        .iter()
                        .find(|d| d.relative == current_path)
                        .unwrap();
                    let links = markdown::Links::new(&documents);
                    for (target, relative, has_current, expected) in cases {
                        assert_eq!(
                            links
                                .resolve(target, has_current.then_some(current), relative)
                                .map(|d| d.relative.as_str()),
                            expected,
                            "{name:?}, {folder}, {extension}, {target:?}, relative={relative}, current={has_current}, reversed={reversed}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn generated_backlinks_ignore_repeated_targets_and_keep_source_family_order() {
    let expected = vec![
        (
            "coral://vault/default/30-source.md".to_string(),
            String::new(),
        ),
        (
            "coral://vault/default/20-second.md".to_string(),
            String::new(),
        ),
    ];
    for repetitions in [1, 2, 15] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = registry.vault("default").unwrap();
        let missing = "[[missing]]\n\n".repeat(repetitions);
        let target_links = "[[10-target]] [[10-target.en]]\n\n".repeat(repetitions);
        let code = format!("`[[10-target]] [[10-target.en]]`\n\n```md\n{target_links}```\n");
        for (relative, metadata, body) in [
            (
                "01-source.en.md",
                "title: English source\ncoral_note_id: 00000000-0000-0000-0000-000000000002\ncoral_language: en\ncoral_primary: false",
                format!(
                    "{missing}{}{code}",
                    "[[10-target.en]]\n\n".repeat(repetitions)
                ),
            ),
            (
                "10-target.md",
                "title: Target\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: zh\ncoral_primary: true",
                format!("# Target\n\n{target_links}"),
            ),
            (
                "10-target.en.md",
                "title: English target\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: en\ncoral_primary: false",
                format!("# English target\n\n{target_links}"),
            ),
            (
                "20-second.md",
                "title: Second source",
                format!(
                    "{missing}{}{target_links}{code}",
                    "[[40-decoy]]\n\n".repeat(repetitions)
                ),
            ),
            (
                "30-source.md",
                "title: 中文来源\ncoral_note_id: 00000000-0000-0000-0000-000000000002\ncoral_language: zh\ncoral_primary: true",
                format!("{missing}{}{code}", "[[10-target]]\n\n".repeat(repetitions)),
            ),
            (
                "40-decoy.md",
                "title: Code decoy",
                format!("{missing}{code}"),
            ),
        ] {
            fs::write(
                vault.root.join(relative),
                format!("---\n{metadata}\n---\n{body}"),
            )
            .unwrap();
        }
        for relative in ["10-target.md", "10-target.en.md"] {
            let uri = format!("coral://vault/default/{relative}");
            let html = registry.document_page(&uri, "test-nonce", "", "").unwrap();
            let backlinks = html
                .split_once(r#"<section class="backlinks">"#)
                .unwrap()
                .1
                .split_once("</section>")
                .unwrap()
                .0;
            assert_eq!(
                rendered_document_targets(backlinks),
                expected,
                "repetitions={repetitions}, target={relative}"
            );
            assert!(backlinks.contains(">中文来源</a>"), "{backlinks}");
            assert!(!backlinks.contains(">English source</a>"), "{backlinks}");
        }
    }
}

#[test]
fn generated_backlinks_keep_source_local_resolution_and_distinct_targets() {
    let expected = ["b/01-source.md", "b/02-source.md", "b/03-source.md"]
        .map(|path| (format!("coral://vault/default/{path}"), String::new()));
    for repetitions in [1, 2, 15] {
        for interleaved in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let vault = registry.vault("default").unwrap();
            for folder in ["a", "b"] {
                fs::create_dir(vault.root.join(folder)).unwrap();
            }
            let local = "[[00]]\n\n".repeat(repetitions);
            let missing = if interleaved {
                "[[missing]] [[destinatio]] [[missing]]\n\n"
            } else {
                "[[missing]] [[missing]] [[destinatio]]\n\n"
            }
            .repeat(repetitions);
            for (path, body) in [
                ("a/00.md", "# Other target".to_string()),
                ("a/source.md", local.clone()),
                (
                    "b/00.md",
                    "---\naliases: [destination]\n---\n# Target\n\n## Part\n\n[[destination#Part]] [Other](../a/00.md) [[00#Part]]".to_string(),
                ),
                ("b/01-source.md", local.clone()),
                ("b/02-source.md", local.clone()),
                (
                    "b/03-source.md",
                    format!("{missing}[[destination#part]] [[destination#part]]"),
                ),
                ("b/04-decoy.md", missing),
            ] {
                fs::write(vault.root.join(path), body).unwrap();
            }
            let html = registry
                .document_page("coral://vault/default/b/00.md", "test-nonce", "", "")
                .unwrap();
            let article = html
                .split_once("<article ")
                .unwrap()
                .1
                .split_once("</article>")
                .unwrap()
                .0;
            assert_eq!(
                rendered_document_targets(article),
                [
                    ("coral://vault/default/b/00.md".into(), "part".into()),
                    ("coral://vault/default/a/00.md".into(), String::new()),
                    ("coral://vault/default/b/00.md".into(), "part".into()),
                ],
                "repetitions={repetitions}, interleaved={interleaved}"
            );
            let backlinks = html
                .split_once(r#"<section class="backlinks">"#)
                .unwrap()
                .1
                .split_once("</section>")
                .unwrap()
                .0;
            assert_eq!(
                rendered_document_targets(backlinks),
                expected,
                "repetitions={repetitions}, interleaved={interleaved}"
            );
        }
    }
}

fn rendered_code_sources(html: &str) -> Vec<String> {
    static CODE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?s)<code(?:\s[^>]*)?>(.*?)</code>").unwrap());
    static SPAN: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"</?span(?:\s[^>]*)?>").unwrap());
    CODE.captures_iter(html)
        .map(|capture| {
            SPAN.replace_all(&capture[1], "")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&#34;", "\"")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&#x27;", "'")
                .replace("&amp;", "&")
        })
        .collect()
}

#[test]
fn generated_raw_html_and_fences_keep_source_inert() {
    let mermaid = "flowchart LR\nA[\"<script>alert(1)</script>\"] --> B\n";
    let rendered = markdown::render(
        &format!("```mermaid\n{mermaid}```\n\n```typescript\nconst value = 1;\n```"),
        &[],
        None,
        &Metadata::new(),
    );
    assert_eq!(
        rendered_code_sources(&rendered.html),
        [mermaid, "const value = 1;\n"]
    );
    assert!(
        rendered
            .html
            .contains("class=\"mermaid-diagram\" data-mermaid")
    );
    assert!(rendered.html.contains("class=\"language-mermaid\""));
    assert!(rendered.html.contains("class=\"language-typescript\""));
    assert!(
        regex::Regex::new(r#"<span class="[^"]*hljs-[^"]*">const</span>"#)
            .unwrap()
            .is_match(&rendered.html),
        "{}",
        rendered.html
    );
    let source = "<style>body { color: red }</style><button onclick=\"alert(1)\">Run</button><script>alert(2)</script>\n";
    let raw = markdown::render(source, &[], None, &Metadata::new());
    assert!(!raw.html.contains("data-html"));
    for (info, visual) in [("html", true), ("html source", false), ("HTML", true)] {
        let rendered = markdown::render(
            &format!("~~~{info}\n{source}~~~"),
            &[],
            None,
            &Metadata::new(),
        );
        assert_eq!(rendered_code_sources(&rendered.html), [source]);
        assert_eq!(rendered.html.contains("data-html"), visual);
        assert_eq!(rendered.html.contains("查看 HTML 源码"), visual);
        assert_eq!(rendered.html.contains("hljs-tag"), !visual);
        for unsafe_markup in ["<script", "<style", "<button onclick"] {
            assert!(!rendered.html.contains(unsafe_markup));
        }
    }
    let rendered = markdown::render(
        "~~~MERMAID\nsequenceDiagram\nA->>B: Hello\n~~~",
        &[],
        None,
        &Metadata::new(),
    );
    assert!(rendered.html.contains("data-mermaid"));
    assert_eq!(
        rendered_code_sources(&rendered.html),
        ["sequenceDiagram\nA->>B: Hello\n"]
    );
    let rendered = markdown::render("```text\nmermaid\n```", &[], None, &Metadata::new());
    assert!(!rendered.html.contains("data-mermaid"));
    for seed in 1..=96 {
        let payload =
            format!(r#"<script data-seed="{seed}" data-text="a&b">alert('中文😀');</script>"#);
        let escaped = format!(
            "&lt;script data-seed=&#34;{seed}&#34; data-text=&#34;a&amp;b&#34;&gt;alert(&#39;中文😀&#39;);&lt;/script&gt;"
        );
        let raw = markdown::render(&payload, &[], None, &Metadata::new());
        assert_eq!(raw.html.trim_end_matches('\n'), escaped);
        assert!(!raw.html.contains("<script"), "{}", raw.html);
        assert!(raw.headings.is_empty());
        for trailing_fence in ["", "~~~\n"] {
            let code = format!(
                "{payload}\n# Not an article heading\n$$\nx_i^2\n$$\n\\[\ny_i\n\\]\n**参考答案：**不能。\n[[ghost]]\n```\n{trailing_fence}"
            );
            let escaped_code = format!(
                "{escaped}\n# Not an article heading\n$$\nx_i^2\n$$\n\\[\ny_i\n\\]\n**参考答案：**不能。\n[[ghost]]\n```\n{trailing_fence}"
            );
            for marker in ['`', '~'] {
                for width in 4..=7 {
                    let fence = marker.to_string().repeat(width);
                    for info in ["text", "latex", "html source", "html", "mermaid"] {
                        let source = format!("{fence}{info}\n{code}{fence}\n");
                        let rendered = markdown::render(&source, &[], None, &Metadata::new());
                        assert_eq!(
                            rendered_code_sources(&rendered.html).as_slice(),
                            std::slice::from_ref(&code),
                            "{source}"
                        );
                        assert!(
                            rendered
                                .html
                                .contains(&format!("data-copy=\"{escaped_code}\"")),
                            "{}",
                            rendered.html
                        );
                        assert!(rendered.headings.is_empty(), "{source}");
                        assert!(markdown::wiki_targets(&source).is_empty(), "{source}");
                        assert!(!rendered.html.contains("data-tex="), "{source}");
                        assert_eq!(rendered.html.contains("data-html"), info == "html");
                        assert_eq!(rendered.html.contains("data-mermaid"), info == "mermaid");
                        assert_eq!(rendered.html.matches("<button ").count(), 1);
                        assert_eq!(rendered.html.matches("data-copy=").count(), 1);
                        assert!(
                            rendered
                                .html
                                .contains(r#"<button class="btn small" type="button" data-copy="#)
                        );
                        for tag in ["<script", "<style", "<iframe", "<strong", "<em>", "<a "] {
                            assert!(!rendered.html.contains(tag), "{info}: {}", rendered.html);
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn generated_math_delimiters_keep_tex_inert_and_code_and_currency_literal() {
    for (source, display) in [
        (r"均值 $\mu=\frac{1}{d}\sum_{i=1}^{d}x_i$。", false),
        (r"均值 \(\mu=\frac{1}{d}\sum_{i=1}^{d}x_i\)。", false),
        (r"$$\sqrt{x^2+\varepsilon}$$", true),
        (r"\[\sqrt{x^2+\varepsilon}\]", true),
        ("```math\n\\sqrt{x^2+\\varepsilon}\n```", true),
        ("$$\n\\begin{aligned}a&=b\\\\c&=d\\end{aligned}\n$$", true),
    ] {
        let rendered = markdown::render(source, &[], None, &Metadata::new());
        assert_eq!(rendered.html.matches("data-tex=").count(), 1, "{source}");
        assert_eq!(rendered.html.contains("data-math-display"), display);
        assert!(!rendered.html.contains("<script"));
    }
    for source in [
        "`$x_i$`",
        "```text\n$$x_i$$\n```",
        "```latex\nx_i\n```",
        "    $x_i$",
        r"Price \$5 and $10, then $20.",
        "$ unmatched",
        "```html\n<p>$x_i$</p>\n```",
        r"\\[x\]",
    ] {
        let rendered = markdown::render(source, &[], None, &Metadata::new());
        assert!(!rendered.html.contains("data-tex="), "{source}");
    }
    for seed in 1..=96 {
        let formula = format!(r#"x_{{{seed}}} + \text{{"<script>& 中文😀"}}"#);
        let escaped = format!("x_{{{seed}}} + \\text{{&#34;&lt;script&gt;&amp; 中文😀&#34;}}");
        for (open, close, display) in [
            ("$$\n", "\n$$\n", true),
            ("\\[\n", "\n\\]\n", true),
            ("$", "$", false),
            ("\\(", "\\)", false),
        ] {
            let source = format!("{open}{formula}{close}");
            let rendered = markdown::render(&source, &[], None, &Metadata::new());
            assert_eq!(rendered.html.matches("data-tex=").count(), 1, "{source}");
            assert!(
                rendered.html.contains(&format!("data-tex=\"{escaped}\"")),
                "{}",
                rendered.html
            );
            assert_eq!(rendered.html.contains("data-math-display"), display);
            assert!(!rendered.html.contains("<script"), "{}", rendered.html);
            assert!(rendered.headings.is_empty());
            assert!(rendered_code_sources(&rendered.html).is_empty());
        }
        for literal in [
            format!("$x_{seed}$ [[ghost]] **重点：**不能。"),
            format!("$x_{seed}$ \\(y_{seed}\\) $$z_{seed}$$ [[ghost]] **重点：**不能。"),
        ] {
            for marker in ["`", "``"] {
                let source = format!("{marker}{literal}{marker}");
                let rendered = markdown::render(&source, &[], None, &Metadata::new());
                assert_eq!(
                    rendered_code_sources(&rendered.html).as_slice(),
                    std::slice::from_ref(&literal)
                );
                assert!(!rendered.html.contains("data-tex="));
                assert!(!rendered.html.contains("<strong>"));
                assert!(markdown::wiki_targets(&source).is_empty());
            }
        }
        let currency = format!(r"Price \${seed} and ${}, then ${}.", seed + 1, seed + 2);
        let rendered = markdown::render(&currency, &[], None, &Metadata::new());
        assert_eq!(
            rendered.html,
            format!(
                "<p>Price ${seed} and ${}, then ${}.</p>\n",
                seed + 1,
                seed + 2
            ),
            "{currency}"
        );
    }
}

#[test]
fn generated_html_protection_uses_original_unicode_byte_offsets() {
    for content in ["İ", "K", "中文", "😀", "AİK中😀"] {
        for (open, close) in [("span", "span"), ("SPAN", "span"), ("sPaN", "SpAn")] {
            let raw = format!("Text <{open}>{content} [[hidden]]</{close}>[[visible]]");
            assert_eq!(markdown::wiki_targets(&raw), ["visible"], "{raw}");
            let rendered = markdown::render(&raw, &[], None, &Metadata::new());
            assert!(!rendered.html.contains("<span>"));
            assert!(!rendered.html.contains("<SPAN>"));
            assert!(rendered.html.contains("[[hidden]]"), "{}", rendered.html);
            assert!(rendered.html.contains("title=visible"), "{}", rendered.html);
            markdown::protected_source(&format!("<{open}>{content}</{close}>"));
        }
        let raw =
            format!("Text <a>{content} [[hidden1]]<b>[[hidden2]]</a>[[hidden3]]</b>[[visible]]");
        assert_eq!(markdown::wiki_targets(&raw), ["visible"], "{raw}");
    }
}

#[test]
fn generated_heading_ids_keep_first_available_suffix_with_collisions() {
    let source = "# 笔记\n\n## **原理**与 `buffer`\n\nSetext 标题\n---\n\n### 跳级细节\n\n## A\n\n## A\n\n## A-1\n\n## !!!\n\n## ???\n\n```md\n## 围栏里的标题\n```\n\n```html\n<h2>图块里的标题</h2>\n```\n";
    let rendered = markdown::render(source, &[], None, &Metadata::new());
    let expected = [
        ("笔记", "笔记", 1),
        ("原理与 buffer", "原理与-buffer", 2),
        ("Setext 标题", "setext-标题", 2),
        ("跳级细节", "跳级细节", 3),
        ("A", "a", 2),
        ("A", "a-1", 2),
        ("A-1", "a-1-1", 2),
        ("!!!", "section", 2),
        ("???", "section-1", 2),
    ];
    assert_eq!(rendered.headings.len(), expected.len());
    for (heading, (title, id, level)) in rendered.headings.iter().zip(expected) {
        assert_eq!(
            (heading.title.as_str(), heading.id.as_str(), heading.level),
            (title, id, level)
        );
        assert!(rendered.html.contains(&format!("id=\"{id}\"")));
    }
    let image = markdown::render("## ![示意**图**](image.png)", &[], None, &Metadata::new());
    assert_eq!(image.headings[0].title, "示意图");
    for seed in 0..100_u64 {
        let mut state = seed + 1;
        let titles: Vec<_> = (0..100)
            .map(|_| {
                state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
                match state % 7 {
                    0 => "Same-1",
                    1 => "Same-2",
                    2 => "Same-1-1",
                    3 => "!!!",
                    4 => "???",
                    _ => "Same",
                }
            })
            .collect();
        let body = titles
            .iter()
            .map(|s| format!("## {s}\n\n"))
            .collect::<String>();
        let rendered = markdown::render(&body, &[], None, &Metadata::new());
        let mut occupied = HashSet::new();
        for (title, heading) in titles.iter().zip(rendered.headings) {
            let base = markdown::heading_id(title);
            assert!(heading.id == base || heading.id.starts_with(&format!("{base}-")));
            if heading.id != base {
                let suffix: usize = heading.id[base.len() + 1..].parse().unwrap();
                assert!(occupied.contains(&base));
                assert!((1..suffix).all(|n| occupied.contains(&format!("{base}-{n}"))));
            }
            assert!(occupied.insert(heading.id.clone()));
            assert!(rendered.html.contains(&format!("id=\"{}\"", heading.id)));
        }
    }
}

#[test]
fn generated_link_and_math_edits_preserve_order_and_protected_text() {
    for seed in 0..100 {
        let raw = format!(
            "[[first-{seed}]] \\(x_{seed}\\) [[last-{seed}]]\n\n`[[code-{seed}]] \\(code\\)`\n\n```text\n[[fenced-{seed}]]\n```\n"
        );
        assert_eq!(
            markdown::wiki_targets(&raw),
            [format!("first-{seed}"), format!("last-{seed}")]
        );
        let rendered = markdown::render(&raw, &[], None, &Metadata::new());
        let first = rendered.html.find(&format!("title=first-{seed}")).unwrap();
        let math = rendered
            .html
            .find(&format!("data-tex=\"x_{seed}\""))
            .unwrap();
        let last = rendered.html.find(&format!("title=last-{seed}")).unwrap();
        assert!(first < math && math < last);
        assert!(rendered.html.contains(&format!("[[code-{seed}]]")));
        assert!(rendered.html.contains(&format!("[[fenced-{seed}]]")));
        let raw = format!("[[formula-{seed} \\(x\\)]]");
        assert_eq!(
            markdown::wiki_targets(&raw),
            [format!("formula-{seed} \\(x\\)")]
        );
        let rendered = markdown::render(&raw, &[], None, &Metadata::new());
        assert!(
            rendered
                .html
                .contains(&format!("title=formula-{seed}%20%5C(x%5C)"))
        );
        assert!(!rendered.html.contains("data-tex="));
    }
}

#[test]
fn generated_cjk_punctuation_emphasis_keeps_delimiter_boundaries() {
    let scripts = ["中", "あ", "ア", "한", "𠮷"];
    let punctuation = ["：", ":", "，", ",", "！", "!", "。", ".", ")", "」", "”"];
    for before in scripts {
        for after in scripts {
            for label_script in scripts {
                for punctuation in punctuation {
                    let label = format!("{label_script}答案{punctuation}");
                    for (marker, tag) in [("*", "em"), ("**", "strong")] {
                        for content in [label.clone(), format!("“{label}”")] {
                            let source = format!("{before}{marker}{content}{marker}{after}");
                            let rendered = markdown::render(&source, &[], None, &Metadata::new());
                            assert_eq!(
                                rendered.html,
                                format!("<p>{before}<{tag}>{content}</{tag}>{after}</p>\n"),
                                "{source}"
                            );
                            let escaped = source.replace('*', "\\*");
                            let rendered = markdown::render(&escaped, &[], None, &Metadata::new());
                            assert_eq!(rendered.html, format!("<p>{source}</p>\n"), "{escaped}");
                            for invalid in [
                                format!("{before}{marker} {content}{marker}{after}"),
                                format!("{before}{marker}{content} {marker}{after}"),
                                format!("{before}{marker}{content}{after}"),
                            ] {
                                let rendered =
                                    markdown::render(&invalid, &[], None, &Metadata::new());
                                assert!(
                                    !rendered.html.contains("<em>"),
                                    "{invalid}: {}",
                                    rendered.html
                                );
                                assert!(
                                    !rendered.html.contains("<strong>"),
                                    "{invalid}: {}",
                                    rendered.html
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    for (source, expected) in [
        ("**参考答案：**不能。", "<strong>参考答案：</strong>不能。"),
        ("这是**“重点”**内容。", "这是<strong>“重点”</strong>内容。"),
        ("**参考答案:**不能。", "<strong>参考答案:</strong>不能。"),
        ("这是*“重点”*内容。", "这是<em>“重点”</em>内容。"),
        (
            "***参考答案：***不能。",
            "<em><strong>参考答案：</strong></em>不能。",
        ),
        (
            "**说明：**支持 **结论：**正确。",
            "<strong>说明：</strong>支持 <strong>结论：</strong>正确。",
        ),
        ("**答案：**𠮷", "<strong>答案：</strong>𠮷"),
        ("**答え：**できる", "<strong>答え：</strong>できる"),
        ("**정답：**가능", "<strong>정답：</strong>가능"),
        (
            "`**参考答案：**不能。`",
            "<code>**参考答案：**不能。</code>",
        ),
        (r"\*\*参考答案：\*\*不能。", "**参考答案：**不能。"),
        ("**参考答案：**", "<strong>参考答案：</strong>"),
    ] {
        let rendered = markdown::render(source, &[], None, &Metadata::new());
        assert_eq!(rendered.html, format!("<p>{expected}</p>\n"), "{source}");
    }
    let fenced = markdown::render(
        "```text\n**参考答案：**不能。\n```",
        &[],
        None,
        &Metadata::new(),
    );
    assert!(
        fenced
            .html
            .contains("<code class=\"language-text\">**参考答案：**不能。")
    );
    for source in [
        "**hello:**world",
        "** 参考答案：**不能。",
        "**参考答案： **不能。",
        "**参考答案：不能。",
        "__参考答案：__不能。",
    ] {
        let rendered = markdown::render(source, &[], None, &Metadata::new());
        assert!(
            !rendered.html.contains("<strong>"),
            "{source}: {}",
            rendered.html
        );
    }
    for (source, expected) in [
        ("word**“重点”**中", "<p>word**“重点”**中</p>\n"),
        ("中**“重点”**word", "<p>中**“重点”**word</p>\n"),
        ("中**中答案：\\**中", "<p>中**中答案：**中</p>\n"),
        (
            "* list **答案：**中",
            "<ul>\n<li>list <strong>答案：</strong>中</li>\n</ul>\n",
        ),
    ] {
        let rendered = markdown::render(source, &[], None, &Metadata::new());
        assert_eq!(rendered.html, expected, "{source}");
    }
}

#[test]
fn generated_cjk_emphasis_keeps_link_targets_titles_and_references_literal() {
    for (marker, emphasized) in [
        ("*", "中<em>答案：</em>文"),
        ("**", "中<strong>答案：</strong>文"),
        ("***", "中<em><strong>答案：</strong></em>文"),
    ] {
        let literal = format!("中{marker}答案：{marker}文");
        for suffix in ["中", "あ", "ア", "한", "𠮷"] {
            let target = format!("https://example.com/{marker}答案：{marker}{suffix}");
            let link = format!("<p><a href=\"{target}\">x</a></p>\n");
            for newline in ["\n", "\r\n"] {
                for (source, expected) in [
                    (format!("[x]({target})"), link.clone()),
                    (format!("[x](<{target}>)"), link.clone()),
                    (
                        format!("<{target}>"),
                        format!("<p><a href=\"{target}\">{target}</a></p>\n"),
                    ),
                    (
                        format!("[{literal}]({target})"),
                        format!("<p><a href=\"{target}\">{emphasized}</a></p>\n"),
                    ),
                    (
                        format!("![{literal}]({target}.png \"{literal}\")"),
                        format!(
                            "<p><img src=\"{target}.png\" alt=\"中答案：文\" title=\"{literal}\"></p>\n"
                        ),
                    ),
                    (
                        format!("[![x]({target}.png \"{literal}\")]({target})"),
                        format!(
                            "<p><a href=\"{target}\"><img src=\"{target}.png\" alt=\"x\" title=\"{literal}\"></a></p>\n"
                        ),
                    ),
                    (
                        format!("[x]({target} \"{literal}\")"),
                        format!("<p><a href=\"{target}\" title=\"{literal}\">x</a></p>\n"),
                    ),
                    (
                        format!("[x]({target} '{literal}')"),
                        format!("<p><a href=\"{target}\" title=\"{literal}\">x</a></p>\n"),
                    ),
                    (
                        format!("[x]({target} ({literal}))"),
                        format!("<p><a href=\"{target}\" title=\"{literal}\">x</a></p>\n"),
                    ),
                    (
                        format!(
                            "[x][{literal}]{newline}{newline}[{literal}]: {target} \"{literal}\"{newline}"
                        ),
                        format!("<p><a href=\"{target}\" title=\"{literal}\">x</a></p>\n"),
                    ),
                    (
                        format!(
                            "[{literal}][ref]{newline}{newline}[ref]: {target}{newline}  \"{literal}\"{newline}"
                        ),
                        format!(
                            "<p><a href=\"{target}\" title=\"{literal}\">{emphasized}</a></p>\n"
                        ),
                    ),
                    (
                        format!("[{literal}][]{newline}{newline}[{literal}]: {target}{newline}"),
                        format!("<p><a href=\"{target}\">{literal}</a></p>\n"),
                    ),
                    (
                        format!("[{literal}]{newline}{newline}[{literal}]: {target}{newline}"),
                        format!("<p><a href=\"{target}\">{literal}</a></p>\n"),
                    ),
                    (
                        format!(
                            "[unused]: {target} \"{literal}\"{newline}{newline}Plain.{newline}"
                        ),
                        "<p>Plain.</p>\n".into(),
                    ),
                    (
                        format!("[x]({target}){newline}{newline}{literal}"),
                        format!("{link}<p>{emphasized}</p>\n"),
                    ),
                ] {
                    let rendered = markdown::render(&source, &[], None, &Metadata::new());
                    assert_eq!(rendered.html, expected, "{source}");
                }
                let source = format!(
                    "| First | Second |{newline}| --- | --- |{newline}| [x](https://example.com|{literal}) |"
                );
                let rendered = markdown::render(&source, &[], None, &Metadata::new());
                assert!(!rendered.html.contains("<a "), "{source}");
                assert!(
                    rendered.html.contains(emphasized),
                    "{source}: {}",
                    rendered.html
                );
            }
        }
    }
}

#[test]
fn generated_cjk_emphasis_keeps_code_math_and_html_protected() {
    for word in ["内容", "İ", "😀", "x<y", "a&b"] {
        for marker in ["*", "**", "***"] {
            let emphasis = format!("中{marker}（{word}）{marker}文");
            let rendered = markdown::render(&emphasis, &[], None, &Metadata::new());
            assert_eq!(rendered.html.contains("<em>"), marker.len() != 2);
            assert_eq!(rendered.html.contains("<strong>"), marker.len() != 1);
            for raw in [
                format!("`{emphasis}`"),
                format!("```text\n{emphasis}\n```"),
                format!("<span>{emphasis}</span>"),
                format!("${emphasis}$"),
                emphasis.replace('*', "\\*"),
                format!("中<strong>（{word}）</strong>文"),
            ] {
                let rendered = markdown::render(&raw, &[], None, &Metadata::new());
                for tag in ["<strong>", "<em>", "<span>"] {
                    assert!(!rendered.html.contains(tag), "{raw}: {}", rendered.html);
                }
            }
        }
        let raw = format!("中\\**（{word}）**文");
        let rendered = markdown::render(&raw, &[], None, &Metadata::new());
        assert!(
            !rendered.html.contains("<strong>"),
            "{raw}: {}",
            rendered.html
        );
    }
}
