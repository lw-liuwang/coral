#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{content::*, relocation::source_destinations, vault::*};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs};

fn result_uris(result: &Value, key: &str) -> BTreeSet<String> {
    result[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|document| document["uri"].as_str().unwrap().into())
        .collect()
}

#[test]
fn generated_resource_uris_round_trip_and_reject_unsafe_components() {
    let names = [
        "a",
        "中文",
        "😀",
        "space name",
        "100%",
        "a#b",
        "a?b",
        "é",
        "e\u{301}",
    ];
    for directory in names {
        for name in names {
            let relative = format!("{directory}/{name}.md");
            let uri = resource_uri("default", &relative);
            assert_eq!(parse_uri(&uri).unwrap(), ("default".into(), relative));
        }
    }
    for part in [
        "", ".", "..", ".hidden", "a\\b", "C:", "a\0b", "a\nb", "a\u{7f}b",
    ] {
        for relative in [format!("{part}/note.md"), format!("docs/{part}/note.md")] {
            assert!(
                parse_uri(&resource_uri("default", &relative)).is_err(),
                "{relative:?}"
            );
        }
    }
    for part in ["%", "%0", "%GG", "%FF", "%2f", "%2F", "%5c", "%2e%2e"] {
        assert!(
            parse_uri(&format!("coral://vault/default/{part}/note.md")).is_err(),
            "{part}"
        );
    }
}

#[test]
fn generated_public_pages_enforce_limit_bounds_and_terminate_extreme_cursors() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    fs::write(vault.root.join("note.md"), "amber").unwrap();
    for limit in [0, 101, usize::MAX] {
        for result in [
            registry.list_documents("default", "", 0, limit),
            registry.search("amber", "default", limit, 0),
        ] {
            assert_eq!(result.unwrap_err().status, 400, "limit {limit}");
        }
    }
    for limit in [1, 20, 100] {
        for (result, key) in [
            (
                registry
                    .list_documents("default", "", usize::MAX, limit)
                    .unwrap(),
                "documents",
            ),
            (
                registry
                    .search("amber", "default", limit, usize::MAX)
                    .unwrap(),
                "results",
            ),
        ] {
            assert_eq!(result["total"], 1);
            assert!(result_uris(&result, key).is_empty());
            assert!(result["next_cursor"].is_null());
        }
    }
}

#[test]
fn generated_natural_order_obeys_order_laws_and_numeric_values() {
    let mut names = vec![String::new(), "中文".into(), "😀".into()];
    names.extend(
        [
            "a", "A", "z", "Z", "0", "00", "01", "1", "9", "10", "100", "あ", "한", "Ä", "ä", "Σ",
            "σ", "ς",
        ]
        .map(String::from),
    );
    for prefix in ["a", "A", "章"] {
        for number in [0, 1, 2, 9, 10, 99, 100, u64::MAX] {
            names.push(format!("{prefix}{number}.md"));
            names.push(format!("{prefix}{number:024}.md"));
        }
    }
    for a in &names {
        assert_eq!(natural_cmp(a, a), std::cmp::Ordering::Equal);
        for b in &names {
            assert_eq!(
                natural_cmp(a, b),
                natural_cmp(b, a).reverse(),
                "{a:?}, {b:?}"
            );
            for c in &names {
                if natural_cmp(a, b).is_le() && natural_cmp(b, c).is_le() {
                    assert!(natural_cmp(a, c).is_le(), "{a:?} <= {b:?} <= {c:?}");
                }
            }
        }
    }
    for a in [0, 1, 2, 9, 10, 99, 100, u64::MAX] {
        for b in [0, 1, 2, 9, 10, 99, 100, u64::MAX] {
            if a < b {
                assert!(natural_cmp(&format!("章{a:024}.md"), &format!("章{b}.md")).is_lt());
            }
        }
    }
    let mut ordered = names.clone();
    ordered.sort_by(|a, b| natural_cmp(a, b));
    for shift in [0, 1, 7, 17] {
        let mut permuted = names.clone();
        permuted.rotate_left(shift);
        if shift % 2 == 1 {
            permuted.reverse();
        }
        permuted.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(permuted, ordered);
    }
}

