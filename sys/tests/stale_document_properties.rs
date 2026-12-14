use coral::{config::Config, content::resource_uri, vault::Registry};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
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

fn recovery_files(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    let mut files = BTreeMap::new();
    let mut pending = vec![PathBuf::from(".coral-backups"), PathBuf::from(".trash")];
    while let Some(relative) = pending.pop() {
        let path = root.join(&relative);
        if path.is_dir() {
            for entry in fs::read_dir(&path).unwrap() {
                pending.push(relative.join(entry.unwrap().file_name()));
            }
            files.insert(relative, None);
        } else {
            files.insert(relative, Some(fs::read(path).unwrap()));
        }
    }
    files
}

#[test]
fn generated_stale_reads_and_deletes_keep_external_bytes_and_recovery_files() {
    for name in ["plain.md", "中文 空格.md", "emoji😀 #100%.md"] {
        for (old, replacement) in [
            ("Original:\nAmber.\n", "External:\nBirch.\n"),
            (
                "\u{feff}---\r\ntitle: 中文\r\n---\r\n原始😀\0\r\n",
                "\u{feff}---\r\ntitle: 文字\r\n---\r\n外部𠮷\0\r\n",
            ),
        ] {
            assert_eq!(old.len(), replacement.len());
            for schedule in ["overwrite", "same-mtime", "rename-over"] {
                for read_first in [true, false] {
                    let directory = tempfile::tempdir().unwrap();
                    let registry = Registry::new(Config {
                        data_dir: directory.path().into(),
                        ..Config::default()
                    })
                    .unwrap();
                    let vault = registry.vault("default").unwrap();
                    fs::write(vault.root.join("retained.md"), "Retained original.\n").unwrap();
                    let retained_uri = resource_uri("default", "retained.md");
                    let retained = registry.document(&retained_uri).unwrap();
                    let retained = registry
                        .update(&retained_uri, "Retained in trash.\n", &retained.version)
                        .unwrap();
                    registry
                        .delete(&retained_uri, &retained.version, "", false)
                        .unwrap();

                    let path = vault.root.join(name);
                    fs::write(&path, old).unwrap();
                    let uri = resource_uri("default", name);
                    let original = registry.document(&uri).unwrap();
                    let family = registry.family(&uri).unwrap();
                    assert!(!family.grouped);
                    assert!(family.issue.is_empty());
                    assert_eq!(family.versions.len(), 1);
                    let original_read = registry
                        .read(&uri, 0, 64000, None, &original.version)
                        .unwrap();
                    assert_eq!(original_read["content"], old);
                    let modified = fs::metadata(&path).unwrap().modified().unwrap();
                    if schedule == "rename-over" {
                        let temporary = vault.root.join(".external-replacement.tmp");
                        fs::write(&temporary, replacement).unwrap();
                        set_modified(&temporary, modified);
                        fs::rename(temporary, &path).unwrap();
                    } else {
                        fs::write(&path, replacement).unwrap();
                        if schedule == "same-mtime" {
                            set_modified(&path, modified);
                        }
                    }
                    let metadata = fs::metadata(&path).unwrap();
                    assert_eq!(metadata.len(), old.len() as u64);
                    if schedule != "overwrite" {
                        assert_eq!(metadata.modified().unwrap(), modified);
                    }
                    let recovery_before = recovery_files(&vault.root);
                    let trash_before = registry.list_trash("default").unwrap();
                    let operations = if read_first {
                        ["read", "delete"]
                    } else {
                        ["delete", "read"]
                    };
                    for operation in operations {
                        let error = match operation {
                            "read" => registry.read(&uri, 0, 64000, None, &original.version),
                            _ => registry.delete(&uri, &original.version, "", false),
                        }
                        .unwrap_err();
                        assert_eq!(error.status, 409, "{name}: {schedule}: {operation}");
                        assert_eq!(
                            fs::read(&path).unwrap(),
                            replacement.as_bytes(),
                            "{name}: {schedule}: {operation}"
                        );
                        assert_eq!(recovery_files(&vault.root), recovery_before);
                        assert_eq!(registry.list_trash("default").unwrap(), trash_before);
                    }
                    let (bytes, metadata) = registry.download(&uri).unwrap();
                    assert_eq!(bytes, replacement.as_bytes());
                    assert_ne!(metadata["version"], original.version);
                    let current = registry.read(&uri, 0, 64000, None, "").unwrap();
                    assert_eq!(current["content"], replacement);
                    assert_eq!(current["version"], metadata["version"]);
                    let current = registry
                        .read(&uri, 0, 64000, None, metadata["version"].as_str().unwrap())
                        .unwrap();
                    assert_eq!(current["content"], replacement);
                    assert_eq!(fs::read(&path).unwrap(), replacement.as_bytes());
                    assert_eq!(recovery_files(&vault.root), recovery_before);
                    assert_eq!(registry.list_trash("default").unwrap(), trash_before);
                }
            }
        }
    }
}
