use crate::{Error, config::Config, content::*, trash::transfer_captured, vault::*};
use serde_json::json;
use std::{fs, path::Path};

fn replace(root: &Path, name: &str, bytes: &[u8]) {
    let temporary = root.join(format!("editor-{}", new_id()));
    fs::write(&temporary, bytes).unwrap();
    fs::rename(temporary, root.join(name)).unwrap();
}

fn contains(root: &Path, bytes: &[u8]) -> bool {
    fs::read_dir(root).unwrap().any(|entry| {
        let path = entry.unwrap().path();
        if path.is_dir() {
            contains(&path, bytes)
        } else {
            fs::read(path).unwrap() == bytes
        }
    })
}

#[test]
fn generated_transfer_schedules_preserve_external_bytes_and_recovery_paths() {
    for raw in ["", "中文😀\r\nbody", "percent % # [link]", "\0binary"] {
        for scenario in 0..8 {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path();
            let original = format!("original:{raw}").into_bytes();
            let external = format!("external:{raw}").into_bytes();
            let newer = format!("newer:{raw}").into_bytes();
            fs::write(root.join("source.md"), &original).unwrap();
            let mut written = vec![];
            let result = transfer_captured(
                root,
                "source.md",
                "target.md",
                &digest(&original),
                |phase| {
                    let holding = || {
                        fs::read_dir(root.join(".coral-backups"))
                            .unwrap()
                            .next()
                            .unwrap()
                            .unwrap()
                            .path()
                    };
                    match (scenario, phase) {
                        (1, "after-link") | (2, "after-source-capture") => {
                            replace(root, "source.md", &external);
                            written.push(external.clone());
                        }
                        (3, "after-source-capture") | (4 | 5, "before-target-rollback") => {
                            replace(root, "target.md", &external);
                            written.push(external.clone());
                        }
                        (4 | 5, "after-link") => {
                            return Err(Error::new(500, "injected transfer failure"));
                        }
                        (5, "after-target-capture") => {
                            replace(root, "target.md", &newer);
                            written.push(newer.clone());
                        }
                        (6, "after-source-capture") => {
                            fs::write(holding().join("source"), &external).unwrap();
                            written.push(external.clone());
                        }
                        (7, "before-holding-cleanup") => {
                            fs::write(holding().join("extra"), &external).unwrap();
                            written.push(external.clone());
                        }
                        _ => {}
                    }
                    Ok(())
                },
            );
            if scenario == 0 {
                result.unwrap();
                assert!(!root.join("source.md").exists());
                assert_eq!(fs::read(root.join("target.md")).unwrap(), original);
                continue;
            }
            let error = result.unwrap_err();
            let recovery = &error.details["transfer_recovery"];
            assert_eq!(recovery["partial"], true, "{scenario}: {error:?}");
            assert_eq!(recovery["completed"], scenario == 7);
            for path in recovery["retained_paths"].as_array().unwrap() {
                let path = path.as_str().unwrap();
                assert!(!Path::new(path).is_absolute());
                assert!(root.join(path).exists());
                assert!(error.message.contains(path));
            }
            for bytes in written {
                assert!(
                    contains(root, &bytes),
                    "scenario {scenario} lost external bytes"
                );
            }
            if scenario != 6 {
                assert!(contains(root, &original));
            }
            if scenario == 1 || scenario == 2 {
                assert_eq!(fs::read(root.join("source.md")).unwrap(), external);
            }
            if scenario == 5 {
                assert_eq!(fs::read(root.join("target.md")).unwrap(), newer);
            }
        }
    }
}

#[test]
fn language_rollback_retains_translation_and_prior_recovery_content() {
    for scenario in 0..3 {
        let directory = tempfile::tempdir().unwrap();
        let r = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let source = r
            .create("default", "Original", "原始内容。", Metadata::new(), "", "")
            .unwrap();
        let vault = r.vault("default").unwrap();
        let mut created = vec![];
        let mut withdrawn = std::path::PathBuf::new();
        let error = r
            .create_language_with_hook(
                &source.uri,
                "en",
                "Read the source.",
                &source.version,
                ("zh", "Translation"),
                || {
                    created = fs::read(vault.root.join("Original.en.md")).unwrap();
                    let operation = fs::read_dir(vault.root.join(".coral-backups"))
                        .unwrap()
                        .next()
                        .unwrap()
                        .unwrap()
                        .path();
                    withdrawn = operation.join("withdrawn-language.md");
                    if scenario == 1 {
                        replace(&vault.root, "Original.en.md", b"External translation.");
                    }
                    if scenario == 2 {
                        fs::write(&withdrawn, b"Prior recovery.").unwrap();
                    }
                    let mut error = Error::new(500, "injected source-save failure");
                    error.details = json!({"original_detail":"preserved"});
                    Err(error)
                },
            )
            .err()
            .unwrap();
        assert_eq!(error.status, 500);
        assert_eq!(error.details["original_detail"], "preserved");
        assert_eq!(error.details["recovery"]["partial"], scenario != 0);
        assert_eq!(r.document(&source.uri).unwrap().raw, source.raw);
        if scenario == 0 {
            assert!(!vault.root.join("Original.en.md").exists());
            assert_eq!(fs::read(withdrawn).unwrap(), created);
        } else {
            let expected = if scenario == 1 {
                b"External translation.".to_vec()
            } else {
                created
            };
            assert_eq!(
                fs::read(vault.root.join("Original.en.md")).unwrap(),
                expected
            );
            if scenario == 2 {
                assert_eq!(fs::read(withdrawn).unwrap(), b"Prior recovery.");
            }
            let reason = error.details["recovery"]["conflicts"][0]["reason"]
                .as_str()
                .unwrap();
            assert!(reason.contains("Original.en.md") && reason.contains("withdrawn-language.md"));
        }
    }
}

#[test]
fn batch_recovery_reports_captures_and_preserves_recreated_sources() {
    for scenario in 0..3 {
        let directory = tempfile::tempdir().unwrap();
        let r = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = r.vault("default").unwrap();
        fs::write(vault.root.join("first.md"), b"original").unwrap();
        fs::write(vault.root.join("second.md"), b"second").unwrap();
        let moves = vec![
            (
                "first.md".into(),
                ".trash/batch/first.md".into(),
                digest(b"original"),
            ),
            (
                "second.md".into(),
                ".trash/batch/second.md".into(),
                digest(b"second"),
            ),
        ];
        let mut calls = 0;
        let error = r
            .transfer_batch_with(&vault, &moves, "batch", |from, to, version| {
                calls += 1;
                if calls == 2 && scenario == 0 {
                    replace(&vault.root, "first.md", b"external");
                    return Err(Error::new(500, "injected second-file failure"));
                }
                if calls == 2 && scenario == 2 {
                    replace(&vault.root, ".trash/batch/first.md", b"external");
                }
                transfer_captured(&vault.root, from, to, version, |phase| {
                    if calls == 1 && scenario == 1 && phase == "after-source-capture" {
                        replace(&vault.root, from, b"external");
                    }
                    Ok(())
                })
            })
            .unwrap_err();
        assert_eq!(error.details["recovery"]["partial"], true);
        assert!(contains(&vault.root, b"external"));
        if scenario != 2 {
            assert!(contains(&vault.root, b"original"));
        }
        assert!(contains(&vault.root, b"second"));
        if scenario == 1 {
            assert!(
                !error.details["recovery"]["transfers"]
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
            assert!(
                !error.details["recovery"]["conflicts"]
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
        }
    }
}
