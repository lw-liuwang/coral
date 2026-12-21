#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{
    content::{Metadata, resource_uri},
    search::tokens,
    vault::Registry,
    views::highlight,
};
use serde_json::json;
use std::{collections::BTreeSet, fs};

fn search_uris(registry: &Registry, query: &str) -> BTreeSet<String> {
    let result = registry.search(query, "default", 100, 0).unwrap();
    let documents = result["results"].as_array().unwrap();
    assert_eq!(result["total"], documents.len(), "{query}");
    let uris = documents
        .iter()
        .map(|document| document["uri"].as_str().unwrap().to_owned())
        .collect::<BTreeSet<_>>();
    assert_eq!(uris.len(), documents.len(), "{query}");
    uris
}

#[test]
fn generated_unicode_snippets_are_bounded_raw_substrings_with_correct_lines() {
    let lengths = [0, 1, 79, 80, 81, 279, 280, 281, 359, 360, 361, 1024];
    let characters = ['中', '😀', 'e', '\u{301}', '\n', '背', '景', ' '];
    for seed in 0..128 {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let query = format!("needle{seed}");
        let prefix: String = (0..lengths[seed % lengths.len()])
            .map(|index| characters[(index + seed) % characters.len()])
            .collect();
        let suffix: String = (0..lengths[(seed / lengths.len() + seed) % lengths.len()])
            .map(|index| characters[(index + seed + 1) % characters.len()])
            .collect();
        let raw = format!("---\ntitle: Generated\n---\n{prefix} {query} {suffix}\n");
        fs::write(vault.root.join("generated.md"), &raw).unwrap();

        let result = registry.search(&query, "default", 100, 0).unwrap();
        assert_eq!(
            result["results"].as_array().unwrap().len(),
            1,
            "seed={seed}"
        );
        let item = &result["results"][0];
        let snippet = item["snippet"].as_str().unwrap();
        let offset = raw
            .find(snippet)
            .expect("snippet must come from the raw document");
        assert!(snippet.chars().count() <= 360, "seed={seed}");
        assert!(snippet.contains(&query), "seed={seed}");
        assert_eq!(
            item["start_line"].as_u64().unwrap() as usize,
            raw[..offset].matches('\n').count() + 1,
            "seed={seed}"
        );
    }
}

#[test]
fn generated_conjunctions_ignore_order_repetition_case_and_whitespace() {
    for padding in [0, 1, 17, 127] {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        for (index, body) in [
            "alpha beta café 中文",
            "alpha gamma",
            "beta café",
            "gamma 中文",
        ]
        .iter()
        .enumerate()
        {
            fs::write(
                vault.root.join(format!("note-{index}.md")),
                format!("{body}\n{}", "background ".repeat(padding)),
            )
            .unwrap();
        }
        for (left, right, indices) in [
            ("alpha", "beta", &[0][..]),
            ("alpha", "cafe", &[0][..]),
            ("beta", "cafe", &[0, 2][..]),
            ("gamma", "中文", &[3][..]),
        ] {
            let expected = indices
                .iter()
                .map(|index| resource_uri("default", &format!("note-{index}.md")))
                .collect::<BTreeSet<_>>();
            let left_matches = search_uris(&registry, left);
            let right_matches = search_uris(&registry, right);
            for query in [
                format!("{left} {right}"),
                format!("{right} {left}"),
                format!("{left} {right} {left}"),
                format!("\t{}  \n{}\t", left.to_uppercase(), right.to_uppercase()),
                format!("\u{2003}{left}\u{a0}{right}\u{2003}"),
            ] {
                let found = search_uris(&registry, &query);
                assert_eq!(found, expected, "padding {padding}, {query:?}");
                assert!(found.is_subset(&left_matches), "{query:?}");
                assert!(found.is_subset(&right_matches), "{query:?}");
            }
        }
        let expected = [0, 2]
            .map(|index| resource_uri("default", &format!("note-{index}.md")))
            .into_iter()
            .collect::<BTreeSet<_>>();
        for query in ["cafe", "CAFE", "Café", "CAFÉ", "Cafe\u{301}"] {
            assert_eq!(search_uris(&registry, query), expected, "{query}");
        }
    }
}

