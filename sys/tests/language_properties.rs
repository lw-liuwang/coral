#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{
    config::Config,
    content::{Metadata, resource_uri},
    markdown,
    vault::{Family, Registry, group_notes},
};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

const LANGUAGES: [&str; 2] = ["zh", "en"];

fn exact_bytes(registry: &Registry, root: &Path, relative: &str, expected: &[u8]) {
    assert_eq!(
        fs::read(root.join(relative)).unwrap(),
        expected,
        "{relative}"
    );
    assert_eq!(
        registry
            .download(&resource_uri("default", relative))
            .unwrap()
            .0,
        expected,
        "{relative}"
    );
}

fn rejected<T>(result: coral::Result<T>, status: u16, operation: &str) {
    match result {
        Err(error) => assert_eq!(error.status, status, "{operation}: {error}"),
        Ok(_) => panic!("{operation} accepted conflicting state"),
    }
}

fn complete_family(
    registry: &Registry,
    paths: &[String; 2],
    expected: &[Vec<u8>; 2],
    id: &str,
) -> Family {
    let primary = resource_uri("default", &paths[0]);
    let members: BTreeSet<_> = paths
        .iter()
        .map(|path| resource_uri("default", path))
        .collect();
    let vault = registry.vault("default").unwrap();
    let family = registry.family(&primary).unwrap();
    for (index, path) in paths.iter().enumerate() {
        let uri = resource_uri("default", path);
        let current = registry.family(&uri).unwrap();
        assert!(current.grouped);
        assert!(current.issue.is_empty(), "{}", current.issue);
        assert_eq!(current.primary.uri, primary);
        assert_eq!(
            current
                .versions
                .iter()
                .map(|document| document.uri.clone())
                .collect::<BTreeSet<_>>(),
            members
        );
        assert_eq!(current.signature(), family.signature());
        let document = registry.document(&uri).unwrap();
        assert_eq!(document.metadata["coral_note_id"], id);
        assert_eq!(document.metadata["coral_language"], LANGUAGES[index]);
        assert_eq!(document.metadata["coral_primary"], index == 0);
        exact_bytes(registry, &vault.root, path, &expected[index]);
        let read = registry.read(&uri, 0, 64000, None, "").unwrap();
        assert_eq!(read["note_uri"], primary);
        assert_eq!(read["language"], LANGUAGES[index]);
        assert_eq!(read["note_version"], current.signature());
        assert_eq!(
            read["content"].as_str().unwrap().as_bytes(),
            expected[index]
        );
        assert_eq!(read["language_versions"].as_array().unwrap().len(), 2);
        assert_eq!(
            read["language_versions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|version| version["uri"].as_str().unwrap().to_owned())
                .collect::<BTreeSet<_>>(),
            members
        );
    }
    family
}

#[test]
fn generated_language_partitions_keep_every_file_in_one_vault_local_note() {
    let cases = [
        (
            "Chinese primary",
            json!([["zh", true], ["en", false]]),
            Some(0),
            false,
        ),
        (
            "Chinese preference",
            json!([["en", true], ["zh", false]]),
            Some(1),
            false,
        ),
        ("surviving English", json!([["en", false]]), Some(0), false),
        ("surviving Chinese", json!([["zh", false]]), Some(0), false),
        (
            "duplicate language",
            json!([["zh", true], ["zh", false]]),
            None,
            false,
        ),
        (
            "two primaries",
            json!([["zh", true], ["en", true]]),
            None,
            false,
        ),
        (
            "missing primary",
            json!([["zh", false], ["en", false]]),
            None,
            false,
        ),
        (
            "nonboolean primary",
            json!([["zh", true], ["en", "false"]]),
            None,
            false,
        ),
        (
            "unknown language",
            json!([["zh", true], ["fr", false]]),
            None,
            false,
        ),
        (
            "missing language",
            json!([["zh", true], [null, false]]),
            None,
            false,
        ),
        (
            "warned member",
            json!([["zh", true], ["en", false]]),
            None,
            true,
        ),
        (
            "excess members",
            json!([["zh", true], ["en", false], ["en", false]]),
            None,
            false,
        ),
    ];
    for seed in 1..=32 {
        for (label, declarations, primary_index, warned) in &cases {
            let (_directory, registry) = fixture();
            registry.create_named_vault("Other", "").unwrap();
            let id = format!("abcdef{seed:02}-0000-4000-8000-{seed:012x}");
            let mut documents = Vec::new();
            let mut expected = BTreeMap::new();
            for vault_id in ["default", "other"] {
                let vault = registry.vault(vault_id).unwrap();
                let declarations = declarations.as_array().unwrap();
                let uris: BTreeSet<_> = (0..declarations.len())
                    .map(|index| resource_uri(vault_id, &format!("版本 {seed}-{index}.en.md")))
                    .collect();
                for (index, declaration) in declarations.iter().enumerate() {
                    let relative = format!("版本 {seed}-{index}.en.md");
                    let group_id = if index % 2 == 0 {
                        id.to_uppercase()
                    } else {
                        id.clone()
                    };
                    let metadata = json!({
                        "coral_note_id": group_id,
                        "coral_language": declaration[0],
                        "coral_primary": declaration[1],
                    });
                    let raw = format!("---\n{metadata}\n---\nMember {index}.\n");
                    fs::write(vault.root.join(&relative), raw).unwrap();
                    let mut document = registry
                        .document(&resource_uri(vault_id, &relative))
                        .unwrap();
                    if *warned && index == 0 {
                        document.warning = "Untrusted parsed metadata.".into();
                    }
                    let (primary, members) = match primary_index {
                        Some(primary) => (
                            resource_uri(vault_id, &format!("版本 {seed}-{primary}.en.md")),
                            uris.clone(),
                        ),
                        None => (document.uri.clone(), BTreeSet::from([document.uri.clone()])),
                    };
                    expected.insert(
                        document.uri.clone(),
                        (
                            primary,
                            members,
                            primary_index.is_some(),
                            primary_index.is_none(),
                        ),
                    );
                    documents.push(document);
                }
                for (relative, metadata) in [
                    ("ordinary.en.md", json!({})),
                    (
                        "invalid.en.md",
                        json!({"coral_note_id":"invalid","coral_language":"en","coral_primary":false}),
                    ),
                ] {
                    fs::write(
                        vault.root.join(relative),
                        format!("---\n{metadata}\n---\nSeparate.\n"),
                    )
                    .unwrap();
                    let document = registry
                        .document(&resource_uri(vault_id, relative))
                        .unwrap();
                    expected.insert(
                        document.uri.clone(),
                        (
                            document.uri.clone(),
                            BTreeSet::from([document.uri.clone()]),
                            false,
                            relative == "invalid.en.md",
                        ),
                    );
                    documents.push(document);
                }
            }
            let inputs: Vec<_> = documents
                .iter()
                .map(|document| {
                    (
                        document.uri.clone(),
                        document.metadata.clone(),
                        document.raw.clone(),
                        document.warning.clone(),
                    )
                })
                .collect();
            let original = group_notes(&documents);
            for order in 0..4 {
                let shift = (seed + order) % documents.len();
                documents.rotate_left(shift);
                if order % 2 == 0 {
                    documents.reverse();
                }
                let groups = group_notes(&documents);
                assert_eq!(groups.len(), documents.len(), "{label}");
                let mut coverage = BTreeMap::new();
                for document in &documents {
                    let family = &groups[&document.uri];
                    let (primary, members, grouped, issue) = &expected[&document.uri];
                    assert_eq!(&family.primary.uri, primary, "{label}");
                    assert_eq!(family.grouped, *grouped, "{label}");
                    assert_eq!(!family.issue.is_empty(), *issue, "{label}");
                    assert_eq!(family.primary.vault_id, document.vault_id, "{label}");
                    assert_eq!(
                        family.signature(),
                        original[&document.uri].signature(),
                        "{label}"
                    );
                    assert_eq!(
                        family
                            .versions
                            .iter()
                            .map(|member| member.uri.clone())
                            .collect::<BTreeSet<_>>(),
                        *members,
                        "{label}"
                    );
                    if family.primary.uri == document.uri {
                        for member in &family.versions {
                            *coverage.entry(member.uri.clone()).or_insert(0) += 1;
                        }
                    }
                }
                for (uri, metadata, raw, warning) in &inputs {
                    assert_eq!(coverage[uri], 1, "{label}: {uri}");
                    let document = documents
                        .iter()
                        .find(|document| &document.uri == uri)
                        .unwrap();
                    assert_eq!(&document.metadata, metadata, "{label}");
                    assert_eq!(&document.raw, raw, "{label}");
                    assert_eq!(&document.warning, warning, "{label}");
                }
            }
        }
    }
}

#[test]
fn generated_reading_pages_replace_stale_members_and_keep_current_deletion_versions() {
    for name in ["plain", "中文 空格", "emoji😀+100%"] {
        for newline in ["\n", "\r\n"] {
            for language in LANGUAGES {
                let (_directory, registry) = fixture();
                let original = registry
                    .create(
                        "default",
                        "Versioned",
                        &format!("# Versioned{newline}{newline}Previous reading body.{newline}"),
                        Metadata::new(),
                        name,
                        "",
                    )
                    .unwrap();
                let english = registry
                    .create_language(
                        &original.uri,
                        "en",
                        &format!("# English{newline}{newline}Previous reading body.{newline}"),
                        &original.version,
                        "zh",
                        "English",
                    )
                    .unwrap();
                let uri = if language == "zh" {
                    &original.uri
                } else {
                    &english.uri
                };
                let stale = registry.document(uri).unwrap();
                let latest = registry
                    .update(
                        uri,
                        &format!("# Current{newline}{newline}Current reading body.{newline}"),
                        &stale.version,
                    )
                    .unwrap();
                assert_ne!(latest.version, stale.version);
                let family = registry.family(uri).unwrap();
                let html = registry
                    .document_page(&stale.uri, "test-nonce", "", "")
                    .unwrap();
                assert!(html.contains("Current reading body."), "{name}: {language}");
                assert!(
                    !html.contains("Previous reading body."),
                    "{name}: {language}"
                );
                assert!(html.contains(&format!("data-reading-version=\"{}\"", latest.version)));
                assert!(html.contains(&format!(
                    "name=\"version\" value=\"{}\"",
                    family.primary.version
                )));
                assert!(html.contains(&format!(
                    "name=\"note_version\" value=\"{}\"",
                    family.signature()
                )));
            }
        }
    }
}

#[test]
fn generated_bilingual_lifecycles_preserve_both_members_and_refuse_conflicts() {
    for name in ["plain", "中文 空格", "emoji😀+100%"] {
        for newline in ["\n", "\r\n"] {
            for source_language in LANGUAGES {
                let (_directory, registry) = fixture();
                let vault = registry.vault("default").unwrap();
                registry.create_directory("default", "", "archive").unwrap();
                let original_body = format!("# Original {name}{newline}Original body.{newline}");
                let original = registry
                    .create(
                        "default",
                        "Original",
                        &original_body,
                        json!({"custom":["kept", 7]}).as_object().unwrap().clone(),
                        name,
                        "docs",
                    )
                    .unwrap();
                let target_language = if source_language == "zh" { "en" } else { "zh" };
                let target_path = format!("docs/{name}.{target_language}.md");
                for version in ["", "stale"] {
                    rejected(
                        registry.create_language(
                            &original.uri,
                            target_language,
                            "Translation.",
                            version,
                            source_language,
                            "",
                        ),
                        409,
                        "stale language create",
                    );
                    exact_bytes(
                        &registry,
                        &vault.root,
                        &original.relative,
                        original.raw.as_bytes(),
                    );
                    assert!(!vault.root.join(&target_path).exists());
                }
                rejected(
                    registry.create_language(
                        &original.uri,
                        source_language,
                        "Duplicate language.",
                        &original.version,
                        source_language,
                        "",
                    ),
                    400,
                    "same language create",
                );
                let incumbent = b"Incumbent must survive.\r\n";
                fs::write(vault.root.join(&target_path), incumbent).unwrap();
                rejected(
                    registry.create_language(
                        &original.uri,
                        target_language,
                        "Translation.",
                        &original.version,
                        source_language,
                        "",
                    ),
                    409,
                    "occupied language create",
                );
                exact_bytes(
                    &registry,
                    &vault.root,
                    &original.relative,
                    original.raw.as_bytes(),
                );
                exact_bytes(&registry, &vault.root, &target_path, incumbent);
                fs::remove_file(vault.root.join(&target_path)).unwrap();
                let translated_body =
                    format!("# Translation {name}{newline}Independent body.{newline}");
                let translated = registry
                    .create_language(
                        &original.uri,
                        target_language,
                        &format!("---{newline}owner: writer{newline}---{newline}{translated_body}"),
                        &original.version,
                        source_language,
                        "Translation",
                    )
                    .unwrap();
                assert_eq!(&*translated.body, translated_body);
                assert_eq!(translated.metadata["owner"], "writer");
                let source = registry.document(&original.uri).unwrap();
                assert_eq!(&*source.body, original_body);
                assert_eq!(source.metadata["custom"], json!(["kept", 7]));
                let id = source.metadata["coral_note_id"]
                    .as_str()
                    .unwrap()
                    .to_owned();
                let mut paths = if source_language == "zh" {
                    [format!("docs/{name}.md"), format!("docs/{name}.en.md")]
                } else {
                    [format!("docs/{name}.zh.md"), format!("docs/{name}.md")]
                };
                let mut bytes = paths
                    .each_ref()
                    .map(|path| fs::read(vault.root.join(path)).unwrap());
                let family = complete_family(&registry, &paths, &bytes, &id);
                rejected(
                    registry.create_language(
                        &source.uri,
                        target_language,
                        "Duplicate.",
                        &source.version,
                        source_language,
                        "",
                    ),
                    409,
                    "duplicate language create",
                );
                let old_signature = family.signature();
                for index in 0..2 {
                    let uri = resource_uri("default", &paths[index]);
                    let before = registry.document(&uri).unwrap();
                    let other_before = bytes[1 - index].clone();
                    let language = LANGUAGES[index];
                    let body =
                        format!("# Updated {language}{newline}{language}needle {name}{newline}");
                    let updated = registry
                        .update(
                            &uri,
                            &format!(
                                "---{newline}title: Updated {language}{newline}---{newline}{body}"
                            ),
                            &before.version,
                        )
                        .unwrap();
                    assert_eq!(&*updated.body, body);
                    for key in ["coral_note_id", "coral_language", "coral_primary"] {
                        assert_eq!(updated.metadata[key], before.metadata[key]);
                    }
                    bytes[index] = fs::read(vault.root.join(&paths[index])).unwrap();
                    exact_bytes(&registry, &vault.root, &paths[1 - index], &other_before);
                    rejected(
                        registry.update(&uri, "Stale update.", &before.version),
                        409,
                        "stale member update",
                    );
                    for (key, value) in [
                        ("coral_note_id", "wrong"),
                        ("coral_language", "fr"),
                        ("coral_primary", if index == 0 { "false" } else { "true" }),
                    ] {
                        rejected(
                            registry.update(
                                &uri,
                                &format!("---\n{key}: {value}\n---\nWrong identity."),
                                &updated.version,
                            ),
                            400,
                            "language identity update",
                        );
                    }
                    complete_family(&registry, &paths, &bytes, &id);
                }
                let family = complete_family(&registry, &paths, &bytes, &id);
                assert_ne!(family.signature(), old_signature);
                rejected(
                    registry.rename(
                        &family.primary.uri,
                        "stale.md",
                        &family.primary.version,
                        &old_signature,
                        false,
                    ),
                    409,
                    "stale family rename",
                );
                rejected(
                    registry.relocate(
                        &family.primary.uri,
                        "archive/stale.md",
                        &family.primary.version,
                        &old_signature,
                        false,
                        false,
                    ),
                    409,
                    "stale family move",
                );
                rejected(
                    registry.delete(
                        &family.primary.uri,
                        &family.primary.version,
                        &old_signature,
                        false,
                    ),
                    409,
                    "stale family delete",
                );
                complete_family(&registry, &paths, &bytes, &id);
                assert!(!vault.root.join("docs/stale.md").exists());
                assert!(!vault.root.join("archive/stale.md").exists());
                assert!(
                    registry.list_trash("default").unwrap()["items"]
                        .as_array()
                        .unwrap()
                        .is_empty()
                );

                let renamed = [
                    format!("docs/renamed {name}.md"),
                    format!("docs/renamed {name}.en.md"),
                ];
                for collision in 0..2 {
                    fs::write(vault.root.join(&renamed[collision]), incumbent).unwrap();
                    rejected(
                        registry.rename(
                            &family.primary.uri,
                            &format!("renamed {name}.md"),
                            &family.primary.version,
                            &family.signature(),
                            false,
                        ),
                        409,
                        "occupied family rename",
                    );
                    complete_family(&registry, &paths, &bytes, &id);
                    exact_bytes(&registry, &vault.root, &renamed[collision], incumbent);
                    assert!(!vault.root.join(&renamed[1 - collision]).exists());
                    fs::remove_file(vault.root.join(&renamed[collision])).unwrap();
                }
                let actor_index = usize::from(source_language == "zh");
                let actor = registry
                    .document(&resource_uri("default", &paths[actor_index]))
                    .unwrap();
                let renamed_result = registry
                    .rename(
                        &actor.uri,
                        &format!("renamed {name}.md"),
                        &actor.version,
                        &family.signature(),
                        false,
                    )
                    .unwrap();
                for path in &paths {
                    assert!(!vault.root.join(path).exists());
                }
                paths = renamed;
                assert_eq!(
                    renamed_result["uri"],
                    resource_uri("default", &paths[actor_index])
                );
                let family = complete_family(&registry, &paths, &bytes, &id);
                let moved = [
                    format!("archive/renamed {name}.md"),
                    format!("archive/renamed {name}.en.md"),
                ];
                for collision in 0..2 {
                    fs::write(vault.root.join(&moved[collision]), incumbent).unwrap();
                    rejected(
                        registry.relocate(
                            &family.primary.uri,
                            &moved[0],
                            &family.primary.version,
                            &family.signature(),
                            false,
                            false,
                        ),
                        409,
                        "occupied family move",
                    );
                    complete_family(&registry, &paths, &bytes, &id);
                    exact_bytes(&registry, &vault.root, &moved[collision], incumbent);
                    assert!(!vault.root.join(&moved[1 - collision]).exists());
                    fs::remove_file(vault.root.join(&moved[collision])).unwrap();
                }
                let actor = registry
                    .document(&resource_uri("default", &paths[actor_index]))
                    .unwrap();
                let moved_result = registry
                    .relocate(
                        &actor.uri,
                        &moved[actor_index],
                        &actor.version,
                        &family.signature(),
                        false,
                        false,
                    )
                    .unwrap();
                for path in &paths {
                    assert!(!vault.root.join(path).exists());
                }
                paths = moved;
                assert_eq!(
                    moved_result["uri"],
                    resource_uri("default", &paths[actor_index])
                );
                let family = complete_family(&registry, &paths, &bytes, &id);
                let actor = registry
                    .document(&resource_uri("default", &paths[actor_index]))
                    .unwrap();
                let receipt = registry
                    .delete(&actor.uri, &actor.version, &family.signature(), false)
                    .unwrap();
                for path in &paths {
                    assert!(!vault.root.join(path).exists());
                }
                assert_eq!(
                    registry.list_documents("default", "", 0, 20).unwrap()["total"],
                    0
                );
                let listing = registry.list_trash("default").unwrap();
                assert_eq!(listing["items"].as_array().unwrap().len(), 1);
                assert_eq!(listing["items"][0]["path"], paths[0]);
                let entry_id = receipt["entry_id"].as_str().unwrap();
                let version = receipt["version"].as_str().unwrap();
                for collision in 0..2 {
                    fs::write(vault.root.join(&paths[collision]), incumbent).unwrap();
                    rejected(
                        registry.restore_trash("default", entry_id, version, false),
                        409,
                        "occupied family restore",
                    );
                    exact_bytes(&registry, &vault.root, &paths[collision], incumbent);
                    assert!(!vault.root.join(&paths[1 - collision]).exists());
                    assert_eq!(
                        registry.list_trash("default").unwrap()["items"][0]["version"],
                        version
                    );
                    fs::remove_file(vault.root.join(&paths[collision])).unwrap();
                }
                rejected(
                    registry.restore_trash("default", entry_id, "stale", false),
                    409,
                    "stale family restore",
                );
                for path in &paths {
                    assert!(!vault.root.join(path).exists());
                }
                registry
                    .restore_trash("default", entry_id, version, false)
                    .unwrap();
                complete_family(&registry, &paths, &bytes, &id);
                assert!(
                    registry.list_trash("default").unwrap()["items"]
                        .as_array()
                        .unwrap()
                        .is_empty()
                );
                assert_eq!(
                    registry.list_documents("default", "", 0, 20).unwrap()["total"],
                    1
                );
                assert_eq!(
                    registry.search("zhneedle", "default", 20, 0).unwrap()["results"][0]["uri"],
                    resource_uri("default", &paths[0])
                );
                assert_eq!(
                    registry.search("enneedle", "default", 20, 0).unwrap()["total"],
                    0
                );
            }
        }
    }
}

#[test]
fn generated_external_renames_and_deletions_leave_surviving_languages_discoverable() {
    for name in ["plain", "中文 空格", "emoji😀+100%"] {
        for source_language in LANGUAGES {
            let (_directory, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            let original = registry
                .create(
                    "default",
                    "Original",
                    "Original body.",
                    Metadata::new(),
                    name,
                    "docs",
                )
                .unwrap();
            let target_language = if source_language == "zh" { "en" } else { "zh" };
            let translated = registry
                .create_language(
                    &original.uri,
                    target_language,
                    "Translation body.",
                    &original.version,
                    source_language,
                    "Translation",
                )
                .unwrap();
            let family = registry.family(&translated.uri).unwrap();
            let id = family.primary.metadata["coral_note_id"]
                .as_str()
                .unwrap()
                .to_owned();
            let primary = family.primary;
            let english = family
                .versions
                .iter()
                .find(|document| document.language() == "en")
                .unwrap()
                .clone();
            let manual = format!("docs/manual {name}.md");
            fs::rename(vault.root.join(&primary.relative), vault.root.join(&manual)).unwrap();
            let current = registry.family(&english.uri).unwrap();
            assert_eq!(current.primary.uri, resource_uri("default", &manual));
            assert_eq!(current.versions.len(), 2);
            assert_eq!(
                registry.list_documents("default", "", 0, 20).unwrap()["total"],
                1
            );
            fs::remove_file(vault.root.join(&manual)).unwrap();
            let surviving = registry.family(&english.uri).unwrap();
            assert!(surviving.grouped);
            assert!(surviving.issue.is_empty());
            assert_eq!(surviving.primary.uri, english.uri);
            assert_eq!(surviving.versions.len(), 1);
            exact_bytes(
                &registry,
                &vault.root,
                &english.relative,
                english.raw.as_bytes(),
            );
            let ordinary = registry
                .create(
                    "default",
                    "Separate",
                    "Independent English-looking note.",
                    Metadata::new(),
                    &format!("{name}.ordinary.en"),
                    "docs",
                )
                .unwrap();
            let separate = registry.family(&ordinary.uri).unwrap();
            assert!(!separate.grouped);
            assert_eq!(separate.versions.len(), 1);
            let restored = registry
                .create_language(
                    &english.uri,
                    "zh",
                    "Replacement Chinese body.",
                    &english.version,
                    "en",
                    "中文版本",
                )
                .unwrap();
            let english_after = registry.document(&english.uri).unwrap();
            assert_eq!(&*english_after.body, &*english.body);
            assert_eq!(english_after.metadata["coral_note_id"], id);
            assert_eq!(restored.metadata["coral_note_id"], id);
            assert_eq!(&*restored.body, "Replacement Chinese body.");
            let paths = [restored.relative.clone(), english.relative.clone()];
            let bytes = [
                restored.raw.as_bytes().to_vec(),
                english_after.raw.as_bytes().to_vec(),
            ];
            complete_family(&registry, &paths, &bytes, &id);
            assert_eq!(
                registry.list_documents("default", "", 0, 20).unwrap()["total"],
                2
            );
            exact_bytes(
                &registry,
                &vault.root,
                &ordinary.relative,
                ordinary.raw.as_bytes(),
            );
        }
    }
}

#[test]
fn generated_paragraph_indentation_keeps_english_defaults_and_explicit_settings() {
    assert_eq!(
        markdown::render("默认段落。", &[], None, &Metadata::new()).html,
        "<p>默认段落。</p>\n"
    );
    let paragraphs = [
        "First paragraph.",
        "Second paragraph.",
        "Third paragraph.",
        "中文正文。",
        "Unicode prose 😀.",
    ];
    for (language, default_indent) in [(None, false), (Some("zh"), false), (Some("en"), true)] {
        for (setting, indented) in [
            (None, default_indent),
            (Some(json!("none")), false),
            (Some(json!(false)), false),
            (Some(json!(0)), false),
            (Some(json!(true)), false),
            (Some(json!(2)), false),
            (Some(json!(null)), false),
            (Some(json!("2EM")), false),
            (Some(json!("2em; color:red")), false),
            (Some(json!({"value": "2em"})), false),
            (Some(json!("2em")), true),
        ] {
            let mut metadata = Metadata::new();
            if let Some(language) = language {
                metadata.insert("coral_language".into(), language.into());
            }
            if let Some(setting) = setting {
                metadata.insert("paragraph_indent".into(), setting);
            }
            let prose = r#"# 标题

标题后的正文。

## 小节

正文含 **强调**、[链接](https://example.com)与 $x_i$。

![图](pixel.png)

*图 1：图片说明。*

图 1：这里是独立的叙述，已经离开图片。

![图](pixel.png)

图 1.2 是正文讨论，不是图注。

[![链接图片](pixel.png)](https://example.com)

Figure 2: Linked image.

图 2 展示了普通叙述。

```html
<figure><figcaption>图内说明</figcaption></figure>
```

**图三：图表说明。**

| 项目 | 说明 |
| --- | --- |
| 甲 | 表内文字 |

表 1：表格说明。

- 项目

  列表内段落。

> 引用内段落。

$$
x = 1
$$

$x_i$

`const x = 1`

```text
代码原文
```
"#;
            for newline in ["\n", "\r\n"] {
                let rendered =
                    markdown::render(&prose.replace('\n', newline), &[], None, &metadata);
                assert_eq!(
                    rendered.html.matches("class=\"paragraph-indent\"").count(),
                    if indented { 5 } else { 0 },
                    "{metadata:?}: {}",
                    rendered.html
                );
                let opening = if indented {
                    "<p class=\"paragraph-indent\">"
                } else {
                    "<p>"
                };
                for paragraph in [
                    "标题后的正文。",
                    "图 1：这里是独立的叙述，已经离开图片。",
                    "图 2 展示了普通叙述。",
                    "图 1.2 是正文讨论，不是图注。",
                ] {
                    assert!(rendered.html.contains(&format!("{opening}{paragraph}</p>")));
                }
                assert!(rendered.html.contains(&format!("{opening}正文含 <strong>强调</strong>、<a href=\"https://example.com\">链接</a>与 <span class=\"math-expression\" data-tex=\"x_i\">x_i</span>。</p>")));
                for caption in [
                    "<em>图 1：图片说明。</em>",
                    "Figure 2: Linked image.",
                    "<strong>图三：图表说明。</strong>",
                    "表 1：表格说明。",
                ] {
                    assert!(rendered.html.contains(&format!("<p>{caption}</p>")));
                }
                for nested in ["列表内段落。", "引用内段落。"] {
                    assert!(rendered.html.contains(&format!("<p>{nested}</p>")));
                }
            }
            for count in [1, 2, 5] {
                for newline in ["\n", "\r\n"] {
                    let body = format!(
                        "# English\n\n{}\n\n- List item\n\n> Quoted paragraph.\n\n![Image](image.png)\n\nFigure 1: Caption.",
                        paragraphs[..count].join("\n\n")
                    )
                    .replace('\n', newline);
                    let rendered = markdown::render(&body, &[], None, &metadata);
                    assert_eq!(
                        rendered.html.matches("class=\"paragraph-indent\"").count(),
                        if indented { count } else { 0 },
                        "{metadata:?}, count={count}, newline={newline:?}: {}",
                        rendered.html
                    );
                    let opening = if indented {
                        "<p class=\"paragraph-indent\">"
                    } else {
                        "<p>"
                    };
                    for paragraph in &paragraphs[..count] {
                        assert!(
                            rendered.html.contains(&format!("{opening}{paragraph}</p>")),
                            "{metadata:?}: {}",
                            rendered.html
                        );
                    }
                    for plain in ["Quoted paragraph.", "Figure 1: Caption."] {
                        assert!(rendered.html.contains(&format!("<p>{plain}</p>")));
                    }
                }
            }
        }
    }
}

#[test]
fn generated_english_versions_persist_settings_without_changing_source_formatting() {
    for source_setting in [None, Some("none"), Some("2em")] {
        for (setting, expected) in [
            (None, json!("2em")),
            (Some("none"), json!("none")),
            (Some("false"), json!(false)),
            (Some("0"), json!(0)),
            (Some("2em"), json!("2em")),
        ] {
            for newline in ["\n", "\r\n"] {
                let (directory, registry) = fixture();
                let mut metadata = Metadata::new();
                if let Some(value) = source_setting {
                    metadata.insert("paragraph_indent".into(), value.into());
                }
                let source = registry
                    .create("default", "Source", "Chinese paragraph.", metadata, "", "")
                    .unwrap();
                let body = "# English\n\nEnglish paragraph.".replace('\n', newline);
                let content = setting.map_or_else(
                    || body.clone(),
                    |value| {
                        format!("---{newline}paragraph_indent: {value}{newline}---{newline}{body}")
                    },
                );
                let english = registry
                    .create_language(
                        &source.uri,
                        "en",
                        &content,
                        &source.version,
                        "zh",
                        "English",
                    )
                    .unwrap();
                assert_eq!(english.metadata["paragraph_indent"], expected);
                assert_eq!(&*english.body, body);
                let fresh = Registry::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let persisted = fresh.document(&english.uri).unwrap();
                assert_eq!(persisted.metadata["paragraph_indent"], expected);
                assert_eq!(&*persisted.body, body);
                let current = fresh.document(&source.uri).unwrap();
                assert_eq!(&*current.body, &*source.body);
                assert_eq!(
                    current.metadata.get("paragraph_indent"),
                    source.metadata.get("paragraph_indent")
                );
                let vault = fresh.vault("default").unwrap();
                assert_eq!(
                    fs::read(vault.root.join(&persisted.relative)).unwrap(),
                    persisted.raw.as_bytes()
                );
            }
        }
    }
}
