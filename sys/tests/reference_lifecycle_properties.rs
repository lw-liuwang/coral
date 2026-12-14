#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use coral::{
    config::{Config, VaultConfig},
    content::{MAX_FILE_BYTES, Metadata, resource_uri},
    markdown,
    relocation::source_destinations,
    vault::{Family, Registry},
    web::App,
};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

fn seed_name(seed: &str) -> String {
    let alphabet: Vec<_> = "aAz09 _-中文😀!()+%#".chars().collect();
    let mut name = String::from("n");
    name.extend(
        seed.bytes()
            .map(|byte| alphabet[byte as usize % alphabet.len()]),
    );
    name.push('z');
    name
}

fn put(root: &Path, relative: &str, bytes: impl AsRef<[u8]>) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

fn file_tree(root: &Path) -> BTreeMap<std::path::PathBuf, Option<Vec<u8>>> {
    fn visit(
        root: &Path,
        directory: &Path,
        entries: &mut BTreeMap<std::path::PathBuf, Option<Vec<u8>>>,
    ) {
        for entry in fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            let content = if path.is_dir() {
                None
            } else {
                Some(fs::read(&path).unwrap())
            };
            entries.insert(path.strip_prefix(root).unwrap().to_owned(), content);
            if path.is_dir() {
                visit(root, &path, entries);
            }
        }
    }
    let mut entries = BTreeMap::new();
    visit(root, root, &mut entries);
    entries
}

fn exact(registry: &Registry, relative: &str, expected: &[u8]) {
    let root = registry.vault("default").unwrap().root;
    assert_eq!(fs::read(root.join(relative)).unwrap(), expected);
    assert_eq!(
        registry
            .download(&resource_uri("default", relative))
            .unwrap()
            .0,
        expected
    );
}

#[cfg(unix)]
#[test]
fn ordinary_relocations_ignore_unrelated_unreadable_directories() {
    use std::os::unix::fs::PermissionsExt;

    struct RestorePermissions(std::path::PathBuf, fs::Permissions);

    impl Drop for RestorePermissions {
        fn drop(&mut self) {
            let _ = fs::set_permissions(&self.0, self.1.clone());
        }
    }

    for raw in [
        "# Ordinary note",
        "\u{feff}---\r\ntitle: Original\r\n---\r\n中文 😀\r\n",
    ] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        put(&root, "ordinary.md", raw);
        fs::create_dir(root.join("archive")).unwrap();
        let blocked = root.join("blocked");
        fs::create_dir(&blocked).unwrap();
        let restore = RestorePermissions(
            blocked.clone(),
            fs::metadata(&blocked).unwrap().permissions(),
        );
        fs::set_permissions(&blocked, fs::Permissions::from_mode(0o0)).unwrap();
        assert_eq!(
            fs::read_dir(&blocked).err().unwrap().kind(),
            std::io::ErrorKind::PermissionDenied
        );
        assert!(registry.scan("default").is_err());
        let original = registry
            .document(&resource_uri("default", "ordinary.md"))
            .unwrap();
        let renamed = registry
            .rename(&original.uri, "renamed.md", &original.version, "", false)
            .unwrap();
        let moved = registry
            .relocate(
                renamed["uri"].as_str().unwrap(),
                "archive/renamed.md",
                &original.version,
                "",
                false,
                false,
            )
            .unwrap();
        exact(&registry, "archive/renamed.md", raw.as_bytes());
        registry
            .delete(moved["uri"].as_str().unwrap(), &original.version, "", false)
            .unwrap();
        assert!(!root.join("archive/renamed.md").exists());
        assert_eq!(
            registry.list_trash("default").unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        drop(restore);
    }
}

#[cfg(unix)]
#[test]
fn grouped_relocations_require_a_readable_language_inventory() {
    use std::os::unix::fs::PermissionsExt;

    struct RestorePermissions(std::path::PathBuf, fs::Permissions);

    impl Drop for RestorePermissions {
        fn drop(&mut self) {
            let _ = fs::set_permissions(&self.0, self.1.clone());
        }
    }

    for update_links in [false, true] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        let original = registry
            .create(
                "default",
                "Grouped",
                "# Grouped",
                Metadata::new(),
                "grouped",
                "",
            )
            .unwrap();
        let english = registry
            .create_language(
                &original.uri,
                "en",
                "# English",
                &original.version,
                "zh",
                "",
            )
            .unwrap();
        let primary = registry.document(&original.uri).unwrap();
        fs::create_dir(root.join("archive")).unwrap();
        let blocked = root.join("unreadable");
        fs::create_dir(&blocked).unwrap();
        let restore = RestorePermissions(
            blocked.clone(),
            fs::metadata(&blocked).unwrap().permissions(),
        );
        fs::set_permissions(&blocked, fs::Permissions::from_mode(0o0)).unwrap();
        assert_eq!(
            fs::read_dir(&blocked).err().unwrap().kind(),
            std::io::ErrorKind::PermissionDenied
        );
        let updated = registry
            .update(
                &english.uri,
                "# English updated independently",
                &english.version,
            )
            .unwrap();
        assert!(updated.language_info_incomplete);
        for destination in [english.relative.as_str(), "archive/grouped.en.md"] {
            let error = registry
                .relocate(
                    &updated.uri,
                    destination,
                    &updated.version,
                    "",
                    update_links,
                    false,
                )
                .unwrap_err();
            assert_eq!(error.status, 404);
            assert!(error.message.contains("无法读取知识库目录"));
        }
        assert!(
            registry
                .rename(&updated.uri, "new.md", &updated.version, "", update_links)
                .is_err()
        );
        exact(&registry, &primary.relative, primary.raw.as_bytes());
        exact(&registry, &updated.relative, updated.raw.as_bytes());
        assert_eq!(
            updated.metadata["coral_note_id"],
            english.metadata["coral_note_id"]
        );
        assert_eq!(fs::read_dir(root.join("archive")).unwrap().count(), 0);
        assert!(!root.join("new.md").exists());
        assert!(!root.join("new.en.md").exists());
        drop(restore);
    }
}