#[test]
fn generated_query_phrases_keep_historical_token_and_literal_operator_rules() {
    let cases = [
        (
            "数据库位于开头，经过一段文字以后才讲优化。",
            "数据库 优化",
            true,
        ),
        (
            "数据库位于开头，经过一段文字以后才讲优化。",
            "数据库优化",
            false,
        ),
        ("数**据**库支持索引。", "数据库", true),
        ("数abc据库支持索引。", "数据库", false),
        ("Layer,\n**Norm** handles Café.", "layer-norm cafe", true),
        ("o\u{323}\u{302} Café", "o cafe", true),
        ("ſample", "sample", true),
        ("ǣ", "æ", false),
        ("ộ", "o", false),
        ("Αθήνα", "Αθηνα", false),
        ("ガ", "カ", false),
        ("गोदाम", "गदाम", false),
        ("Layer Norm.", "title:(\"norm\") OR *", false),
        ("Layer Norm.", "\"", false),
        ("Only layer appears here.", "layer norm", false),
        ("Layer unrelated Norm.", "layer-norm", false),
        ("Layer unrelated Norm.", "layer norm", true),
        ("Layer OR Norm.", "Layer OR Norm", true),
        ("Layer Norm.", "Layer OR Norm", false),
        ("Database", "data", false),
        ("a\"b", "a\"b", true),
    ];
    for newline in ["\n", "\r\n"] {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let uri = resource_uri("default", "record.md");
        for (index, (body, query, expected)) in cases.iter().enumerate() {
            let source =
                format!("\u{feff}---\ntitle: Record\n---\n{body}\n").replace('\n', newline);
            fs::write(vault.root.join("record.md"), &source).unwrap();
            let found = search_uris(&registry, query);
            let expected = if *expected {
                BTreeSet::from([uri.clone()])
            } else {
                BTreeSet::new()
            };
            assert_eq!(found, expected, "case {index}, {query:?}, {newline:?}");
            assert_eq!(
                fs::read(vault.root.join("record.md")).unwrap(),
                source.as_bytes()
            );
        }
    }
}

#[test]
fn generated_exact_titles_and_filenames_outrank_paths_and_body_repetition_on_every_page() {
    for extension in ["md", "MARKDOWN"] {
        for repeats in [1, 1000] {
            let (_directory, registry) = fixture();
            let root = registry.vault("default").unwrap().root;
            let fixtures = [
                ("a-title.md".to_owned(), "LAYER  NORM", String::new()),
                (
                    format!("docs/Layer Norm.{extension}"),
                    "Other",
                    String::new(),
                ),
                (
                    format!("course/Layer/Norm.{extension}"),
                    "Normalization",
                    String::new(),
                ),
                (
                    "repeated.md".to_owned(),
                    "Body reference",
                    "Layer Norm ".repeat(repeats),
                ),
                (
                    "split.md".to_owned(),
                    "Layer",
                    "Norm is explained here.".to_owned(),
                ),
            ];
            for (path, title, body) in &fixtures {
                fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
                fs::write(root.join(path), format!("---\ntitle: {title}\n---\n{body}")).unwrap();
            }
            fs::write(root.join("partial.md"), "Only Layer is present.").unwrap();
            let expected = fixtures
                .iter()
                .map(|(path, _, _)| resource_uri("default", path))
                .collect::<Vec<_>>();
            for query in ["Layer Norm", " layer\t NORM ", "LAYER\nNorm"] {
                let result = registry.search(query, "default", 100, 0).unwrap();
                let uris = |value: &serde_json::Value| {
                    value["results"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|item| item["uri"].as_str().unwrap().to_owned())
                        .collect::<Vec<_>>()
                };
                assert_eq!(
                    uris(&result),
                    expected,
                    "{query:?}, repeats {repeats}, {extension}"
                );
                for limit in 1..=expected.len() {
                    let mut cursor = 0;
                    let mut pages = vec![];
                    loop {
                        let page = registry.search(query, "default", limit, cursor).unwrap();
                        assert_eq!(page["total"], expected.len());
                        pages.extend(uris(&page));
                        if page["next_cursor"].is_null() {
                            break;
                        }
                        let next = page["next_cursor"].as_u64().unwrap() as usize;
                        assert!(next > cursor && next < expected.len());
                        cursor = next;
                    }
                    assert_eq!(pages, expected, "limit {limit}, {query:?}");
                }
            }
            let filename = format!("Layer Norm.{extension}");
            let result = registry.search(&filename, "default", 100, 0).unwrap();
            assert_eq!(result["results"][0]["uri"], expected[1]);
            fs::create_dir_all(root.join("cs336")).unwrap();
            fs::write(
                root.join("cs336/reference.md"),
                "---\ntitle: Layer Normalization\n---\n",
            )
            .unwrap();
            fs::write(root.join("body.md"), "cs336 Layer ".repeat(1000)).unwrap();
            let result = registry.search("cs336 Layer", "default", 100, 0).unwrap();
            assert_eq!(result["total"], 2);
            assert_eq!(
                result["results"][0]["uri"],
                resource_uri("default", "cs336/reference.md")
            );
        }
    }
}

