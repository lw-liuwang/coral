#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{
    config::{Config, VaultConfig},
    content::{MAX_FILE_BYTES, resource_uri},
    vault::{Registry, snapshot},
};
use std::{
    collections::BTreeMap,
    fs,
    io::{Seek, SeekFrom, Write},
    path::Path,
    time::SystemTime,
};

fn set_modified(path: &Path, modified: SystemTime) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
}

fn checked_snapshots(registry: &Registry, expected: &[(&str, usize)]) -> BTreeMap<String, String> {
    let vault = registry.vault("default").unwrap();
    let mut versions = BTreeMap::new();
    for _ in 0..2 {
        let request = registry.scoped(true);
        let actual = request.browse("default", "").unwrap();
        assert_eq!(actual.directories.len(), expected.len());
        for (relative, count) in expected {
            let directory = actual
                .directories
                .iter()
                .find(|directory| directory.relative == *relative)
                .unwrap();
            let full = snapshot(&vault.root, relative).unwrap();
            assert_eq!(directory.version, full.0, "{relative}");
            assert_eq!(directory.file_count, full.1, "{relative}");
            assert_eq!(directory.file_count, *count, "{relative}");
            assert_eq!(
                registry
                    .entry(&resource_uri("default", relative))
                    .unwrap()
                    .version,
                full.0,
                "{relative}"
            );
            if let Some(previous) = versions.insert(relative.to_string(), full.0.clone()) {
                assert_eq!(previous, full.0, "{relative}");
            }
        }
    }
    versions
}

