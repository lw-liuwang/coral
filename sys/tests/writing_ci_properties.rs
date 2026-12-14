use coral::{
    config::Config,
    content::{Metadata, digest},
    document_ci, mcp,
    vault::Registry,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

const CHECKS: [&str; 5] = [
    "scope_and_counting",
    "vocabulary_and_meaning",
    "grammar_and_voice",
    "instructions_and_conditions",
    "clarity_and_consistency",
];
type ExpectedFinding = (&'static str, usize, usize);

fn review(content: &str, inapplicable: u8) -> Value {
    let checks = CHECKS
        .into_iter()
        .enumerate()
        .map(|(index, name)| {
            let status = if inapplicable & (1 << index) == 0 {
                "pass"
            } else {
                "not_applicable"
            };
            (
                name.into(),
                json!({"status":status,"reason":"The fixture defines the source, scope, and expected text."}),
            )
        })
        .collect::<serde_json::Map<_, _>>();
    json!({"content_sha256":digest(content.as_bytes()),"checks":checks})
}

fn assert_review_result(content: &str, submitted: Option<&Value>, status: &str, semantic: &str) {
    let report = document_ci::check(content, "", submitted).unwrap();
    assert_eq!(report["status"], status, "{report}");
    assert_eq!(report["semantic_review"], semantic, "{report}");
    assert_eq!(report["required_checks"], json!(CHECKS));
    assert_eq!(report["findings"], json!([]));
    assert_eq!(
        report["review_issues"].as_array().unwrap().is_empty(),
        status == "passed",
        "{report}"
    );
    if let Some(submitted) = submitted {
        assert_eq!(&report["agent_review"], submitted);
    }
}

fn assert_source_locations(content: &str, report: &Value) {
    let lines = content.split('\n').collect::<Vec<_>>();
    for field in ["findings", "sentence_metrics"] {
        for item in report[field].as_array().unwrap() {
            let line = usize::try_from(item["line"].as_u64().unwrap()).unwrap();
            let column = usize::try_from(item["column"].as_u64().unwrap()).unwrap();
            assert!((1..=lines.len()).contains(&line), "{item}: {content:?}");
            assert!(
                (1..=lines[line - 1].chars().count() + 1).contains(&column),
                "{item}: {content:?}"
            );
        }
    }
}

#[test]
fn generated_reviews_require_current_content_and_every_named_check() {
    for content in [
        "Read the source. Retain its version.",
        "保留原文中的 20 ms 限制。",
        "\u{feff}---\r\ntitle: Source\r\n---\r\n\r\nRead the source.\r\n",
    ] {
        assert_review_result(content, None, "incomplete", "pending");
        for inapplicable in 0..32 {
            assert_review_result(
                content,
                Some(&review(content, inapplicable)),
                "passed",
                "completed",
            );
        }
        for name in CHECKS {
            for (check, status) in [
                (
                    json!({"status":"fail","reason":"The source contradicts this claim."}),
                    "failed",
                ),
                (
                    json!({"status":"blocked","reason":"The required source is absent."}),
                    "incomplete",
                ),
                (json!({"status":"pass","reason":""}), "incomplete"),
                (json!({"status":"pass","reason":" \n "}), "incomplete"),
                (
                    json!({"status":"not_applicable","reason":"\u{a0}\t"}),
                    "incomplete",
                ),
            ] {
                let mut submitted = review(content, 0);
                submitted["checks"][name] = check;
                assert_review_result(content, Some(&submitted), status, "incomplete");
            }
            for replacement in [None, Some("unknown_check")] {
                let mut submitted = review(content, 0);
                let checks = submitted["checks"].as_object_mut().unwrap();
                let removed = checks.remove(name).unwrap();
                if let Some(replacement) = replacement {
                    checks.insert(replacement.into(), removed);
                }
                assert_review_result(content, Some(&submitted), "incomplete", "incomplete");
            }
        }
        let mut stale = review(content, 0);
        stale["content_sha256"] = digest(b"Different content.").into();
        assert_review_result(content, Some(&stale), "incomplete", "incomplete");
        let mut extra = review(content, 0);
        extra["checks"]["unknown_check"] =
            json!({"status":"pass","reason":"This is an extra check."});
        assert_review_result(content, Some(&extra), "incomplete", "incomplete");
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

#[test]
fn generated_mcp_write_reviews_reject_without_side_effects_then_save_corrected_content() {
    let bad = "Don't change the source; retain its version.";
    for (content, content_hash) in [
        (
            "Read the source. Retain its version.",
            "1b702e3e490dcf0f49243f6ae3a786a1a43b0275ec6e0b53b7d0835433d064bd",
        ),
        (
            "保留原文中的条件和数字。",
            "31bbddbf9dd04979ef72279e12cc3f0894ebda84fdf8b096228ce75d7096d003",
        ),
    ] {
        for tool in [
            "create_document",
            "update_document",
            "create_language_version",
        ] {
            let mut rejections = vec![
                (content, Some(review("Different content.", 0)), "incomplete"),
                (bad, Some(review(bad, 0)), "failed"),
            ];
            for check in CHECKS {
                for (status, expected) in [("fail", "failed"), ("blocked", "incomplete")] {
                    let mut submitted = review(content, 0);
                    submitted["checks"][check]["status"] = status.into();
                    rejections.push((content, Some(submitted), expected));
                }
            }
            if tool == "create_language_version" {
                rejections.push((content, None, "incomplete"));
            }
            for (submitted_content, submitted_review, expected_status) in rejections {
                let directory = tempfile::tempdir().unwrap();
                let registry = Registry::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let source = registry
                    .create(
                        "default",
                        "Source",
                        "保留原文与版本。",
                        Metadata::new(),
                        "source",
                        "",
                    )
                    .unwrap();
                let partner = (tool == "update_document").then(|| {
                    registry
                        .create_language(
                            &source.uri,
                            "en",
                            "Retain this language version.",
                            &source.version,
                            "zh",
                            "Source",
                        )
                        .unwrap()
                });
                let source = registry.document(&source.uri).unwrap();
                let mut arguments = match tool {
                    "create_document" => {
                        json!({"vault_id":"default","title":"Reviewed","filename":"reviewed","directory":"pending"})
                    }
                    "update_document" => json!({"uri":source.uri,"version":source.version}),
                    _ => {
                        json!({"uri":source.uri,"version":source.version,"language":"en","source_language":"zh","title":"Reviewed"})
                    }
                };
                arguments["content"] = submitted_content.into();
                if let Some(submitted_review) = submitted_review {
                    arguments["ci_review"] = submitted_review;
                }
                let before = data_tree(directory.path());
                let rejected = mcp::call(&registry, tool, &arguments);
                assert_eq!(rejected["isError"], true, "{tool}: {rejected}");
                assert_eq!(rejected["structuredContent"]["saved"], false, "{rejected}");
                assert_eq!(
                    rejected["structuredContent"]["ci"]["status"], expected_status,
                    "{tool}: {rejected}"
                );
                assert_eq!(data_tree(directory.path()), before, "{tool}: {rejected}");

                arguments["content"] = content.into();
                arguments["ci_review"] = review(content, 0);
                let accepted = mcp::call(&registry, tool, &arguments);
                assert_ne!(accepted["isError"], true, "{tool}: {accepted}");
                let saved = &accepted["structuredContent"];
                assert_eq!(saved["saved"], true, "{accepted}");
                assert_eq!(saved["ci"]["status"], "passed", "{accepted}");
                assert_eq!(saved["ci"]["content_sha256"], content_hash);
                let document = registry.document(saved["uri"].as_str().unwrap()).unwrap();
                assert_eq!(document.body.as_ref(), content);
                assert_eq!(saved["version"], document.version);
                let vault = registry.vault("default").unwrap();
                let stored = fs::read(vault.root.join(&document.relative)).unwrap();
                assert!(stored.ends_with(content.as_bytes()));
                assert!(!String::from_utf8(stored).unwrap().contains("ci_review"));

                let family = registry.family(&source.uri).unwrap();
                assert!(family.issue.is_empty());
                let current_source = registry.document(&source.uri).unwrap();
                match tool {
                    "create_document" => {
                        assert_eq!(family.versions.len(), 1);
                        assert_eq!(current_source.raw, source.raw);
                        assert_eq!(document.uri, "coral://vault/default/pending/reviewed.md");
                    }
                    "update_document" => {
                        let partner = partner.as_ref().unwrap();
                        assert_eq!(family.versions.len(), 2);
                        assert_eq!(document.uri, source.uri);
                        assert_ne!(document.version, source.version);
                        assert_eq!(
                            document.metadata["coral_note_id"],
                            source.metadata["coral_note_id"]
                        );
                        assert_eq!(registry.document(&partner.uri).unwrap().raw, partner.raw);
                    }
                    _ => {
                        assert_eq!(family.versions.len(), 2);
                        assert_eq!(current_source.body, source.body);
                        assert_ne!(current_source.version, source.version);
                        assert_eq!(document.uri, "coral://vault/default/source.en.md");
                        assert_eq!(current_source.language(), "zh");
                        assert_eq!(document.language(), "en");
                        assert_eq!(
                            current_source.metadata["coral_note_id"],
                            document.metadata["coral_note_id"]
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn generated_markdown_scopes_keep_findings_in_the_source() {
    let cases: &[(&str, &[ExpectedFinding])] = &[
        ("Don't;", &[("STE-4.2", 1, 1), ("STE-8.1", 1, 6)]),
        ("- Don't;", &[("STE-4.2", 1, 3), ("STE-8.1", 1, 8)]),
        ("> Don't;", &[("STE-4.2", 1, 3), ("STE-8.1", 1, 8)]),
        (
            "| Action |\n| --- |\n| Don't; |",
            &[("STE-4.2", 3, 3), ("STE-8.1", 3, 8)],
        ),
        ("[Don't;](note.md)", &[("STE-4.2", 1, 2), ("STE-8.1", 1, 7)]),
        ("中文。 Don't;", &[("STE-4.2", 1, 5), ("STE-8.1", 1, 10)]),
        ("# Don't;", &[]),
        ("![Don't;](image.png)", &[]),
        ("[Read](https://example.com/don't;change)", &[]),
        ("`Don't;`", &[]),
        ("- > `code\n  text` and a [link](note.md).", &[]),
        ("Read this file.\u{a0}Retain its version.", &[]),
        ("\"Don't;\"", &[]),
        ("```text\nDon't;\n```", &[]),
        ("~~~text\nDon't;\n~~~", &[]),
        ("<!-- Don't; -->", &[]),
        ("```text\nDon't;", &[("INPUT.MARKUP", 1, 1)]),
        ("<!-- Don't;", &[("INPUT.MARKUP", 1, 1)]),
        ("<!-- ste:mode invalid -->", &[("INPUT.DIRECTIVE", 1, 1)]),
    ];
    for (body, findings) in cases {
        for frontmatter in [false, true] {
            for bom in [false, true] {
                for ending in ["\n", "\r\n"] {
                    let prefix = if frontmatter {
                        "---\ntitle: \"Don't;\"\n---\n\n"
                    } else {
                        ""
                    };
                    let source = format!("{prefix}{body}").replace('\n', ending);
                    let content = format!("{}{source}", if bom { "\u{feff}" } else { "" });
                    let mut expected = findings
                        .iter()
                        .map(|&(rule, line, column)| {
                            (
                                rule,
                                line + if frontmatter { 4 } else { 0 },
                                column + usize::from(bom && !frontmatter && line == 1),
                            )
                        })
                        .collect::<Vec<_>>();
                    expected.sort_unstable();
                    let report =
                        document_ci::check(&content, "", Some(&review(&content, 0))).unwrap();
                    let mut actual = report["findings"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|finding| {
                            (
                                finding["rule"].as_str().unwrap(),
                                finding["line"].as_u64().unwrap() as usize,
                                finding["column"].as_u64().unwrap() as usize,
                            )
                        })
                        .collect::<Vec<_>>();
                    actual.sort_unstable();
                    assert_eq!(actual, expected, "{content:?}: {report}");
                    assert_eq!(
                        report["status"],
                        if expected.is_empty() {
                            "passed"
                        } else {
                            "failed"
                        },
                        "{content:?}: {report}"
                    );
                    assert_source_locations(&content, &report);
                    let unreviewed = document_ci::check(&content, "", None).unwrap();
                    assert_ne!(unreviewed["status"], "passed", "{content:?}");
                    assert_eq!(unreviewed["findings"], report["findings"]);
                    assert_source_locations(&content, &unreviewed);
                }
            }
        }
    }
}

#[test]
fn generated_sentence_profiles_keep_the_documented_boundaries() {
    let descriptive = [(20, true), (21, true), (25, true), (26, false)];
    let procedural = [(19, true), (20, true), (21, false), (25, false)];
    let descriptive_profiles = [
        ("", "", 0),
        ("", "descriptive", 0),
        ("<!-- ste:mode descriptive -->\n\n", "procedural", 0),
        ("NOTE: ", "procedural", 1),
        ("NOTES: ", "procedural", 1),
    ];
    let procedural_profiles = [
        ("", "procedural", 0),
        ("<!-- ste:mode procedural -->\n\n", "descriptive", 0),
        ("WARNING: ", "descriptive", 1),
        ("CAUTION: ", "", 1),
    ];
    for (effective, limit, rule, boundaries, profiles) in [
        (
            "descriptive",
            25,
            "STE-6.3",
            descriptive,
            descriptive_profiles.as_slice(),
        ),
        (
            "procedural",
            20,
            "STE-5.1",
            procedural,
            procedural_profiles.as_slice(),
        ),
    ] {
        for &(prefix, mode, prefix_words) in profiles {
            for (words, passed) in boundaries {
                let content = format!("{prefix}{}end.", "word ".repeat(words - prefix_words - 1));
                let report =
                    document_ci::check(&content, mode, Some(&review(&content, 0))).unwrap();
                assert_eq!(report["status"], if passed { "passed" } else { "failed" });
                assert_eq!(report["sentence_metrics"].as_array().unwrap().len(), 1);
                assert_eq!(report["sentence_metrics"][0]["word_count"], words);
                assert_eq!(report["sentence_metrics"][0]["mode"], effective);
                assert_eq!(report["sentence_metrics"][0]["limit"], limit);
                if passed {
                    assert_eq!(report["findings"], json!([]));
                } else {
                    assert_eq!(report["findings"].as_array().unwrap().len(), 1);
                    assert_eq!(report["findings"][0]["rule"], rule);
                }
                assert_source_locations(&content, &report);
            }
        }
    }
    for (mode, sentences, rule) in [
        ("", 6, None),
        ("", 7, Some("STE-6.6")),
        ("descriptive", 6, None),
        ("descriptive", 7, Some("STE-6.6")),
        ("procedural", 6, None),
        ("procedural", 7, None),
    ] {
        let content = "Read this file. ".repeat(sentences);
        let report = document_ci::check(&content, mode, Some(&review(&content, 0))).unwrap();
        assert_eq!(
            report["sentence_metrics"].as_array().unwrap().len(),
            sentences
        );
        if let Some(rule) = rule {
            assert_eq!(report["status"], "failed");
            assert_eq!(report["findings"].as_array().unwrap().len(), 1);
            assert_eq!(report["findings"][0]["rule"], rule);
        } else {
            assert_eq!(report["status"], "passed");
            assert_eq!(report["findings"], json!([]));
        }
        assert_source_locations(&content, &report);
    }
}