#[test]
fn generated_large_numeric_names_keep_value_order_and_enumeration_stability() {
    let values = [
        "18446744073709551615".to_string(),
        "18446744073709551616".to_string(),
        "340282366920938463463374607431768211455".to_string(),
        "340282366920938463463374607431768211456".to_string(),
        "9".repeat(119),
        format!("1{}", "0".repeat(119)),
        format!("1{}1", "0".repeat(118)),
        "9".repeat(120),
    ];
    for prefix in ["chapter", "章"] {
        for width in 1..=120 {
            let lower = format!("{prefix}{}.md", "1".repeat(width));
            let upper = format!("{prefix}{}.md", "2".repeat(width));
            let longer = format!("{prefix}{}.md", "1".repeat(width + 1));
            assert!(natural_cmp(&lower, &upper).is_lt());
            assert!(natural_cmp(&upper, &longer).is_lt());
            for padding in [3, 12] {
                let padded = format!("{prefix}{}{}.md", "0".repeat(padding), "1".repeat(width));
                assert!(natural_cmp(&padded, &lower).is_lt());
                assert!(natural_cmp(&padded, &upper).is_lt());
            }
        }
        let mut expected = Vec::new();
        for value in &values {
            for padding in [12, 3, 0] {
                expected.push(format!("{prefix}{}{value}.md", "0".repeat(padding)));
            }
            assert!(
                natural_cmp(&format!("Chapter{value}.md"), &format!("chapter{value}.md")).is_lt()
            );
        }
        for pair in expected.windows(2) {
            assert!(natural_cmp(&pair[0], &pair[1]).is_lt(), "{pair:?}");
        }
        for shift in [0, 1, 7, 17] {
            let mut names = expected.clone();
            names.rotate_left(shift);
            if shift % 2 == 1 {
                names.reverse();
            }
            names.sort_by(|a, b| natural_cmp(a, b));
            assert_eq!(names, expected, "{prefix}, shift {shift}");
        }
    }
}