#[test]
fn generated_sibling_folders_keep_order_versions_and_primary_document_counts() {
    let expected = [
        ("02", 2, 0),
        ("2", 1, 1),
        ("10", 3, 1),
        ("a", 5, 2),
        ("a-more", 3, 1),
        ("emoji😀", 1, 0),
        ("empty", 0, 0),
        ("中文 空格", 1, 1),
        ("中文😀", 0, 0),
    ];
    for permutation in 0..3 {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let mut names = expected.map(|(name, _, _)| name);
        match permutation {
            1 => names.reverse(),
            2 => names.rotate_left(3),
            _ => {}
        }
        for name in names {
            fs::create_dir(vault.root.join(name)).unwrap();
        }
        for relative in ["a/nested", "a/.hidden-dir", ".hidden-dir"] {
            fs::create_dir(vault.root.join(relative)).unwrap();
        }
        for (relative, raw) in [
            ("index.md", "Root index.\n"),
            ("2.md", "Root second.\n"),
            ("10.md", "Root tenth.\n"),
            ("2/note.md", "Second directory note.\n"),
            ("10/note.md", "Tenth directory note.\n"),
            ("a/nested/note.md", "Nested note.\n"),
            ("a-more/ordinary.en.md", "Independent English note.\n"),
            ("中文 空格/note.md", "中文正文。\n"),
            ("a/.hidden.md", "Hidden child note.\n"),
            (".hidden.md", "Hidden root note.\n"),
            (".hidden-dir/note.md", "Hidden directory note.\n"),
            (
                "a/primary.md",
                "---\ncoral_note_id: abcdef01-0000-4000-8000-000000000001\ncoral_language: zh\ncoral_primary: true\n---\nPrimary note.\n",
            ),
            (
                "a-more/translation.en.md",
                "---\ncoral_note_id: abcdef01-0000-4000-8000-000000000001\ncoral_language: en\ncoral_primary: false\n---\nTranslated note.\n",
            ),
        ] {
            fs::write(vault.root.join(relative), raw).unwrap();
        }
        for relative in [
            "02/payload.bin",
            "02/invalid.md",
            "10/payload.bin",
            "10/invalid.md",
            "a/payload.bin",
            "a/.hidden-dir/inside.bin",
            "emoji😀/payload.bin",
            "a-more/invalid.md",
        ] {
            fs::write(vault.root.join(relative), [0, 255, 13, 10]).unwrap();
        }
        let mut config = registry.config.as_ref().clone();
        for (id, path) in [
            ("same-root", vault.root.clone()),
            ("nested-root", vault.root.join("a")),
        ] {
            config.vaults.insert(
                id.into(),
                VaultConfig {
                    path,
                    ..VaultConfig::default()
                },
            );
        }
        let registry = Registry::new(config).unwrap();
        let versions =
            checked_snapshots(&registry, &expected.map(|(name, count, _)| (name, count)));
        let request = registry.scoped(true);
        for id in [
            "default",
            "same-root",
            "nested-root",
            "same-root",
            "default",
        ] {
            let scan = request.scan(id).unwrap();
            let (directories, documents, skipped): (&[&str], &[&str], usize) =
                if id == "nested-root" {
                    (&["", "nested"], &["nested/note.md", "primary.md"], 0)
                } else {
                    (
                        &[
                            "",
                            "02",
                            "2",
                            "10",
                            "a",
                            "a/nested",
                            "a-more",
                            "emoji😀",
                            "empty",
                            "中文 空格",
                            "中文😀",
                        ],
                        &[
                            "index.md",
                            "2/note.md",
                            "2.md",
                            "10/note.md",
                            "10.md",
                            "a/nested/note.md",
                            "a/primary.md",
                            "a-more/ordinary.en.md",
                            "a-more/translation.en.md",
                            "中文 空格/note.md",
                        ],
                        3,
                    )
                };
            assert_eq!(
                scan.directories
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>(),
                directories,
                "{id}, permutation {permutation}"
            );
            assert_eq!(
                scan.documents
                    .iter()
                    .map(|document| document.relative.as_str())
                    .collect::<Vec<_>>(),
                documents,
                "{id}, permutation {permutation}"
            );
            assert_eq!(scan.skipped, skipped, "{id}");
            assert_eq!(scan.notes().len(), if id == "nested-root" { 2 } else { 9 });
            for document in &scan.documents {
                assert_eq!(document.vault_id, id);
                assert_eq!(document.uri, resource_uri(id, &document.relative));
            }
        }
        let actual = request.browse("default", "").unwrap();
        assert_eq!(actual.total, 9);
        assert_eq!(actual.skipped, 3);
        assert_eq!(
            actual
                .documents
                .iter()
                .map(|document| document.relative.as_str())
                .collect::<Vec<_>>(),
            ["index.md", "2.md", "10.md"]
        );
        assert_eq!(actual.directories.len(), expected.len());
        for (directory, (name, file_count, document_count)) in
            actual.directories.iter().zip(expected)
        {
            assert_eq!(directory.name, name);
            assert_eq!(directory.relative, name);
            assert_eq!(directory.uri, resource_uri("default", name));
            assert_eq!(directory.file_count, file_count, "{name}");
            assert_eq!(directory.document_count, document_count, "{name}");
            assert_eq!(directory.version, versions[name], "{name}");
        }
        let nested_directory = request.browse("default", "a").unwrap();
        assert_eq!(nested_directory.directories.len(), 1);
        assert_eq!(nested_directory.directories[0].relative, "a/nested");
        assert_eq!(nested_directory.directories[0].document_count, 1);
        assert_eq!(nested_directory.documents.len(), 1);
        assert_eq!(nested_directory.documents[0].relative, "a/primary.md");
        let translated_directory = request.browse("default", "a-more").unwrap();
        assert_eq!(translated_directory.total, 9);
        assert_eq!(translated_directory.skipped, 3);
        assert_eq!(
            translated_directory
                .documents
                .iter()
                .map(|document| document.relative.as_str())
                .collect::<Vec<_>>(),
            ["a-more/ordinary.en.md"]
        );
    }
}