#[test]
fn native_relocations_refuse_file_destinations_before_writing() {
    for name in ["note", "中文 😀"] {
        for update_links in [false, true] {
            let (_directory, registry) = fixture();
            let root = registry.vault("default").unwrap().root;
            let relative = format!("docs/{name}.md");
            put(&root, &relative, b"# Original");
            put(&root, "occupied", [0, 255, 13, 10]);
            let document = registry
                .document(&resource_uri("default", &relative))
                .unwrap();
            let before = file_tree(&root);
            let error = registry.call_tool("move_document", &json!({"uri": document.uri, "directory": "occupied", "version": document.version, "update_links": update_links})).unwrap_err();
            assert_eq!(error.status, 400);
            assert_eq!(error.message, "目标位置不是文件夹");
            assert_eq!(file_tree(&root), before);
        }
    }
}

#[test]
fn generated_native_relocation_reports_match_changed_bytes_and_no_op_results() {
    for ending in ["\n", "\r\n"] {
        for (name, target) in [
            ("note", "note"),
            ("中文 😀", "%E4%B8%AD%E6%96%87%20%F0%9F%98%80"),
            ("percent%20", "percent%2520"),
        ] {
            for no_op in [false, true] {
                let (_directory, registry) = fixture();
                let root = registry.vault("default").unwrap().root;
                let relative = format!("docs/{name}.md");
                put(&root, &relative, format!("# Note{ending}"));
                let source = format!("[note](docs/{target}.md){ending}");
                put(&root, "source.md", &source);
                fs::create_dir(root.join("archive")).unwrap();
                let document = registry
                    .document(&resource_uri("default", &relative))
                    .unwrap();
                let destination = if no_op {
                    relative.clone()
                } else {
                    format!("archive/{name}.md")
                };
                let result = registry
                    .relocate(
                        &document.uri,
                        &destination,
                        &document.version,
                        "",
                        true,
                        false,
                    )
                    .unwrap();
                let operation = result["operation_id"].as_str().unwrap();
                let updated = if no_op {
                    exact(&registry, "source.md", source.as_bytes());
                    vec![]
                } else {
                    let expected = format!("[note](archive/{target}.md){ending}");
                    exact(&registry, "source.md", expected.as_bytes());
                    vec![
                        json!({"uri": resource_uri("default", "source.md"), "version": format!("{:x}", Sha256::digest(expected.as_bytes()))}),
                    ]
                };
                let expected = json!({"operation_id": operation, "updated_documents": updated, "unresolved_links": []});
                assert_eq!(registry.report("default", operation).unwrap(), expected);
                for key in ["operation_id", "updated_documents", "unresolved_links"] {
                    assert_eq!(result[key], expected[key]);
                }
                assert_eq!(
                    registry
                        .report("default", "invalid-uuid")
                        .unwrap_err()
                        .status,
                    400
                );
                assert_eq!(result["uri"], resource_uri("default", &destination));
                exact(&registry, &destination, document.raw.as_bytes());
            }
        }
    }
}

fn conflict<T>(result: coral::Result<T>) {
    match result {
        Err(error) => assert_eq!(error.status, 409),
        Ok(_) => panic!("conflicting operation succeeded"),
    }
}

fn family_bytes(
    registry: &Registry,
    uri: &str,
    group: &Value,
    directory: &str,
    expected: &BTreeMap<String, Vec<u8>>,
) -> Family {
    let family = registry.family(uri).unwrap();
    assert!(family.grouped);
    assert!(family.issue.is_empty());
    assert_eq!(family.versions.len(), 2);
    assert_eq!(family.primary.metadata["coral_language"], "zh");
    let mut seen = BTreeSet::new();
    for member in &family.versions {
        let language = member.metadata["coral_language"].as_str().unwrap();
        assert!(seen.insert(language));
        assert_eq!(&member.metadata["coral_note_id"], group);
        assert_eq!(
            Path::new(&member.relative).parent().unwrap(),
            Path::new(directory)
        );
        exact(registry, &member.relative, &expected[language]);
    }
    family
}