#[test]
fn generated_index_files_keep_browse_and_page_order_beside_index_named_directories() {
    for index_file in ["INDEX.MARKDOWN", "Index.markdown", "index.MARKDOWN"] {
        for index_directory in ["index.md", "Index.MD", "INDEX.md"] {
            let (_directory, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            let mut expected = vec![index_file.to_owned()];
            expected.extend(
                ["0", "01", "1", "2", "9", "10", "11", "99", "100"]
                    .map(|number| format!("{number}-note.md")),
            );
            let root_count = expected.len();
            expected.extend([
                "docs/Index.MD".to_owned(),
                "docs/00-child.md".to_owned(),
                format!("{index_directory}/nested.md"),
            ]);
            for (position, relative) in expected.iter().rev().enumerate() {
                let path = vault.root.join(relative);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(
                    path,
                    format!("---\ntitle: Unrelated title {position}\n---\nBody"),
                )
                .unwrap();
            }
            let scan = registry.scan("default").unwrap();
            assert_eq!(
                scan.notes()
                    .iter()
                    .map(|document| &document.relative)
                    .collect::<Vec<_>>(),
                expected.iter().collect::<Vec<_>>()
            );
            let browsed = registry.browse("default", "").unwrap();
            assert_eq!(
                browsed
                    .documents
                    .iter()
                    .map(|document| document.relative.as_str())
                    .collect::<Vec<_>>(),
                expected[..root_count]
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>()
            );
            assert_eq!(
                browsed
                    .directories
                    .iter()
                    .map(|directory| directory.name.as_str())
                    .collect::<Vec<_>>(),
                ["docs", index_directory]
            );
            for limit in 1..=4 {
                let mut actual = Vec::new();
                let mut cursor = 0;
                loop {
                    let page = registry
                        .list_documents("default", "", cursor, limit)
                        .unwrap();
                    assert_eq!(page["total"], expected.len());
                    assert_eq!(page["skipped_documents"], 0);
                    actual.extend(
                        page["documents"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|document| document["path"].as_str().unwrap().to_owned()),
                    );
                    assert!(actual.len() <= expected.len());
                    let Some(next) = page["next_cursor"].as_u64() else {
                        break;
                    };
                    assert!(next as usize > cursor);
                    cursor = next as usize;
                }
                assert_eq!(
                    actual, expected,
                    "{index_file}, {index_directory}, limit {limit}"
                );
            }
        }
    }
}

#[test]
fn generated_index_order_is_consistent_across_nested_directories() {
    for name in ["index.md", "INDEX.MD", "index.markdown"] {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        fs::create_dir(vault.root.join("a")).unwrap();
        fs::write(vault.root.join("a/chapter.md"), "Nested.").unwrap();
        for path in [name, "01.md", "2.md", "10.md"] {
            fs::write(vault.root.join(path), "Root.").unwrap();
        }
        let actual = registry
            .scan("default")
            .unwrap()
            .notes()
            .into_iter()
            .map(|document| document.relative)
            .collect::<Vec<_>>();
        assert_eq!(
            actual,
            [name, "01.md", "2.md", "10.md", "a/chapter.md"],
            "index variant {name}"
        );
        fs::remove_file(vault.root.join(name)).unwrap();
        fs::create_dir(vault.root.join(name)).unwrap();
        fs::write(vault.root.join(name).join("chapter.md"), "Nested.").unwrap();
        assert_eq!(
            registry
                .scan("default")
                .unwrap()
                .notes()
                .into_iter()
                .map(|document| document.relative)
                .collect::<Vec<_>>(),
            [
                "01.md",
                "2.md",
                "10.md",
                "a/chapter.md",
                &format!("{name}/chapter.md")
            ]
        );
    }
}

#[test]
fn generated_document_order_is_total_for_index_files_and_directory_components() {
    let mut paths = Vec::new();
    for prefix in ["", "a/", "index.md/", "a/index.md/"] {
        for name in [
            "index.md",
            "INDEX.MD",
            "index.markdown",
            "01.md",
            "1.md",
            "2.md",
            "10.md",
            "a.md",
            "a1.md",
            "a01.md",
            "a2.md",
            "中文.md",
            "😀.md",
        ] {
            paths.push(format!("{prefix}{name}"));
        }
    }
    for a in &paths {
        for b in &paths {
            assert_eq!(
                document_cmp(a, b),
                document_cmp(b, a).reverse(),
                "{a:?}, {b:?}"
            );
            assert_eq!(document_cmp(a, b).is_eq(), a == b, "{a:?}, {b:?}");
            for c in &paths {
                if document_cmp(a, b).is_le() && document_cmp(b, c).is_le() {
                    assert!(document_cmp(a, c).is_le(), "{a:?} <= {b:?} <= {c:?}");
                }
            }
        }
    }
}

fn assert_wiki_targets(document: &Document, expected: &[&str]) {
    let targets = document.wiki_targets();
    let targets: &[String] = targets.as_ref();
    assert_eq!(targets, expected, "body={:?}", document.body);
}

fn check_replaced_public_wiki_text(prime_original: bool) {
    let bodies: &[(&str, &[&str])] = &[
        ("", &[]),
        ("[[alpha]] [[beta#section]]\n", &["alpha", "beta#section"]),
        (
            "中文 [[笔记|显示]] 与 [[emoji😀#段落]]。\n",
            &["笔记", "emoji😀#段落"],
        ),
        (
            "`[[inline-decoy]]`\n\n```md\n[[fence-decoy]]\n```\n\n[[visible]]\n",
            &["visible"],
        ),
    ];
    for &(source, source_targets) in bodies {
        for &(replacement, replacement_targets) in bodies {
            let (_directory, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            let path = vault.root.join("note.md");
            let uri = resource_uri("default", "note.md");
            fs::write(&path, source).unwrap();
            let original = registry.document(&uri).unwrap();
            if prime_original {
                assert_wiki_targets(&original, source_targets);
            }
            let mut changed = original.clone();
            changed.body = replacement.into();
            changed.raw = replacement.into();
            changed.size_bytes = replacement.len();
            changed.version = digest(replacement.as_bytes());
            assert_wiki_targets(&changed, replacement_targets);
            let fresh = registry.document(&uri).unwrap();
            assert_eq!(fresh.body.as_ref(), source);
            assert_eq!(fresh.raw.as_ref(), source);
            assert_eq!(fresh.version, original.version);
            assert_wiki_targets(&fresh, source_targets);
            assert_wiki_targets(&original, source_targets);
            assert_wiki_targets(&changed, replacement_targets);
            assert_eq!(fs::read(path).unwrap(), source.as_bytes());
        }
    }
}

#[test]
fn generated_wiki_targets_follow_replaced_public_text_after_cache_priming() {
    check_replaced_public_wiki_text(true);
}

#[test]
fn generated_wiki_targets_keep_unprimed_registry_documents_after_clone_changes() {
    check_replaced_public_wiki_text(false);
}

#[test]
fn generated_wiki_targets_follow_safe_arc_make_mut_without_changing_registry_documents() {
    let source = "[[old-target]]\n";
    let replacement = "[[OLD-TARGET]]\n";
    for prime_original in [false, true] {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let path = vault.root.join("note.md");
        let uri = resource_uri("default", "note.md");
        fs::write(&path, source).unwrap();
        let original = registry.document(&uri).unwrap();
        if prime_original {
            assert_wiki_targets(&original, &["old-target"]);
        }
        let mut changed = original.clone();
        std::sync::Arc::make_mut(&mut changed.body).make_ascii_uppercase();
        std::sync::Arc::make_mut(&mut changed.raw).make_ascii_uppercase();
        changed.size_bytes = replacement.len();
        changed.version = digest(replacement.as_bytes());
        assert_eq!(changed.body.as_ref(), replacement);
        assert_eq!(changed.raw.as_ref(), replacement);
        assert_wiki_targets(&changed, &["OLD-TARGET"]);
        let fresh = registry.document(&uri).unwrap();
        assert_eq!(fresh.body.as_ref(), source);
        assert_eq!(fresh.raw.as_ref(), source);
        assert_eq!(fresh.version, original.version);
        assert_wiki_targets(&fresh, &["old-target"]);
        assert_wiki_targets(&original, &["old-target"]);
        assert_eq!(fs::read(path).unwrap(), source.as_bytes());
    }
}

#[test]
fn generated_external_edits_keep_search_and_list_consistent_with_disk() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let words = ["amber", "birch", "cobalt", "dahlia"];
    let mut masks = [None; 16];
    let mut targets = vec![None; 16];
    for step in 0..8 {
        let previous = masks
            .iter()
            .enumerate()
            .filter(|(_, mask)| mask.is_some())
            .map(|(index, _)| {
                let document = registry
                    .document(&resource_uri("default", &format!("note-{index}.md")))
                    .unwrap();
                let targets = document.wiki_targets().to_vec();
                (document, targets)
            })
            .collect::<Vec<_>>();
        for (index, mask) in masks.iter_mut().enumerate() {
            let path = vault.root.join(format!("note-{index}.md"));
            if step == 3 && index % 5 == 0 {
                fs::write(&path, [0xff]).unwrap();
                *mask = None;
                targets[index] = None;
                continue;
            }
            if step == 6 && index % 3 == 0 {
                fs::remove_file(&path).unwrap();
                *mask = None;
                targets[index] = None;
                continue;
            }
            let next = (index + step * 5) % 16;
            let body = words
                .iter()
                .enumerate()
                .filter(|(bit, _)| next & (1 << bit) != 0)
                .map(|(_, word)| *word)
                .collect::<Vec<_>>()
                .join(" ");
            let current_targets = vec![
                format!("target-{step}-{index}#part"),
                format!("other-{index}"),
            ];
            let raw = format!(
                "---\ntitle: Document {index}\n---\n{body}\n\n[[{}|Shown]] [[{}]]\n\n`[[code-decoy]]` ![[image-decoy]]\n\n```md\n[[fence-decoy]]\n```\n\n$[[math-decoy]]$\n\n<span>[[html-decoy]]</span>\n",
                current_targets[0], current_targets[1]
            );
            if step % 2 == 0 || !path.exists() {
                fs::write(&path, raw).unwrap();
            } else {
                let modified = fs::metadata(&path).unwrap().modified().unwrap();
                let replacement = vault.root.join(format!("replacement-{index}.tmp"));
                fs::write(&replacement, raw).unwrap();
                fs::File::options()
                    .write(true)
                    .open(&replacement)
                    .unwrap()
                    .set_times(fs::FileTimes::new().set_modified(modified))
                    .unwrap();
                fs::remove_file(&path).unwrap();
                fs::rename(&replacement, &path).unwrap();
            }
            *mask = Some(next);
            targets[index] = Some(current_targets);
        }
        for (document, targets) in previous {
            assert_eq!(
                document.wiki_targets().as_ref(),
                targets,
                "step {step}: retained snapshot"
            );
        }
        for (index, targets) in targets.iter().enumerate() {
            if let Some(targets) = targets {
                let document = registry
                    .document(&resource_uri("default", &format!("note-{index}.md")))
                    .unwrap();
                assert_eq!(
                    document.wiki_targets().as_ref(),
                    targets,
                    "step {step}: note {index}"
                );
            }
        }
        let expected = masks
            .iter()
            .enumerate()
            .filter(|(_, mask)| mask.is_some())
            .map(|(index, _)| resource_uri("default", &format!("note-{index}.md")))
            .collect::<BTreeSet<_>>();
        let listing = registry.list_documents("default", "", 0, 100).unwrap();
        assert_eq!(listing["skipped_documents"], if step == 3 { 4 } else { 0 });
        assert_eq!(result_uris(&listing, "documents"), expected, "step {step}");
        for query_mask in 1..16 {
            let query = words
                .iter()
                .enumerate()
                .filter(|(bit, _)| query_mask & (1 << bit) != 0)
                .map(|(_, word)| *word)
                .collect::<Vec<_>>()
                .join(" ");
            let expected = masks
                .iter()
                .enumerate()
                .filter(|(_, mask)| mask.is_some_and(|mask| mask & query_mask == query_mask))
                .map(|(index, _)| resource_uri("default", &format!("note-{index}.md")))
                .collect::<BTreeSet<_>>();
            let result = registry.search(&query, "default", 100, 0).unwrap();
            assert_eq!(result["total"], expected.len(), "step {step}: {query}");
            assert_eq!(
                result_uris(&result, "results"),
                expected,
                "step {step}: {query}"
            );
        }
    }
}

#[test]
fn generated_stale_updates_preserve_current_bytes_and_typed_metadata() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    for seed in 0..24 {
        let metadata = json!({"owner": ["writer", seed], "enabled": seed % 2 == 0, "count": seed, "nested": {"missing": null}})
            .as_object()
            .unwrap()
            .clone();
        let initial = registry
            .create(
                "default",
                &format!("Generated {seed}"),
                "Before.",
                metadata.clone(),
                "",
                "",
            )
            .unwrap();
        let body = format!("After {seed}. 中文 😀\n\n`code`\n");
        let current = registry
            .update(&initial.uri, &body, &initial.version)
            .unwrap();
        assert_eq!(&*current.body, body.as_str(), "seed {seed}");
        for (key, value) in &metadata {
            assert_eq!(&current.metadata[key], value, "seed {seed}: {key}");
        }
        let path = vault.root.join(&current.relative);
        let before = fs::read(&path).unwrap();
        for version in ["", initial.version.as_str(), "unknown"] {
            let error = registry
                .update(&initial.uri, "Stale content.", version)
                .err()
                .unwrap();
            assert_eq!(error.status, 409, "seed {seed}");
            assert_eq!(fs::read(&path).unwrap(), before, "seed {seed}");
        }
        assert_eq!(registry.download(&initial.uri).unwrap().0, before);
        assert!(
            fs::read_dir(vault.root.join(".coral-backups"))
                .unwrap()
                .any(|entry| {
                    fs::read(entry.unwrap().path().join(&initial.relative))
                        .is_ok_and(|bytes| bytes == initial.raw.as_bytes())
                })
        );
    }
}

#[test]
fn generated_link_destination_spans_exclude_titles_and_opaque_source() {
    for target in [
        "coral://vault/default/note.md",
        "folder/note.md",
        "中文/笔记.md",
    ] {
        for title in [
            "simple",
            "[decoy](elsewhere.md)",
            "<coral://vault/default/decoy.md>",
        ] {
            for ending in ["\n", "\r\n"] {
                let raw = format!(
                    "---{ending}value: {target}{ending}---{ending}[link](<{target}> \"{title}\"){ending}{ending}`[code]({target})`{ending}{ending}```md{ending}[fence]({target}){ending}```{ending}{ending}<span>[html]({target})</span>{ending}"
                );
                let destinations = source_destinations(&raw);
                assert_eq!(destinations.len(), 1, "{raw}");
                let destination = &destinations[0];
                assert_eq!(destination.target, target, "{raw}");
                assert_eq!(&raw[destination.start..destination.end], target, "{raw}");
            }
        }
    }
}