#[test]
fn generated_highlights_keep_token_boundaries_coverage_and_escaped_source() {
    let text = "数**据**库，Layer,\n**Norm** Café";
    let expected = "<mark>数**据**库</mark>，<mark>Layer,\n**Norm</mark>** <mark>Café</mark>";
    for repeats in [1, 2, 5] {
        let query = "数据库 layer-norm norm cafe ".repeat(repeats);
        assert_eq!(highlight(text, &query), expected);
        let untrusted = format!("<img src=\"x\"> & '{text}'");
        assert_eq!(
            highlight(&untrusted, &query),
            format!("&lt;img src=&#34;x&#34;&gt; &amp; &#39;{expected}&#39;")
        );
        let overlap = highlight(
            "alpha beta gamma",
            &"alpha-beta beta-gamma ".repeat(repeats),
        );
        assert_eq!(
            overlap.replace("</mark><mark>", ""),
            "<mark>alpha beta gamma</mark>"
        );
    }
    assert_eq!(highlight("Database", "data"), "Database");
}

#[test]
fn generated_snippets_keep_deep_and_nearby_groups_and_original_frontmatter_lines() {
    for newline in ["\n", "\r\n"] {
        for bom in ["", "\u{feff}"] {
            let (_directory, registry) = fixture();
            let root = registry.vault("default").unwrap().root;
            for depth in [1, 80, 100] {
                let body = format!(
                    "# Intro\n{}## Details\n数**据**库的优化\nLayer,\n**Norm**\nLast line.\n",
                    "Unrelated background text.\n".repeat(depth)
                );
                let raw =
                    format!("{bom}---\ntitle: Search example\n---\n{body}").replace('\n', newline);
                fs::write(root.join("deep.md"), &raw).unwrap();
                let result = registry
                    .search("数据库 Layer Norm", "default", 100, 0)
                    .unwrap();
                assert_eq!(result["total"], 1);
                let snippet = result["results"][0]["snippet"].as_str().unwrap();
                assert!(snippet.contains("数**据**库"));
                assert!(snippet.contains(&format!("Layer,{newline}**Norm**")));
                let start = raw.find(snippet).unwrap();
                assert_eq!(
                    result["results"][0]["start_line"],
                    raw[..start].matches('\n').count() + 1
                );
                if depth >= 80 {
                    assert!(result["results"][0]["start_line"].as_u64().unwrap() > 50);
                }
            }
            let body = format!(
                "database ISOLATED\n{}database indexing and optimization are related.",
                "background\n".repeat(100)
            )
            .replace('\n', newline);
            fs::write(root.join("nearby.md"), &body).unwrap();
            let result = registry
                .search("database optimization", "default", 100, 0)
                .unwrap();
            assert_eq!(result["total"], 1);
            let snippet = result["results"][0]["snippet"].as_str().unwrap();
            assert!(snippet.contains("database indexing and optimization"));
            assert!(!snippet.contains("ISOLATED"));
            for (name, body, query) in [("first", "first", "first"), ("empty", "", "empty")] {
                let raw = format!("{bom}---\ntitle: {name}\n---\n{body}").replace('\n', newline);
                fs::write(root.join(format!("{name}.md")), &raw).unwrap();
                let result = registry.search(query, "default", 100, 0).unwrap();
                let item = result["results"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item["uri"] == resource_uri("default", &format!("{name}.md")))
                    .unwrap();
                assert_eq!(item["snippet"], body);
                assert_eq!(item["start_line"], 4);
            }
        }
    }
}

