#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;
#[path = "support/disk.rs"]
mod disk_snapshot;
use disk_snapshot::disk_state;

use coral::{
    content::{Metadata, resource_uri},
    vault::Registry,
};
use std::{fs, path::Path};

const NAMES: [&str; 6] = [
    "plain",
    "中文",
    "emoji😀",
    "space name",
    "plus+100%#",
    "e\u{301}",
];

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

fn conflict<T>(result: coral::Result<T>, operation: &str) {
    match result {
        Err(error) => assert_eq!(error.status, 409, "{operation}: {error}"),
        Ok(_) => panic!("{operation} accepted conflicting state"),
    }
}

#[test]
fn generated_duplicate_creates_keep_both_notes_and_original_bytes() {
    for name in NAMES {
        for directory in ["", "docs"] {
            let (_directory, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            let original_body = format!("Original {name}\n中文 😀\n");
            let duplicate_body = format!("Separate {name}\nIndependent bytes.\n");
            let mut metadata = Metadata::new();
            metadata.insert("custom".into(), "kept".into());
            let original = registry
                .create(
                    "default",
                    "Original title",
                    &original_body,
                    metadata,
                    name,
                    directory,
                )
                .unwrap();
            let duplicate = registry
                .create(
                    "default",
                    "Duplicate title",
                    &duplicate_body,
                    Metadata::new(),
                    name,
                    directory,
                )
                .unwrap();
            assert_ne!(duplicate.uri, original.uri);
            assert_ne!(duplicate.relative, original.relative);
            exact_bytes(
                &registry,
                &vault.root,
                &original.relative,
                original.raw.as_bytes(),
            );
            exact_bytes(
                &registry,
                &vault.root,
                &duplicate.relative,
                duplicate.raw.as_bytes(),
            );
            let original = registry.document(&original.uri).unwrap();
            let duplicate = registry.document(&duplicate.uri).unwrap();
            assert_eq!(original.body.as_ref(), original_body);
            assert_eq!(duplicate.body.as_ref(), duplicate_body);
            assert_eq!(original.metadata["title"], "Original title");
            assert_eq!(original.metadata["custom"], "kept");
            assert_eq!(duplicate.metadata["title"], "Duplicate title");
            assert!(!duplicate.metadata.contains_key("custom"));
        }
    }
}

#[test]
fn generated_plain_lifecycles_preserve_bytes_and_refuse_occupied_targets() {
    for name in NAMES {
        for newline in ["\n", "\r\n"] {
            let (_directory, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            registry.create_directory("default", "", "docs").unwrap();
            registry.create_directory("default", "", "archive").unwrap();
            let original = format!("docs/{name}.md");
            let destination = format!("archive/{name}.md");
            let renamed_name = format!("renamed {name}.md");
            let renamed_path = format!("archive/{renamed_name}");
            let ordinary_path = format!("docs/{name}.en.md");
            let original_uri = resource_uri("default", &original);
            let raw = format!(
                "\u{feff}---{newline}title: Original{newline}custom: [ a, b ]{newline}---{newline}# {name}{newline}{newline}中文 😀 e\u{301}{newline}![asset](assets/pixel.png){newline}"
            );
            let ordinary = format!("Independent ordinary note: {name}{newline}");
            let reference = format!("[target](<{original_uri}>){newline}");
            fs::write(vault.root.join(&original), raw.as_bytes()).unwrap();
            fs::write(vault.root.join(&ordinary_path), ordinary.as_bytes()).unwrap();
            fs::write(vault.root.join("reference.md"), reference.as_bytes()).unwrap();
            let document = registry.document(&original_uri).unwrap();
            let incumbent = b"Incumbent bytes must survive.\r\n";

            fs::write(vault.root.join(&destination), incumbent).unwrap();
            conflict(
                registry.relocate(
                    &document.uri,
                    &destination,
                    &document.version,
                    "",
                    false,
                    false,
                ),
                "move",
            );
            exact_bytes(&registry, &vault.root, &original, raw.as_bytes());
            exact_bytes(&registry, &vault.root, &destination, incumbent);
            fs::remove_file(vault.root.join(&destination)).unwrap();

            let moved = registry
                .relocate(
                    &document.uri,
                    &destination,
                    &document.version,
                    "",
                    false,
                    false,
                )
                .unwrap();
            let moved_uri = resource_uri("default", &destination);
            assert_eq!(moved["uri"], moved_uri);
            assert_eq!(moved["version"], document.version);
            assert!(!vault.root.join(&original).exists());
            exact_bytes(&registry, &vault.root, &destination, raw.as_bytes());

            fs::write(vault.root.join(&renamed_path), incumbent).unwrap();
            conflict(
                registry.rename(&moved_uri, &renamed_name, &document.version, "", false),
                "rename",
            );
            exact_bytes(&registry, &vault.root, &destination, raw.as_bytes());
            exact_bytes(&registry, &vault.root, &renamed_path, incumbent);
            fs::remove_file(vault.root.join(&renamed_path)).unwrap();

            let renamed = registry
                .rename(&moved_uri, &renamed_name, &document.version, "", false)
                .unwrap();
            let renamed_uri = resource_uri("default", &renamed_path);
            assert_eq!(renamed["uri"], renamed_uri);
            assert_eq!(renamed["version"], document.version);
            assert!(!vault.root.join(&destination).exists());
            exact_bytes(&registry, &vault.root, &renamed_path, raw.as_bytes());

            let receipt = registry
                .delete(&renamed_uri, &document.version, "", false)
                .unwrap();
            let entry_id = receipt["entry_id"].as_str().unwrap();
            let version = receipt["version"].as_str().unwrap();
            assert!(!vault.root.join(&renamed_path).exists());
            assert_eq!(registry.document(&renamed_uri).err().unwrap().status, 404);

            fs::write(vault.root.join(&renamed_path), incumbent).unwrap();
            conflict(
                registry.restore_trash("default", entry_id, version, false),
                "restore",
            );
            exact_bytes(&registry, &vault.root, &renamed_path, incumbent);
            let listing = registry.list_trash("default").unwrap();
            let items = listing["items"].as_array().unwrap();
            assert_eq!(items.len(), 1);
            assert_eq!(items[0]["id"], entry_id);
            assert_eq!(items[0]["version"], version);
            fs::remove_file(vault.root.join(&renamed_path)).unwrap();

            conflict(
                registry.restore_trash("default", entry_id, "stale", false),
                "stale restore",
            );
            assert!(!vault.root.join(&renamed_path).exists());
            registry
                .restore_trash("default", entry_id, version, false)
                .unwrap();
            exact_bytes(&registry, &vault.root, &renamed_path, raw.as_bytes());
            assert!(!vault.root.join(&original).exists());
            assert!(!vault.root.join(&destination).exists());
            assert!(
                registry.list_trash("default").unwrap()["items"]
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
            exact_bytes(&registry, &vault.root, "reference.md", reference.as_bytes());
            exact_bytes(&registry, &vault.root, &ordinary_path, ordinary.as_bytes());
            for path in [&renamed_path, &ordinary_path] {
                let family = registry.family(&resource_uri("default", path)).unwrap();
                assert!(!family.grouped);
                assert_eq!(family.versions.len(), 1);
            }
        }
    }
}

#[test]
fn generated_relocations_rewrite_live_links_and_preserve_opaque_bytes() {
    for name in NAMES {
        for newline in ["\n", "\r\n"] {
            let (_directory, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            registry.create_directory("default", "", "docs").unwrap();
            let original = format!("docs/{name}.md");
            let destination = format!("archive/{name}.md");
            let old_uri = resource_uri("default", &original);
            let new_uri = resource_uri("default", &destination);
            let raw = format!("# Target {name}{newline}中文 😀{newline}");
            let image = [0, 255, 13, 10, 42];
            fs::write(vault.root.join(&original), raw.as_bytes()).unwrap();
            fs::write(vault.root.join("docs/image.png"), image).unwrap();
            let old_target =
                format!("[![Alt](docs/image.png)](<{old_uri}> \"opaque <{old_uri}>\")");
            let new_target =
                format!("[![Alt](archive/image.png)](<{new_uri}> \"opaque <{old_uri}>\")");
            let front = format!(
                "\u{feff}---{newline}title: Reference{newline}reference: {old_uri}{newline}---{newline}"
            );
            let opaque = [
                format!("`{old_target}`"),
                format!("```text{newline}{old_target}{newline}```"),
                format!("```html{newline}<a href=\"{old_uri}\">{old_target}</a>{newline}```"),
                format!("<div>{old_target}</div>"),
                format!("    {old_target}"),
            ]
            .join(&format!("{newline}{newline}"));
            let source = format!("{front}{old_target}{newline}{newline}{opaque}{newline}");
            let expected = format!("{front}{new_target}{newline}{newline}{opaque}{newline}");
            fs::write(vault.root.join("reference.md"), source.as_bytes()).unwrap();
            let entry = registry.entry(&resource_uri("default", "docs")).unwrap();
            registry
                .relocate(&entry.uri, "archive", &entry.version, "", true, false)
                .unwrap();

            assert!(!vault.root.join("docs").exists());
            exact_bytes(&registry, &vault.root, &destination, raw.as_bytes());
            assert_eq!(
                fs::read(vault.root.join("archive/image.png")).unwrap(),
                image
            );
            exact_bytes(&registry, &vault.root, "reference.md", expected.as_bytes());
        }
    }
}

#[test]
fn generated_incomplete_scans_refuse_link_maintenance_without_disk_changes() {
    let malformed: [(&str, &[u8]); 2] = [
        ("invalid UTF-8", b"\xff[hidden](docs/note.md)\r\n"),
        (
            "damaged YAML",
            b"---\ntags: [\n---\n[hidden](docs/note.md)\n",
        ),
    ];
    for (damage, bytes) in malformed {
        for peer in ["broken.md", "other/broken.md"] {
            for (operation, source, destination, name, note, image) in [
                (
                    "move note",
                    "docs/note.md",
                    "archive/note.md",
                    None,
                    "archive/note.md",
                    "docs/payload.bin",
                ),
                (
                    "rename note",
                    "docs/note.md",
                    "docs/renamed.md",
                    Some("renamed.md"),
                    "docs/renamed.md",
                    "docs/payload.bin",
                ),
                (
                    "move folder",
                    "docs",
                    "archive/docs",
                    None,
                    "archive/docs/note.md",
                    "archive/docs/payload.bin",
                ),
                (
                    "rename folder",
                    "docs",
                    "renamed",
                    Some("renamed"),
                    "renamed/note.md",
                    "renamed/payload.bin",
                ),
            ] {
                let (directory, registry) = fixture();
                let vault = registry.vault("default").unwrap();
                for folder in ["docs", "archive", "other"] {
                    fs::create_dir(vault.root.join(folder)).unwrap();
                }
                let raw = "# Note\r\n\r\n## Part\r\nExact 中文 bytes.\r\n".as_bytes();
                let binary = [0, 255, 13, 10, 42];
                let reference = "[target](docs/note.md#part \"Keep docs/note.md\")\n\n`[target](docs/note.md)`\n";
                fs::write(vault.root.join("docs/note.md"), raw).unwrap();
                fs::write(vault.root.join("docs/payload.bin"), binary).unwrap();
                fs::write(vault.root.join("reference.md"), reference).unwrap();
                fs::write(vault.root.join(peer), bytes).unwrap();
                let backup = vault.root.join(".coral-backups/retained/originals");
                fs::create_dir_all(&backup).unwrap();
                fs::write(backup.join("original.md"), b"Retained backup.\r\n").unwrap();
                let trash = vault
                    .root
                    .join(".trash/00000000-0000-4000-8000-000000000001");
                fs::create_dir_all(&trash).unwrap();
                fs::write(trash.join("discarded.md"), b"Retained trash.\r\n").unwrap();
                fs::write(
                    trash.join(".coral-trash.json"),
                    br#"{"path":"discarded.md","kind":"file","deleted_at":"2026-01-01T00:00:00Z"}"#,
                )
                .unwrap();
                let entry = registry.entry(&resource_uri("default", source)).unwrap();
                let apply = || match name {
                    Some(name) => registry.rename(&entry.uri, name, &entry.version, "", true),
                    None => {
                        registry.relocate(&entry.uri, destination, &entry.version, "", true, false)
                    }
                };
                let case = format!("{damage}, {peer}, {operation}");
                let trash_before = registry.list_trash("default").unwrap();
                assert_eq!(trash_before["items"].as_array().unwrap().len(), 1);
                assert_eq!(trash_before["skipped"], 0);
                let before = disk_state(directory.path());
                let backup_before = disk_state(&backup);
                let trash_files_before = disk_state(&trash);
                let error = apply().unwrap_err();
                assert_eq!(disk_state(directory.path()), before, "{case}");
                assert_eq!(
                    registry.list_trash("default").unwrap(),
                    trash_before,
                    "{case}"
                );
                assert_eq!(error.status, 409, "{case}: {error}");
                assert_eq!(
                    error.message, "部分笔记无法完整读取或 YAML 属性无效，尚未整理；请先修复后重试",
                    "{case}"
                );

                let repaired = b"# Repaired\nExact healthy bytes.\n";
                fs::write(vault.root.join(peer), repaired).unwrap();
                let result = apply().unwrap_or_else(|error| panic!("{case}: {error}"));
                assert_eq!(
                    result["uri"],
                    resource_uri("default", destination),
                    "{case}"
                );
                assert!(!vault.root.join(source).exists(), "{case}");
                exact_bytes(&registry, &vault.root, note, raw);
                assert_eq!(fs::read(vault.root.join(image)).unwrap(), binary, "{case}");
                let expected = format!(
                    "[target]({note}#part \"Keep docs/note.md\")\n\n`[target](docs/note.md)`\n"
                );
                exact_bytes(&registry, &vault.root, "reference.md", expected.as_bytes());
                exact_bytes(&registry, &vault.root, peer, repaired);
                assert_eq!(disk_state(&backup), backup_before, "{case}");
                assert_eq!(disk_state(&trash), trash_files_before, "{case}");
                assert_eq!(
                    registry.list_trash("default").unwrap(),
                    trash_before,
                    "{case}"
                );
            }
        }
    }
}