#[test]
fn generated_parallel_scans_preserve_complete_order_and_bytes() {
    for permutation in 0..4 {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let bulk = vault.root.join("bulk");
        fs::create_dir(&bulk).unwrap();
        let mut order: Vec<_> = (0..96).collect();
        match permutation {
            1 => order.reverse(),
            2 => order.rotate_left(31),
            3 => order.sort_by_key(|value| (value * 37) % 96),
            _ => {}
        }
        for index in order {
            fs::write(
                bulk.join(format!("note-{index:03}.md")),
                format!("Body {index}\n"),
            )
            .unwrap();
        }
        fs::write(vault.root.join("outside.md"), "Outside\n").unwrap();
        let scan = registry.scan("default").unwrap();
        let documents: Vec<_> = scan
            .documents
            .iter()
            .filter(|document| document.relative.starts_with("bulk/"))
            .collect();
        assert_eq!(documents.len(), 96);
        for (index, document) in documents.iter().enumerate() {
            assert_eq!(document.relative, format!("bulk/note-{index:03}.md"));
            assert_eq!(document.body.as_ref(), format!("Body {index}\n"));
        }
        let browse = registry.browse("default", "bulk").unwrap();
        assert_eq!(browse.documents.len(), 96);
        assert_eq!(browse.total, 97);
        assert_eq!(
            browse
                .documents
                .iter()
                .map(|document| document.relative.as_str())
                .collect::<Vec<_>>(),
            documents
                .iter()
                .map(|document| document.relative.as_str())
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn generated_browse_snapshots_match_full_reads_after_external_changes() {
    for name in ["plain", "中文 空格", "emoji😀+100%"] {
        let (_directory, registry) = fixture();
        let vault = registry.vault("default").unwrap();
        let folder = vault.root.join(name);
        fs::create_dir_all(folder.join("nested")).unwrap();
        fs::create_dir(folder.join(".hidden-dir")).unwrap();
        fs::write(folder.join("note.md"), "# Note\r\nOriginal.\r\n").unwrap();
        fs::write(folder.join("nested/other.md"), "Nested.\n").unwrap();
        fs::write(folder.join(".hidden-dir/inside.bin"), [0, 255]).unwrap();
        fs::write(folder.join(".hidden"), [255, 0]).unwrap();
        let binary = folder.join("payload.bin");
        fs::write(&binary, [0, 255, 13, 10, 42]).unwrap();
        let modified = fs::metadata(&binary).unwrap().modified().unwrap();
        let before = checked_snapshots(&registry, &[(name, 5)]);

        fs::write(&binary, [42, 10, 13, 255, 0]).unwrap();
        set_modified(&binary, modified);
        let changed = checked_snapshots(&registry, &[(name, 5)]);
        assert_ne!(before, changed);

        let replacement = folder.join("replacement.tmp");
        fs::write(&replacement, [7, 0, 255, 13, 10]).unwrap();
        set_modified(&replacement, modified);
        fs::rename(&replacement, &binary).unwrap();
        let replaced = checked_snapshots(&registry, &[(name, 5)]);
        assert_ne!(changed, replaced);

        fs::remove_file(&binary).unwrap();
        checked_snapshots(&registry, &[(name, 4)]);
        fs::write(&binary, [13, 10, 255, 0, 7]).unwrap();
        set_modified(&binary, modified);
        checked_snapshots(&registry, &[(name, 5)]);

        let hidden = folder.join(".hidden");
        let hidden_modified = fs::metadata(&hidden).unwrap().modified().unwrap();
        let before_hidden = checked_snapshots(&registry, &[(name, 5)]);
        fs::write(&hidden, [0, 255]).unwrap();
        set_modified(&hidden, hidden_modified);
        let after_hidden = checked_snapshots(&registry, &[(name, 5)]);
        assert_ne!(before_hidden, after_hidden);

        fs::rename(&binary, folder.join("renamed #100%.bin")).unwrap();
        checked_snapshots(&registry, &[(name, 5)]);
        fs::write(folder.join("note.md"), [255, 0, 13, 10]).unwrap();
        checked_snapshots(&registry, &[(name, 5)]);
        fs::write(folder.join("note.md"), "# Repaired\n中文 😀\n").unwrap();
        checked_snapshots(&registry, &[(name, 5)]);

        let renamed = format!("renamed {name}");
        fs::rename(&folder, vault.root.join(&renamed)).unwrap();
        checked_snapshots(&registry, &[(&renamed, 5)]);
    }
}

#[test]
fn browse_observes_open_writer_changes_before_metadata_or_full_snapshot_reads() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let expected = [
        ("1", 1),
        ("2", 1),
        ("10", 1),
        ("assets", 2),
        ("empty", 0),
        ("中文😀", 1),
    ];
    for (relative, count) in expected {
        fs::create_dir(vault.root.join(relative)).unwrap();
        if count == 1 {
            fs::write(vault.root.join(relative).join("payload.bin"), [7, 8, 9]).unwrap();
        }
    }
    let folder = vault.root.join("assets");
    fs::write(folder.join("note.md"), "Small note.\n").unwrap();
    let path = folder.join("payload.bin");
    fs::write(&path, [0, 1, 2, 3]).unwrap();
    let mut previous = checked_snapshots(&registry, &expected);
    let mut writer = fs::File::options().write(true).open(&path).unwrap();
    for offset in [SeekFrom::Start(0), SeekFrom::End(0)] {
        writer.seek(offset).unwrap();
        writer.write_all(&[4, 5, 6, 7]).unwrap();
        let current = registry.scoped(true).browse("default", "").unwrap();
        assert_eq!(current.directories.len(), expected.len());
        assert_eq!(current.total, 1);
        assert_eq!(current.skipped, 0);
        for (observed, (relative, count)) in current.directories.iter().zip(expected) {
            assert_eq!(observed.relative, relative);
            assert_eq!(observed.file_count, count, "{relative}");
            assert_eq!(
                observed.document_count,
                usize::from(relative == "assets"),
                "{relative}"
            );
            if relative == "assets" {
                assert_ne!(previous[relative], observed.version);
            } else {
                assert_eq!(previous[relative], observed.version, "{relative}");
            }
            assert_eq!(
                (observed.version.clone(), observed.file_count),
                snapshot(&vault.root, relative).unwrap(),
                "{relative}"
            );
        }
        previous = current
            .directories
            .iter()
            .map(|directory| (directory.relative.clone(), directory.version.clone()))
            .collect();
    }
    drop(writer);
    assert_eq!(previous, checked_snapshots(&registry, &expected));
}

#[test]
fn large_attachment_snapshots_read_beyond_the_document_limit_and_open_writer_changes() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let folder = vault.root.join("assets");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("note.md"), "Small note.\n").unwrap();
    let path = folder.join("large.bin");
    fs::write(&path, vec![7; MAX_FILE_BYTES + 8]).unwrap();
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let mut previous = checked_snapshots(&registry, &[("assets", 2)]);
    let mut writer = fs::File::options().write(true).open(&path).unwrap();
    for byte in [8, 9, 10] {
        writer
            .seek(SeekFrom::Start(MAX_FILE_BYTES as u64 + 7))
            .unwrap();
        writer.write_all(&[byte]).unwrap();
        writer.flush().unwrap();
        writer
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
        let current = checked_snapshots(&registry, &[("assets", 2)]);
        assert_ne!(previous, current);
        previous = current;
    }
    drop(writer);
    assert_eq!(previous, checked_snapshots(&registry, &[("assets", 2)]));
}

