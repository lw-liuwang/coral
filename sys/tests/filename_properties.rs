#![cfg(unix)]

#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{
    content::resource_uri,
    vault::{collision, snapshot},
};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    os::unix::ffi::OsStringExt,
    path::{Path, PathBuf},
};

const NAMES: [(&[u8], &str); 3] = [
    (&[0xff], "�"),
    (&[0xc3], "�"),
    (&[0xf0, 0x28, 0x8c, 0x28], "�(�("),
];

fn raw_name(prefix: &str, bytes: &[u8], suffix: &str) -> OsString {
    let mut name = prefix.as_bytes().to_vec();
    name.extend(bytes);
    name.extend(suffix.as_bytes());
    OsString::from_vec(name)
}

fn tree(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn walk(root: &Path, relative: &Path, entries: &mut BTreeMap<PathBuf, Option<Vec<u8>>>) {
        for entry in fs::read_dir(root.join(relative)).unwrap() {
            let entry = entry.unwrap();
            let path = relative.join(entry.file_name());
            let directory = entry.file_type().unwrap().is_dir();
            entries.insert(
                path.clone(),
                if directory {
                    None
                } else {
                    Some(fs::read(entry.path()).unwrap())
                },
            );
            if directory {
                walk(root, &path, entries);
            }
        }
    }
    let mut entries = BTreeMap::new();
    walk(root, Path::new(""), &mut entries);
    entries
}

#[test]
fn generated_unrepresentable_names_do_not_alias_visible_documents_or_folders() {
    for (bytes, replacement) in NAMES {
        for prefix in ["probe-", "中文😀-", "space #- "] {
            for parent in ["", "parent"] {
                for directory in [false, true] {
                    let (_temporary, registry) = fixture();
                    let vault = registry.vault("default").unwrap();
                    let base = vault.root.join(parent);
                    fs::create_dir_all(&base).unwrap();
                    let suffix = if directory { "" } else { ".md" };
                    let name = format!("{prefix}{replacement}{suffix}");
                    let opaque = base.join(raw_name(prefix, bytes, suffix));
                    let visible = base.join(&name);
                    let (opaque_file, visible_file) = if directory {
                        fs::create_dir(&opaque).unwrap();
                        fs::create_dir(&visible).unwrap();
                        (opaque.join("note.md"), visible.join("note.md"))
                    } else {
                        (opaque, visible)
                    };
                    fs::write(&opaque_file, "# Opaque\nopaque-only sentinel").unwrap();
                    fs::write(&visible_file, "# Visible\nvisible-only sentinel").unwrap();
                    let expected = format!(
                        "{}{}{}",
                        if parent.is_empty() {
                            String::new()
                        } else {
                            format!("{parent}/")
                        },
                        name,
                        if directory { "/note.md" } else { "" }
                    );
                    let scan = registry.scan("default").unwrap();
                    assert_eq!(scan.skipped, 1);
                    assert_eq!(
                        scan.documents
                            .iter()
                            .map(|document| document.relative.as_str())
                            .collect::<Vec<_>>(),
                        [expected.as_str()]
                    );
                    let browsed = registry.browse("default", parent).unwrap();
                    assert_eq!(browsed.skipped, 1);
                    assert_eq!(browsed.documents.len(), usize::from(!directory));
                    assert_eq!(browsed.directories.len(), usize::from(directory));
                    if directory {
                        assert_eq!(browsed.directories[0].name, name);
                    }
                    let visible = registry.search("visible", "default", 20, 0).unwrap();
                    assert_eq!(visible["total"], 1);
                    assert_eq!(
                        visible["results"][0]["uri"],
                        resource_uri("default", &expected)
                    );
                    assert_eq!(
                        registry.search("opaque", "default", 20, 0).unwrap()["total"],
                        0
                    );
                    assert_eq!(
                        fs::read(&opaque_file).unwrap(),
                        b"# Opaque\nopaque-only sentinel"
                    );
                    assert_eq!(
                        fs::read(&visible_file).unwrap(),
                        b"# Visible\nvisible-only sentinel"
                    );
                }
            }
        }
    }
}