#[test]
fn generated_plain_seed_lifecycles_keep_updates_and_recovery_bytes() {
    for (seed, first, second) in [("spaces + %", "original😀", "updated中文"), ("", "", "")] {
        let (_directory, registry) = fixture();
        let stem = seed_name(seed);
        let original = registry
            .create(
                "default",
                "Original title",
                &format!("First\n{first}"),
                json!({"custom":"kept"}).as_object().unwrap().clone(),
                &stem,
                "",
            )
            .unwrap();
        let duplicate = registry
            .create(
                "default",
                "Duplicate",
                "separate bytes",
                Metadata::new(),
                &stem,
                "",
            )
            .unwrap();
        assert_ne!(duplicate.uri, original.uri);
        exact(&registry, &original.relative, original.raw.as_bytes());
        let updated = registry
            .update(
                &original.uri,
                &format!("Second\n{second}"),
                &original.version,
            )
            .unwrap();
        assert_eq!(updated.metadata["custom"], "kept");
        conflict(registry.update(&original.uri, "stale update", &original.version));
        registry.create_directory("default", "", "archive").unwrap();
        let destination = format!(
            "archive/{}",
            Path::new(&updated.relative)
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
        );
        conflict(registry.relocate(
            &updated.uri,
            &destination,
            &original.version,
            "",
            false,
            false,
        ));
        let moved = registry
            .relocate(
                &updated.uri,
                &destination,
                &updated.version,
                "",
                false,
                false,
            )
            .unwrap();
        let moved_uri = moved["uri"].as_str().unwrap();
        exact(&registry, &destination, updated.raw.as_bytes());
        conflict(registry.delete(moved_uri, &original.version, "", false));
        let receipt = registry
            .delete(moved_uri, moved["version"].as_str().unwrap(), "", false)
            .unwrap();
        let incumbent = registry
            .create(
                "default",
                "Incumbent",
                "do not overwrite",
                Metadata::new(),
                &stem,
                "archive",
            )
            .unwrap();
        assert_eq!(incumbent.uri, moved_uri);
        let id = receipt["entry_id"].as_str().unwrap();
        let version = receipt["version"].as_str().unwrap();
        conflict(registry.restore_trash("default", id, version, false));
        exact(&registry, &incumbent.relative, incumbent.raw.as_bytes());
        conflict(registry.restore_trash("default", id, "stale", false));
        registry
            .delete(&incumbent.uri, &incumbent.version, "", false)
            .unwrap();
        registry
            .restore_trash("default", id, version, false)
            .unwrap();
        exact(&registry, &destination, updated.raw.as_bytes());
        exact(&registry, &duplicate.relative, duplicate.raw.as_bytes());
    }
}

#[test]
fn generated_bilingual_seed_lifecycles_keep_family_identity_and_ordinary_notes() {
    for (seed, body) in [("中文 % +", "source😀"), ("", "")] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        let stem = seed_name(seed);
        let original = registry
            .create(
                "default",
                "Chinese",
                &format!("Chinese body\n{body}"),
                json!({"custom":seed}).as_object().unwrap().clone(),
                &stem,
                "docs",
            )
            .unwrap();
        let english = registry
            .create_language(
                &original.uri,
                "en",
                &format!("English body\n{body}"),
                &original.version,
                "zh",
                "English",
            )
            .unwrap();
        let family = registry.family(&english.uri).unwrap();
        let group = family.primary.metadata["coral_note_id"].clone();
        let expected: BTreeMap<_, _> = family
            .versions
            .iter()
            .map(|member| (member.language().to_owned(), member.raw.as_bytes().to_vec()))
            .collect();
        let ordinary = format!("Independent ordinary English file\n{body}");
        put(&root, "docs/ordinary.en.md", &ordinary);
        conflict(registry.delete(&original.uri, &original.version, "", false));
        put(&root, "docs/taken.en.md", b"incumbent translation");
        conflict(registry.rename(
            &family.primary.uri,
            "taken.md",
            &family.primary.version,
            &family.signature(),
            false,
        ));
        family_bytes(&registry, &original.uri, &group, "docs", &expected);
        exact(&registry, "docs/taken.en.md", b"incumbent translation");
        assert!(!root.join("docs/taken.md").exists());
        let renamed = registry
            .rename(
                &family.primary.uri,
                &format!("renamed-{stem}.md"),
                &family.primary.version,
                &family.signature(),
                false,
            )
            .unwrap();
        let family = family_bytes(
            &registry,
            renamed["uri"].as_str().unwrap(),
            &group,
            "docs",
            &expected,
        );
        registry.create_directory("default", "", "archive").unwrap();
        let secondary = format!(
            "archive/{}",
            Path::new(
                &family
                    .versions
                    .iter()
                    .find(|member| member.language() == "en")
                    .unwrap()
                    .relative
            )
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
        );
        let destination = format!(
            "archive/{}",
            Path::new(&family.primary.relative)
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
        );
        put(&root, &secondary, b"incumbent destination");
        conflict(registry.relocate(
            &family.primary.uri,
            &destination,
            &family.primary.version,
            &family.signature(),
            false,
            false,
        ));
        family_bytes(&registry, &family.primary.uri, &group, "docs", &expected);
        exact(&registry, &secondary, b"incumbent destination");
        fs::remove_file(root.join(&secondary)).unwrap();
        let moved = registry
            .relocate(
                &family.primary.uri,
                &destination,
                &family.primary.version,
                &family.signature(),
                false,
                false,
            )
            .unwrap();
        let family = family_bytes(
            &registry,
            moved["uri"].as_str().unwrap(),
            &group,
            "archive",
            &expected,
        );
        let receipt = registry
            .delete(
                &family.primary.uri,
                &family.primary.version,
                &family.signature(),
                false,
            )
            .unwrap();
        for member in &family.versions {
            assert!(registry.document(&member.uri).is_err());
        }
        put(&root, &destination, b"restore must not overwrite");
        let id = receipt["entry_id"].as_str().unwrap();
        let version = receipt["version"].as_str().unwrap();
        conflict(registry.restore_trash("default", id, version, false));
        exact(&registry, &destination, b"restore must not overwrite");
        assert!(!root.join(&secondary).exists());
        fs::remove_file(root.join(&destination)).unwrap();
        conflict(registry.restore_trash("default", id, "stale", false));
        registry
            .restore_trash("default", id, version, false)
            .unwrap();
        family_bytes(&registry, &family.primary.uri, &group, "archive", &expected);
        exact(&registry, "docs/ordinary.en.md", ordinary.as_bytes());
        let ordinary_family = registry
            .family(&resource_uri("default", "docs/ordinary.en.md"))
            .unwrap();
        assert!(!ordinary_family.grouped);
        assert_eq!(ordinary_family.versions.len(), 1);
    }
}