#[cfg(unix)]
#[test]
fn symlink_snapshot_entries_remain_opaque_and_public_reads_reject_them() {
    use std::os::unix::fs::symlink;

    let (directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let outside = directory.path().join("outside");
    fs::create_dir(&outside).unwrap();
    let secret = outside.join("secret.bin");
    fs::write(&secret, "Outside bytes.\n").unwrap();
    let folder = vault.root.join("safe");
    fs::create_dir(&folder).unwrap();
    let ordinary = folder.join("ordinary.bin");
    fs::write(&ordinary, [0, 255, 7]).unwrap();
    symlink(&secret, folder.join("file-link")).unwrap();
    symlink(&outside, folder.join("directory-link")).unwrap();
    symlink(outside.join("missing"), folder.join("dangling")).unwrap();
    symlink(&outside, vault.root.join("escape")).unwrap();
    let before = checked_snapshots(&registry, &[("safe", 4)]);
    let link_before = snapshot(&vault.root, "safe/directory-link").unwrap();
    assert_eq!(link_before.1, 1);
    fs::write(&secret, "Changed outside bytes must stay outside.\n").unwrap();
    assert_eq!(before, checked_snapshots(&registry, &[("safe", 4)]));
    assert_eq!(
        link_before,
        snapshot(&vault.root, "safe/directory-link").unwrap()
    );
    for relative in [
        "escape",
        "safe/directory-link",
        "safe/file-link",
        "safe/dangling",
    ] {
        assert_eq!(
            registry
                .entry(&resource_uri("default", relative))
                .err()
                .unwrap()
                .status,
            400
        );
        assert_eq!(
            registry.browse("default", relative).err().unwrap().status,
            400
        );
    }
    fs::remove_file(&ordinary).unwrap();
    symlink(&secret, &ordinary).unwrap();
    let replaced = checked_snapshots(&registry, &[("safe", 4)]);
    assert_ne!(before, replaced);
    assert_eq!(
        registry
            .entry(&resource_uri("default", "safe/ordinary.bin"))
            .err()
            .unwrap()
            .status,
        400
    );
    assert_eq!(
        fs::read(secret).unwrap(),
        b"Changed outside bytes must stay outside.\n"
    );
}

#[test]
fn generated_root_scan_shapes_keep_web_and_mcp_identity_order_and_counts() {
    struct Shape {
        name: &'static str,
        files: &'static [(&'static str, &'static [u8])],
        directories: &'static [&'static str],
        documents: &'static [&'static str],
        root_documents: &'static [&'static str],
        folder_counts: &'static [(&'static str, usize, usize)],
        skipped: usize,
    }
    let shapes = [
        Shape {
            name: "empty",
            files: &[],
            directories: &[""],
            documents: &[],
            root_documents: &[],
            folder_counts: &[],
            skipped: 0,
        },
        Shape {
            name: "single-file",
            files: &[("only.md", b"# Only\n")],
            directories: &[""],
            documents: &["only.md"],
            root_documents: &["only.md"],
            folder_counts: &[],
            skipped: 0,
        },
        Shape {
            name: "only-files",
            files: &[
                ("10.md", b"# Ten\n"),
                ("2.md", b"# Two\n"),
                ("index.md", b"# Start\n"),
                ("bad.md", &[255, 0]),
                ("payload.bin", &[0, 1, 2]),
                (".hidden.md", b"# Hidden\n"),
            ],
            directories: &[""],
            documents: &["index.md", "2.md", "10.md"],
            root_documents: &["index.md", "2.md", "10.md"],
            folder_counts: &[],
            skipped: 1,
        },
        Shape {
            name: "single-subtree",
            files: &[
                ("tree/20.md", b"# Twenty\n"),
                ("tree/10.md", b"# Ten\n"),
                ("tree/2.md", b"# Two\n"),
                ("tree/index.md", b"# Tree\n"),
                ("tree/nested/note.md", b"# Note\n"),
                ("tree/nested/index.md", b"# Nested\n"),
                ("tree/bad.md", &[255, 0]),
                ("tree/nested/bad.md", &[255, 0]),
                ("tree/payload.bin", &[0, 1, 2]),
                ("tree/.hidden.md", b"# Hidden\n"),
            ],
            directories: &["", "tree", "tree/nested"],
            documents: &[
                "tree/index.md",
                "tree/2.md",
                "tree/10.md",
                "tree/20.md",
                "tree/nested/index.md",
                "tree/nested/note.md",
            ],
            root_documents: &[],
            folder_counts: &[("tree", 10, 6)],
            skipped: 2,
        },
    ];
    for shape in shapes {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("external");
        fs::create_dir(&root).unwrap();
        for (relative, bytes) in shape.files {
            let path = root.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
        let registry = Registry::new(Config {
            data_dir: directory.path().join("data"),
            vaults: ["first", "second"]
                .into_iter()
                .map(|id| {
                    (
                        id.into(),
                        VaultConfig {
                            path: root.clone(),
                            ..VaultConfig::default()
                        },
                    )
                })
                .collect(),
            ..Config::default()
        })
        .unwrap();
        for id in ["first", "second", "first"] {
            let request = registry.scoped(true);
            let scan = request.scan(id).unwrap();
            assert_eq!(
                scan.directories
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>(),
                shape.directories,
                "{}, {id}",
                shape.name
            );
            assert_eq!(
                scan.documents.len(),
                shape.documents.len(),
                "{}",
                shape.name
            );
            assert_eq!(scan.skipped, shape.skipped, "{}, {id}", shape.name);
            assert_eq!(scan.notes().len(), shape.documents.len(), "{}", shape.name);
            for (document, relative) in scan.documents.iter().zip(shape.documents) {
                assert_eq!(document.relative, *relative);
                assert_eq!(document.vault_id, id);
                assert_eq!(document.uri, format!("coral://vault/{id}/{relative}"));
            }
            let browse = request.browse(id, "").unwrap();
            assert_eq!(browse.total, shape.documents.len());
            assert_eq!(browse.skipped, shape.skipped);
            assert_eq!(
                browse
                    .documents
                    .iter()
                    .map(|d| d.relative.as_str())
                    .collect::<Vec<_>>(),
                shape.root_documents
            );
            assert_eq!(browse.directories.len(), shape.folder_counts.len());
            for (folder, (relative, files, documents)) in
                browse.directories.iter().zip(shape.folder_counts)
            {
                assert_eq!(folder.relative, *relative);
                assert_eq!(folder.uri, format!("coral://vault/{id}/{relative}"));
                assert_eq!(folder.file_count, *files);
                assert_eq!(folder.document_count, *documents);
            }
            let web = registry.scoped(true);
            let html = web.home(id, "", "test-nonce", &BTreeMap::new()).unwrap();
            let visible = html
                .split("data-document-uri=\"")
                .skip(1)
                .map(|value| value.split_once('"').unwrap().0)
                .collect::<Vec<_>>();
            let expected_uris = shape
                .root_documents
                .iter()
                .map(|relative| format!("coral://vault/{id}/{relative}"))
                .collect::<Vec<_>>();
            assert_eq!(visible, expected_uris, "{}, {id}", shape.name);
            assert!(html.contains(&format!("data-directory-drafts data-vault=\"{id}\"")));
            assert_eq!(
                html.contains("个文档无法读取或超过大小限制。"),
                shape.skipped > 0
            );
            if shape.skipped > 0 {
                assert!(
                    html.contains(&format!("{} 个文档无法读取或超过大小限制。", shape.skipped))
                );
            }
            if let Some(relative) = shape.documents.first() {
                let uri = format!("coral://vault/{id}/{relative}");
                let web = registry.scoped(true);
                let html = web.document_page(&uri, "test-nonce", "", "").unwrap();
                assert!(html.contains(&format!("data-reading-document=\"{uri}\"")));
            }
            let mcp = registry.scoped(true);
            let response = coral::mcp::call(
                &mcp,
                "list_documents",
                &serde_json::json!({"vault_id": id, "limit": 100}),
            );
            assert_ne!(response["isError"], true, "{response}");
            let listing = &response["structuredContent"];
            assert_eq!(listing["vault_uri"], format!("coral://vault/{id}/"));
            assert_eq!(listing["total"], shape.documents.len());
            assert_eq!(listing["skipped_documents"], shape.skipped);
            assert_eq!(listing.get("next_cursor"), Some(&serde_json::Value::Null));
            let documents = listing["documents"].as_array().unwrap();
            assert_eq!(documents.len(), shape.documents.len());
            for (document, relative) in documents.iter().zip(shape.documents) {
                assert_eq!(document["path"], *relative);
                assert_eq!(document["vault_id"], id);
                assert_eq!(document["uri"], format!("coral://vault/{id}/{relative}"));
            }
        }
        for (relative, bytes) in shape.files {
            assert_eq!(fs::read(root.join(relative)).unwrap(), *bytes);
        }
    }
}