#[test]
fn generated_directory_versions_hash_opaque_names_and_bytes_without_aliases() {
    for (bytes, replacement) in NAMES {
        for prefix in ["probe-", ".hidden-"] {
            for directory in [false, true] {
                let (_temporary, registry) = fixture();
                let vault = registry.vault("default").unwrap();
                let base = vault.root.join("folder");
                fs::create_dir(&base).unwrap();
                let opaque = base.join(raw_name(prefix, bytes, ""));
                let visible = base.join(format!("{prefix}{replacement}"));
                let (opaque_file, visible_file) = if directory {
                    fs::create_dir(&opaque).unwrap();
                    fs::create_dir(&visible).unwrap();
                    (opaque.join("asset.bin"), visible.join("asset.bin"))
                } else {
                    (opaque, visible)
                };
                fs::write(&opaque_file, b"Opaque A").unwrap();
                fs::write(&visible_file, b"Visible!").unwrap();
                let before = snapshot(&vault.root, "folder").unwrap();
                assert_eq!(before.1, 2);
                assert_eq!(
                    registry.browse("default", "").unwrap().directories[0].version,
                    before.0
                );
                let modified = fs::metadata(&opaque_file).unwrap().modified().unwrap();
                fs::write(&opaque_file, b"Opaque B").unwrap();
                fs::File::options()
                    .write(true)
                    .open(&opaque_file)
                    .unwrap()
                    .set_times(fs::FileTimes::new().set_modified(modified))
                    .unwrap();
                assert_eq!(
                    fs::metadata(&opaque_file).unwrap().modified().unwrap(),
                    modified
                );
                let after = snapshot(&vault.root, "folder").unwrap();
                assert_eq!(after.1, 2);
                assert_ne!(
                    after.0, before.0,
                    "{prefix}{replacement}, directory={directory}"
                );
                assert_eq!(
                    registry.browse("default", "").unwrap().directories[0].version,
                    after.0
                );
                assert_eq!(fs::read(&visible_file).unwrap(), b"Visible!");
                assert_eq!(fs::read(&opaque_file).unwrap(), b"Opaque B");
            }
        }
    }
}

#[test]
fn generated_relocations_keep_opaque_names_and_reject_unrecordable_full_inventories() {
    for (bytes, replacement) in NAMES {
        for hidden in [false, true] {
            let (_temporary, registry) = fixture();
            let vault = registry.vault("default").unwrap();
            let prefix = if hidden { ".probe-" } else { "probe-" };
            let opaque = vault.root.join(raw_name(prefix, bytes, ".md"));
            let visible_name = format!("{prefix}{replacement}.md");
            fs::write(&opaque, "Opaque source.").unwrap();
            assert!(!collision(&vault.root, "", &visible_name, "").unwrap());
            fs::write(vault.root.join(&visible_name), "Visible source.").unwrap();
            assert!(collision(&vault.root, "", &visible_name, "").unwrap());
            fs::create_dir(vault.root.join("docs")).unwrap();
            fs::create_dir(vault.root.join("archive")).unwrap();
            fs::write(vault.root.join("docs/note.md"), "# Note").unwrap();
            let document = registry
                .document(&resource_uri("default", "docs/note.md"))
                .unwrap();
            let folder = registry.entry(&resource_uri("default", "docs")).unwrap();
            let before = tree(&vault.root);
            for links in [false, true] {
                for (uri, name, version) in [
                    (&document.uri, "renamed.md", &document.version),
                    (&folder.uri, "renamed", &folder.version),
                ] {
                    if !links && uri == &document.uri {
                        continue;
                    }
                    let error = registry
                        .rename(uri, name, version, "", links)
                        .expect_err("unrecordable path was accepted");
                    assert_eq!(error.status, 409);
                    assert_eq!(
                        error.message,
                        "目录含非 UTF-8 文件名，请先在文件系统中重命名"
                    );
                    assert_eq!(tree(&vault.root), before);
                }
            }
            let renamed = registry
                .rename(&document.uri, "renamed.md", &document.version, "", false)
                .unwrap();
            assert_eq!(renamed["uri"], resource_uri("default", "docs/renamed.md"));
            assert_eq!(renamed["version"], document.version);
            let mut expected = before;
            expected.remove(Path::new("docs/note.md"));
            expected.insert(PathBuf::from("docs/renamed.md"), Some(b"# Note".to_vec()));
            let actual = tree(&vault.root)
                .into_iter()
                .filter(|(path, _)| !path.starts_with(".coral-backups"))
                .collect::<BTreeMap<_, _>>();
            assert_eq!(actual, expected);
        }
    }
}