fn search_uris(registry: &Registry, query: &str) -> BTreeSet<String> {
    registry.search(query, "default", 100, 0).unwrap()["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|result| result["uri"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn generated_conjunctions_keep_result_sets_under_query_transformations() {
    for noise in [b"noise".as_slice(), "中文😀".as_bytes(), b"\xff\0noise"] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        let padding = format!("noise{:x}", Sha256::digest(noise));
        for (index, body) in [
            "alpha beta café 中文",
            "alpha gamma",
            "beta café",
            "gamma 中文",
        ]
        .iter()
        .enumerate()
        {
            put(
                &root,
                &format!("note-{index}.md"),
                format!("{body}\n{padding}"),
            );
        }
        let registry = registry.scoped(true);
        for (left, right, indices) in [
            ("alpha", "beta", vec![0]),
            ("alpha", "cafe", vec![0]),
            ("beta", "cafe", vec![0, 2]),
            ("gamma", "中文", vec![3]),
        ] {
            let expected: BTreeSet<_> = indices
                .into_iter()
                .map(|index| resource_uri("default", &format!("note-{index}.md")))
                .collect();
            let conjunction = search_uris(&registry, &format!("{left} {right}"));
            assert_eq!(conjunction, expected);
            assert!(conjunction.is_subset(&search_uris(&registry, left)));
            for query in [
                format!("{right} {left}"),
                format!("\t{}  \n{}\t", left.to_uppercase(), right.to_uppercase()),
                format!("{left} {right} {left}"),
            ] {
                assert_eq!(search_uris(&registry, &query), expected);
            }
        }
        assert_eq!(
            search_uris(&registry, "CAFÉ"),
            [
                resource_uri("default", "note-0.md"),
                resource_uri("default", "note-2.md")
            ]
            .into()
        );
    }
}

#[test]
fn generated_relocation_seeds_keep_opaque_source_and_ordinary_language_names() {
    for (seed, payload) in [("中文 % +", "opaque payload"), ("", "")] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        let relative = format!("docs/{}.md", seed_name(seed));
        let old_uri = resource_uri("default", &relative);
        let padding: String = payload.bytes().map(|byte| format!("{byte:02x}")).collect();
        let raw = format!("Target\n{padding}");
        put(&root, &relative, &raw);
        put(&root, "docs/image.png", b"exact image bytes");
        let old_target = format!("[![Alt](docs/image.png)](<{old_uri}> \"opaque <{old_uri}>\")");
        let opaque = format!(
            "`{old_target}`\n\n```text\n{old_target}\n```\n\n```html\n<a href=\"{old_uri}\">{old_target}</a>\n```\n\n<div>{old_target}</div>\n"
        );
        let front = format!("---\ntitle: Reference\nreference: {old_uri}\n---\n");
        put(
            &root,
            "reference.md",
            format!("{front}{old_target}\n\n{opaque}"),
        );
        let ordinary = format!("Independent language-looking note\n{padding}");
        put(&root, "ordinary.en.md", &ordinary);
        let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
        registry
            .relocate(&entry.uri, "archive", &entry.version, "", true, false)
            .unwrap();
        let destination = format!(
            "archive/{}",
            Path::new(&relative).file_name().unwrap().to_str().unwrap()
        );
        let moved_uri = resource_uri("default", &destination);
        let new_target =
            format!("[![Alt](archive/image.png)](<{moved_uri}> \"opaque <{old_uri}>\")");
        exact(
            &registry,
            "reference.md",
            format!("{front}{new_target}\n\n{opaque}").as_bytes(),
        );
        exact(&registry, &destination, raw.as_bytes());
        assert_eq!(
            fs::read(root.join("archive/image.png")).unwrap(),
            b"exact image bytes"
        );
        exact(&registry, "ordinary.en.md", ordinary.as_bytes());
        let family = registry
            .family(&resource_uri("default", "ordinary.en.md"))
            .unwrap();
        assert!(!family.grouped);
        assert_eq!(family.versions.len(), 1);
    }
}