#[test]
fn generated_language_search_indexes_only_the_primary_and_pages_logical_notes() {
    for name in ["one", "共享 名称", "emoji😀"] {
        let (_directory, registry) = fixture();
        let source = registry
            .create(
                "default",
                "共享关键词",
                "# 共享关键词\n\n共同 needle.",
                Metadata::new(),
                name,
                "",
            )
            .unwrap();
        let english = registry.create_language(&source.uri, "en", "---\ntitle: English exact title\n---\n# English\n\nneedle and English-only phrase.", &source.version, "zh", "").unwrap();
        let other = registry
            .create(
                "default",
                "Other needle",
                "needle",
                Metadata::new(),
                "two",
                "",
            )
            .unwrap();
        for query in ["needle", "NEEDLE", " needle "] {
            let first = registry.search(query, "default", 1, 0).unwrap();
            let second = registry.search(query, "default", 1, 1).unwrap();
            assert_eq!(first["total"], 2);
            assert_eq!(second["total"], 2);
            assert_eq!(first["next_cursor"], 1);
            assert_eq!(second["next_cursor"], json!(null));
            let uris = [
                first["results"][0]["note_uri"].as_str().unwrap(),
                second["results"][0]["note_uri"].as_str().unwrap(),
            ]
            .into_iter()
            .collect::<BTreeSet<_>>();
            assert_eq!(
                uris,
                BTreeSet::from([source.uri.as_str(), other.uri.as_str()])
            );
        }
        for query in ["English exact title", "English-only phrase"] {
            assert!(search_uris(&registry, query).is_empty());
        }
        let result = registry.search("共享关键词", "default", 100, 0).unwrap();
        assert_eq!(result["total"], 1);
        assert_eq!(result["results"][0]["uri"], source.uri);
        assert_eq!(result["results"][0]["note_uri"], source.uri);
        let versions = result["results"][0]["language_versions"]
            .as_array()
            .unwrap();
        assert_eq!(
            versions
                .iter()
                .find(|item| item["language"] == "en")
                .unwrap()["uri"],
            english.uri
        );
    }
}

#[test]
fn generated_search_tokens_preserve_normalized_values_and_source_byte_offsets() {
    for (text, expected) in [
        ("Coral_123", vec![("coral", 0, 5), ("123", 6, 9)]),
        ("Café", vec![("cafe", 0, 5)]),
        ("Cafe\u{301}!", vec![("cafe", 0, 6)]),
        ("\u{301}A\u{301}", vec![("a", 2, 5)]),
        ("ſtraße", vec![("straße", 0, 8)]),
        ("ΑΒΓ", vec![("αβγ", 0, 6)]),
        ("ﬀ", vec![("ﬀ", 0, 3)]),
        ("\u{e000}tag", vec![("\u{e000}tag", 0, 6)]),
        (
            "中文，ＡＢ",
            vec![
                ("中", 0, 3),
                ("文", 3, 6),
                ("，", 6, 9),
                ("ａ", 9, 12),
                ("ｂ", 12, 15),
            ],
        ),
        ("a😀B", vec![("a", 0, 1), ("b", 5, 6)]),
    ] {
        for prefix in ["", "!", "😀\n", "\u{301}\u{301}"] {
            let source = format!("{prefix}{text}");
            let actual = tokens(&source);
            let actual = actual
                .iter()
                .map(|token| (token.value.as_str(), token.start, token.end))
                .collect::<Vec<_>>();
            let expected = expected
                .iter()
                .map(|(value, start, end)| (*value, prefix.len() + start, prefix.len() + end))
                .collect::<Vec<_>>();
            assert_eq!(actual, expected, "{source:?}");
            for (_, start, end) in actual {
                assert!(source.get(start..end).is_some(), "{source:?}");
            }
        }
    }
}

#[test]
fn generated_long_tokens_remain_whole_and_leave_following_text_searchable() {
    for repeats in [1, 16, 1024, 65536] {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let word = "Ab12".repeat(repeats);
        let body = format!("{word}\n\nSearchable conclusion");
        fs::write(vault.root.join("payload.md"), &body).unwrap();
        let indexed = tokens(&body);
        assert_eq!(indexed.len(), 3);
        assert_eq!(indexed[0].value, "ab12".repeat(repeats));
        assert_eq!(indexed[0].start, 0);
        assert_eq!(indexed[0].end, word.len());
        let result = registry.search("conclusion", "default", 20, 0).unwrap();
        assert_eq!(result["total"], 1);
        assert_eq!(
            result["results"][0]["uri"],
            resource_uri("default", "payload.md")
        );
        assert!(
            result["results"][0]["snippet"]
                .as_str()
                .unwrap()
                .contains("Searchable conclusion")
        );
        assert_eq!(result["results"][0]["start_line"], 1);
        assert_eq!(
            search_uris(&registry, "Ab12").len(),
            usize::from(repeats == 1)
        );
    }
}