#[test]
fn generated_directory_relocations_keep_original_reference_and_opaque_examples() {
    let cases = [
        (
            "[inline](docs/note.md#part \"Title\")\n[ref][n]\n\n[n]: <docs/note.md#part> \"Title\"",
            "[inline](new%20docs/note.md#part \"Title\")\n[ref][n]\n\n[n]: <new%20docs/note.md#part> \"Title\"",
        ),
        (
            r#"[![Alt](docs/assets/pixel.png)](docs/note.md#part\!)"#,
            r#"[![Alt](new%20docs/assets/pixel.png)](new%20docs/note.md#part\!)"#,
        ),
        (
            "> [quoted](docs/note.md)\n\n- [list](docs/note.md)\n\n![ref][image]\n\n[image]: docs/assets/pixel.png \"Image\"",
            "> [quoted](new%20docs/note.md)\n\n- [list](new%20docs/note.md)\n\n![ref][image]\n\n[image]: new%20docs/assets/pixel.png \"Image\"",
        ),
        (
            "---\nreference: docs/note.md\n---\n[normal](docs/note.md)\n```md\n[code](docs/note.md)\n```\n",
            "---\nreference: docs/note.md\n---\n[normal](new%20docs/note.md)\n```md\n[code](docs/note.md)\n```\n",
        ),
        (
            "<em><em>nested</em>[inline HTML](docs/note.md)</em>\n\n    [indented code](docs/note.md)\n",
            "<em><em>nested</em>[inline HTML](docs/note.md)</em>\n\n    [indented code](docs/note.md)\n",
        ),
        (
            "<coral://vault/default/docs/note.md>",
            "<coral://vault/default/new%20docs/note.md>",
        ),
        (
            "[[docs/note#part|Shown]] ![[docs/assets/pixel.png|480]] [folder](coral://vault/default/docs)",
            "[[new docs/note#part|Shown]] ![[new docs/assets/pixel.png|480]] [folder](coral://vault/default/new%20docs)",
        ),
    ];
    for (source, expected) in cases {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        put(&root, "docs/note.md", b"# Note");
        put(&root, "docs/assets/pixel.png", b"pixel");
        put(&root, "source.md", source);
        let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
        registry
            .relocate(&entry.uri, "new docs", &entry.version, "", true, false)
            .unwrap();
        exact(&registry, "source.md", expected.as_bytes());
    }
}

#[test]
fn generated_ambiguous_relocations_keep_reference_identity_or_refuse_mutation() {
    for scenario in ["short name", "encoded collision", "unlocated reference"] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        let original = "---\naliases: [stable]\n---\n# Original";
        put(&root, "docs/old.md", original);
        put(&root, "archive/new.md", b"# Existing");
        let (source, destination) = match scenario {
            "encoded collision" => {
                put(&root, "docs/name%23part.md", b"# Literal");
                ("[[docs/old]]", "docs/name#part.md")
            }
            "unlocated reference" => (
                "> [note][n]\n>\n> [n]:\n>   docs/old.md\n",
                "archive/old.md",
            ),
            _ => ("[[old]] [[new]] [[stable]] [[missing]]", "docs/new.md"),
        };
        put(&root, "source.md", source);
        let document = registry
            .document(&resource_uri("default", "docs/old.md"))
            .unwrap();
        let before = file_tree(&root);
        let result = registry.relocate(
            &document.uri,
            destination,
            &document.version,
            "",
            true,
            false,
        );
        if scenario == "short name" {
            result.unwrap();
            exact(
                &registry,
                "source.md",
                b"[[docs/new]] [[archive/new]] [[stable]] [[missing]]",
            );
        } else {
            assert!(result.is_err(), "{scenario}");
            assert_eq!(file_tree(&root), before, "{scenario}");
            exact(&registry, "docs/old.md", original.as_bytes());
            exact(&registry, "source.md", source.as_bytes());
            assert!(!root.join(destination).exists());
        }
    }
}

#[test]
fn generated_unlocated_references_refuse_moves_despite_other_links_to_the_same_target() {
    for ending in ["\n", "\r\n"] {
        for image in [false, true] {
            for located_kind in ["inline", "reference", "wiki"] {
                for unknown_first in [false, true] {
                    let (_directory, registry) = fixture();
                    let root = registry.vault("default").unwrap().root;
                    put(&root, "docs/old.md", b"# Original");
                    put(&root, "docs/pixel.png", [0, 255, 13, 10]);
                    put(&root, "stay/keep.md", b"# Unchanged");
                    let target = if image {
                        "docs/pixel.png"
                    } else {
                        "docs/old.md"
                    };
                    let marker = if image { "!" } else { "" };
                    let located = match located_kind {
                        "reference" => format!(
                            "{marker}[located][good]\n{marker}[again][good]\n\n[good]: {target}\n"
                        ),
                        "wiki" => format!("{marker}[[{target}]]\n"),
                        _ => format!("{marker}[located]({target})\n"),
                    };
                    let unknown = format!(
                        "> [unchanged][keep]\n>\n> [keep]:\n>   stay/keep.md\n\n> {marker}[unlocated][n]\n> {marker}[again][n]\n>\n> [n]:\n>   {target}\n"
                    );
                    let source = if unknown_first {
                        format!("中文😀\n\n{unknown}\n{located}")
                    } else {
                        format!("中文😀\n\n{located}\n{unknown}")
                    }
                    .replace('\n', ending);
                    put(&root, "source.md", &source);
                    let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
                    let before = file_tree(&root);
                    conflict(registry.relocate(
                        &entry.uri,
                        "archive",
                        &entry.version,
                        "",
                        true,
                        false,
                    ));
                    assert_eq!(
                        file_tree(&root),
                        before,
                        "{located_kind}/{image}/{unknown_first}/{ending:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn generated_shared_reference_definitions_keep_live_uses_and_unaffected_bytes() {
    for ending in ["\n", "\r\n"] {
        for (source, expected) in [
            (
                "[link][n] ![image][n]\n\n[n]: docs/pixel.png#part\\!\n",
                "[link][n] ![image][n]\n\n[n]: archive/pixel.png#part\\!\n",
            ),
            (
                "![image][n] [link][n]\n\n[n]: docs/pixel.png#part\\!\n",
                "![image][n] [link][n]\n\n[n]: archive/pixel.png#part\\!\n",
            ),
            (
                "[link][n]\n\n[n]: docs/old.md\n\n> [n]:\n>   docs/old.md\n",
                "[link][n]\n\n[n]: archive/old.md\n\n> [n]:\n>   docs/old.md\n",
            ),
            (
                "[link][GOOD LABEL]\n\n[good label]: docs/old.md\n",
                "[link][GOOD LABEL]\n\n[good label]: archive/old.md\n",
            ),
            (
                "[link][n]\n\n[n]: docs/a\\!b.md#part\\!\n",
                "[link][n]\n\n[n]: archive/a%21b.md#part\\!\n",
            ),
            (
                "[link][n]\n\n[n]: docs/a&amp;b.md#part&#33;\n",
                "[link][n]\n\n[n]: archive/a%26b.md#part&#33;\n",
            ),
            (
                "> [unchanged][keep]\n>\n> [keep]:\n>   stay/keep.md\n\n[located](docs/old.md)\n\n> [unused]:\n>   docs/old.md\n",
                "> [unchanged][keep]\n>\n> [keep]:\n>   stay/keep.md\n\n[located](archive/old.md)\n\n> [unused]:\n>   docs/old.md\n",
            ),
        ] {
            let (_directory, registry) = fixture();
            let root = registry.vault("default").unwrap().root;
            for relative in ["docs/old.md", "docs/a!b.md", "docs/a&b.md", "stay/keep.md"] {
                put(&root, relative, format!("# {relative}"));
            }
            put(&root, "docs/pixel.png", [0, 255, 13, 10]);
            put(&root, "source.md", source.replace('\n', ending));
            let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
            registry
                .relocate(&entry.uri, "archive", &entry.version, "", true, false)
                .unwrap();
            exact(
                &registry,
                "source.md",
                expected.replace('\n', ending).as_bytes(),
            );
            assert_eq!(
                fs::read(root.join("archive/pixel.png")).unwrap(),
                [0, 255, 13, 10]
            );
            exact(&registry, "stay/keep.md", b"# stay/keep.md");
            assert!(!root.join("docs").exists());
        }
    }
}

#[test]
fn generated_live_references_refuse_rewriting_definitions_in_protected_html() {
    for ending in ["\n", "\r\n"] {
        for tag in ["em", "SPAN"] {
            let (_directory, registry) = fixture();
            let root = registry.vault("default").unwrap().root;
            put(&root, "docs/old.md", b"# Original");
            let source = format!("Text <{tag}>\n\n[n]: docs/old.md\n\n</{tag}>\n\n[ref][n]\n")
                .replace('\n', ending);
            put(&root, "source.md", &source);
            let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
            let before = file_tree(&root);
            conflict(registry.relocate(&entry.uri, "archive", &entry.version, "", true, false));
            assert_eq!(file_tree(&root), before, "{source}");
        }
    }
}

#[test]
fn member_renames_keep_primary_extensions_and_case_only_bytes() {
    let (_directory, registry) = fixture();
    let source = registry
        .create("default", "Original", "Chinese", Metadata::new(), "", "")
        .unwrap();
    let english = registry
        .create_language(
            &source.uri,
            "en",
            "English",
            &source.version,
            "zh",
            "English",
        )
        .unwrap();
    let family = registry.family(&english.uri).unwrap();
    let renamed = registry
        .rename(
            &english.uri,
            "Renamed.markdown",
            &english.version,
            &family.signature(),
            false,
        )
        .unwrap();
    let renamed_uri = renamed["uri"].as_str().unwrap();
    let family = registry.family(renamed_uri).unwrap();
    assert_eq!(family.primary.relative, "Renamed.markdown");
    assert_eq!(
        registry.document(renamed_uri).unwrap().relative,
        "Renamed.en.markdown"
    );
    let original = registry
        .create("default", "Original", "Keep bytes", Metadata::new(), "", "")
        .unwrap();
    let renamed = registry
        .rename(&original.uri, "original.md", &original.version, "", false)
        .unwrap();
    let current = registry.document(renamed["uri"].as_str().unwrap()).unwrap();
    assert_eq!(current.relative, "original.md");
    assert_eq!(current.raw, original.raw);
}

#[tokio::test]
async fn encoded_punctuation_and_literal_percent_images_keep_their_distinct_bytes() {
    let (_directory, registry) = fixture();
    let document = registry
        .create(
            "default",
            "Punctuation !'()",
            "# Body",
            Metadata::new(),
            "",
            "",
        )
        .unwrap();
    assert!(document.uri.contains("!'()"));
    let encoded = document.uri.replace('!', "%21");
    assert_eq!(
        registry.read(&encoded, 0, 16000, None, "").unwrap()["uri"],
        document.uri
    );
    let root = registry.vault("default").unwrap().root;
    put(&root, "assets/a%20b.png", b"literal");
    put(&root, "assets/a b.png", b"space");
    let images = registry
        .create("default", "Images", "", Metadata::new(), "", "")
        .unwrap();
    let rendered = markdown::render(
        "![[assets/a%20b.png|300]] ![space](assets/a%20b.png)",
        &[],
        Some(&images),
        &Metadata::new(),
    );
    let expression = regex::Regex::new(r#"src="([^"]+)""#).unwrap();
    let urls: Vec<_> = expression
        .captures_iter(&rendered.html)
        .map(|capture| capture[1].to_owned())
        .collect();
    assert_eq!(urls.len(), 2);
    let app = App::new((*registry.config).clone()).unwrap();
    for (url, expected) in urls
        .iter()
        .zip([b"literal".as_slice(), b"space".as_slice()])
    {
        let response = TowerToHyperService::new(app.clone().router())
            .call(Request::builder().uri(url).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(
            to_bytes(response.into_body(), 1024).await.unwrap().as_ref(),
            expected
        );
    }
}

#[test]
fn registered_nested_roots_and_hidden_or_oversized_documents_stay_protected() {
    let (directory, registry) = fixture();
    let root = registry.vault("default").unwrap().root;
    put(&root, "docs/nested/note.md", b"# Note");
    let mut config = (*registry.config).clone();
    config.vaults.insert(
        "nested".into(),
        VaultConfig {
            path: root.join("docs/nested"),
            ..VaultConfig::default()
        },
    );
    let registry = Registry::new(config).unwrap();
    let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
    assert!(
        registry
            .relocate(&entry.uri, "renamed", &entry.version, "", true, false)
            .is_err()
    );
    exact(&registry, "docs/nested/note.md", b"# Note");
    assert!(!root.join("renamed").exists());
    let registry = Registry::new(Config {
        data_dir: directory.path().join("limits"),
        ..Config::default()
    })
    .unwrap();
    let root = registry.vault("default").unwrap().root;
    put(&root, ".hidden.md", b"Hidden");
    put(&root, ".private/note.md", b"Private");
    fs::File::create(root.join("large.md"))
        .unwrap()
        .set_len(MAX_FILE_BYTES as u64 + 1)
        .unwrap();
    for relative in [".hidden.md", ".private/note.md", "large.md"] {
        assert!(
            registry
                .document(&resource_uri("default", relative))
                .is_err()
        );
    }
    #[cfg(unix)]
    {
        let outside = directory.path().join("outside");
        put(&outside, "note.md", b"Outside");
        std::os::unix::fs::symlink(&outside, root.join("linked")).unwrap();
        assert!(
            registry
                .document(&resource_uri("default", "linked/note.md"))
                .is_err()
        );
    }
    let scan = registry.scan("default").unwrap();
    assert!(scan.documents.is_empty());
    assert_eq!(scan.skipped, 1);
}

#[test]
fn generated_original_search_examples_keep_token_and_literal_query_results() {
    for (body, query, expected) in [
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
        ("Layer Norm.", r#"title:("norm") OR *"#, false),
        ("Layer Norm.", "\"", false),
    ] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        put(&root, "note.md", body);
        let actual = search_uris(&registry, query);
        assert_eq!(!actual.is_empty(), expected, "{body:?} / {query:?}");
        if expected {
            assert_eq!(actual, [resource_uri("default", "note.md")].into());
        }
    }
}

#[test]
fn source_destination_spans_keep_raw_escapes_and_identify_unlocated_targets() {
    for (source, targets, raw_targets, unlocated) in [
        (
            r"[space](docs/a%20b.md) [punctuation](docs/a\!b.md)",
            vec!["docs/a%20b.md", "docs/a!b.md"],
            vec!["docs/a%20b.md", r"docs/a\!b.md"],
            0,
        ),
        (
            "> [first][n]\n> [second][n]\n>\n> [n]:\n>   docs/old.md\n",
            vec!["docs/old.md"],
            vec![],
            1,
        ),
        (
            "[normal](docs/a%20b.md)\n\n> [ref][n]\n>\n> [n]:\n>   <docs/a b.md>\n",
            vec!["docs/a%20b.md", "docs/a b.md"],
            vec!["docs/a%20b.md"],
            1,
        ),
    ] {
        let destinations = source_destinations(source);
        assert_eq!(
            destinations
                .iter()
                .map(|destination| destination.target.as_str())
                .collect::<Vec<_>>(),
            targets
        );
        assert_eq!(
            destinations
                .iter()
                .filter(|destination| !destination.located)
                .count(),
            unlocated
        );
        for (destination, raw_target) in destinations
            .into_iter()
            .filter(|destination| destination.located)
            .zip(raw_targets)
        {
            assert_eq!(&source[destination.start..destination.end], raw_target);
        }
    }
}

#[test]
fn generated_nested_html_regions_keep_every_opaque_byte_during_relocation() {
    for tag in ["em", "SPAN"] {
        for depth in [2, 3, 8] {
            for content in ["中文😀", "İK"] {
                for ending in ["\n", "\r\n"] {
                    let (_directory, registry) = fixture();
                    let root = registry.vault("default").unwrap().root;
                    put(&root, "docs/note.md", b"# Note");
                    let mut opaque = format!("Text {}", format!("<{tag}>").repeat(depth));
                    for _ in 0..depth {
                        opaque.push_str(&format!(
                            "{content} [[docs/note]] [inside](docs/note.md)</{tag}>"
                        ));
                    }
                    let source = format!("{opaque}{ending}{ending}[outside](docs/note.md)");
                    let expected = format!("{opaque}{ending}{ending}[outside](archive/note.md)");
                    assert!(markdown::wiki_targets(&source).is_empty());
                    let destinations = source_destinations(&source);
                    assert_eq!(destinations.len(), 1);
                    assert!(destinations[0].located);
                    put(&root, "source.md", source);
                    let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
                    registry
                        .relocate(&entry.uri, "archive", &entry.version, "", true, false)
                        .unwrap();
                    exact(&registry, "source.md", expected.as_bytes());
                    exact(&registry, "archive/note.md", b"# Note");
                }
            }
        }
    }
}

#[test]
fn self_closing_html_does_not_hide_following_live_links() {
    let (_directory, registry) = fixture();
    let root = registry.vault("default").unwrap().root;
    put(&root, "docs/note.md", b"# Note");
    let source = "Text <em>[[docs/note]] [before](docs/note.md) <em />[[docs/note]] [after](docs/note.md)</em>\n\n[outside](docs/note.md)";
    let expected = "Text <em>[[docs/note]] [before](docs/note.md) <em />[[docs/note]] [after](docs/note.md)</em>\n\n[outside](archive/note.md)";
    put(&root, "source.md", source);
    let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
    registry
        .relocate(&entry.uri, "archive", &entry.version, "", true, false)
        .unwrap();
    exact(&registry, "source.md", expected.as_bytes());
}

#[test]
fn escaped_inline_paths_keep_semantics_and_fragment_bytes_during_relocation() {
    for (relative, source, expected) in [
        (
            "a!b.md",
            r"[punctuation](docs/a\!b.md#part\!)",
            r"[punctuation](archive/a%21b.md#part\!)",
        ),
        (
            "a!b.md",
            r"[punctuation](docs/a%21b.md#part\!)",
            r"[punctuation](archive/a%21b.md#part\!)",
        ),
        (
            "a&b.md",
            "[entity](docs/a&amp;b.md#part&amp;x)",
            "[entity](archive/a%26b.md#part&amp;x)",
        ),
        (
            "a&b.md",
            "[decimal](docs/a&#38;b.md#part&#33;)",
            "[decimal](archive/a%26b.md#part&#33;)",
        ),
        (
            "a&b.md",
            "[hex](docs/a&#x26;b.md#part&#x21;)",
            "[hex](archive/a%26b.md#part&#x21;)",
        ),
    ] {
        let (_directory, registry) = fixture();
        let root = registry.vault("default").unwrap().root;
        put(&root, &format!("docs/{relative}"), b"# Note");
        put(&root, "source.md", source);
        let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
        registry
            .relocate(&entry.uri, "archive", &entry.version, "", true, false)
            .unwrap();
        exact(&registry, "source.md", expected.as_bytes());
        exact(&registry, &format!("archive/{relative}"), b"# Note");
    }
}
