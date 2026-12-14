use crate::{
    Error,
    config::{Config, VaultConfig},
    content::*,
    languages::recovery_error,
    trash::{transfer_captured, transfer_file},
    vault::*,
};
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    fs,
    io::Write,
    path::{Path, PathBuf},
    rc::Rc,
};

type FailureHook = Box<dyn FnMut(&Path, &str) -> crate::Result<()>>;

thread_local! {
    static FAILURE_HOOK: RefCell<Option<FailureHook>> = const { RefCell::new(None) };
}

struct FailureGuard;

impl Drop for FailureGuard {
    fn drop(&mut self) {
        FAILURE_HOOK.with_borrow_mut(|hook| *hook = None);
    }
}

fn fail_during(
    root: PathBuf,
    mut action: impl FnMut(&str) -> crate::Result<()> + 'static,
) -> FailureGuard {
    FAILURE_HOOK.with_borrow_mut(|hook| {
        assert!(hook.is_none());
        *hook = Some(Box::new(move |requested, phase| {
            if requested == root {
                action(phase)
            } else {
                Ok(())
            }
        }));
    });
    FailureGuard
}

pub(crate) fn apply_failure(root: &Path, phase: &str) -> crate::Result<()> {
    FAILURE_HOOK.with_borrow_mut(|hook| hook.as_mut().map_or(Ok(()), |hook| hook(root, phase)))
}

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
    let mut inputs = vec![
        b"".to_vec(),
        "中文😀\r\nbody".as_bytes().to_vec(),
        "中文😀\r\noriginal body".as_bytes().to_vec(),
        b"percent % # [link]".to_vec(),
        b"\0binary".to_vec(),
        vec![0xff, 0xfe, 0, b'\r', b'\n'],
    ];
    inputs.push((0..=255).cycle().take(512).collect());
    for raw in inputs {
        for scenario in 0..8 {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path();
            let original = [b"original:", raw.as_slice()].concat();
            let external = [b"external-one:", raw.as_slice()].concat();
            let newer = [b"external-two:", raw.as_slice()].concat();
            fs::write(root.join("source.md"), &original).unwrap();
            let mut written = vec![];
            let result = transfer_captured(
                root,
                "source.md",
                "target.md",
                &digest(&original),
                |phase| {
                    let holding = || {
                        let operations = fs::read_dir(root.join(".coral-backups"))
                            .unwrap()
                            .collect::<std::io::Result<Vec<_>>>()
                            .unwrap();
                        assert_eq!(operations.len(), 1);
                        operations[0].path()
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
                assert!(
                    fs::read_dir(root.join(".coral-backups"))
                        .unwrap()
                        .next()
                        .is_none()
                );
                let names: std::collections::BTreeSet<_> = fs::read_dir(root)
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name())
                    .collect();
                assert_eq!(
                    names,
                    [
                        std::ffi::OsString::from("target.md"),
                        std::ffi::OsString::from(".coral-backups")
                    ]
                    .into()
                );
                continue;
            }
            let error = result.unwrap_err();
            let recovery = &error.details["transfer_recovery"];
            assert_eq!(recovery["partial"], true, "{scenario}: {error:?}");
            assert_eq!(recovery["completed"], scenario == 7);
            let retained = recovery["retained_paths"].as_array().unwrap();
            assert!(!retained.is_empty());
            for path in retained {
                let path = path.as_str().unwrap();
                assert!(!Path::new(path).is_absolute());
                assert!(
                    Path::new(path)
                        .components()
                        .all(|part| matches!(part, std::path::Component::Normal(_)))
                );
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
fn generated_recovery_wrappers_preserve_transfer_details_and_report_partial_state() {
    for (from, retained, operation) in [
        (
            "notes/original.md",
            ".coral-backups/transfer-recovery/source",
            "operation",
        ),
        (
            "notes/original.md",
            ".coral-transfer-recovery.tmp/captured",
            "operation",
        ),
        ("中文😀.md", "renamed.md", "operation"),
        ("中文😀/source #%.md", "中文😀/captured #%.md", "恢复😀"),
        ("", "", ""),
    ] {
        for status in [409, 500] {
            for completed in [false, true] {
                for (transfer_partial, conflict, expected_partial, suffix) in [
                    (false, false, false, "；本次操作已撤回"),
                    (false, true, true, "；部分更改未撤回，备份及操作记录已保留"),
                    (true, false, true, "；部分更改未撤回，备份及操作记录已保留"),
                    (true, true, true, "；部分更改未撤回，备份及操作记录已保留"),
                ] {
                    let transfer = json!({
                        "partial": transfer_partial,
                        "completed": completed,
                        "from": from,
                        "retained_paths": [retained],
                        "extra_detail": {"retained": ["原始", 42]}
                    });
                    let original_details = json!({
                        "transfer_recovery": transfer,
                        "original_detail": {"unchanged": ["中文😀", null]}
                    });
                    let cause = Error {
                        status,
                        message: "移动期间内容已变化".into(),
                        details: original_details.clone(),
                    };
                    let conflicts = if conflict {
                        vec![json!({"uri":from,"reason":"内容已变化"})]
                    } else {
                        vec![]
                    };
                    let wrapped = recovery_error(
                        cause.clone(),
                        operation,
                        conflicts.clone(),
                        vec![from.into()],
                    );
                    assert_eq!(wrapped.status, status);
                    assert_eq!(wrapped.message, format!("移动期间内容已变化{suffix}"));
                    assert_eq!(cause.details, original_details);
                    assert_eq!(cause.message, "移动期间内容已变化");
                    assert_eq!(
                        wrapped.details,
                        json!({
                            "transfer_recovery": transfer,
                            "original_detail": {"unchanged": ["中文😀", null]},
                            "recovery": {
                                "operation_id": operation,
                                "partial": expected_partial,
                                "conflicts": conflicts,
                                "affected_uris": [from]
                            }
                        })
                    );
                }
            }
        }
    }
}

#[cfg(any(unix, windows))]
#[test]
fn generated_configured_root_aliases_keep_nested_recovery_paths_and_external_bytes() {
    for nested in ["nested", "中文 空格/下层", "emoji😀/% #"] {
        for raw in ["", "中文😀\r\nbody", "\0binary"] {
            let directory = tempfile::tempdir().unwrap();
            let physical = directory.path().join("physical-root");
            let alias = directory.path().join("configured-root");
            fs::create_dir(&physical).unwrap();
            #[cfg(unix)]
            std::os::unix::fs::symlink(&physical, &alias).unwrap();
            #[cfg(windows)]
            {
                let output = std::process::Command::new("cmd.exe")
                    .args(["/d", "/c", "mklink", "/j"])
                    .arg(&alias)
                    .arg(fs::canonicalize(&physical).unwrap())
                    .output()
                    .unwrap();
                assert!(output.status.success(), "{output:?}");
                assert!(alias.is_dir(), "alias={alias:?}, output={output:?}");
            }
            let mut config = Config {
                data_dir: directory.path().join("data"),
                ..Config::default()
            };
            config.vaults.insert(
                "alias".into(),
                VaultConfig {
                    path: alias.clone(),
                    ..VaultConfig::default()
                },
            );
            let registry = Registry::new(config).unwrap();
            let vault = registry.vault("alias").unwrap();
            assert_eq!(vault.root, alias);
            let from = format!("{nested}/source.md");
            let to = format!("{nested}/target.md");
            let original = format!("original:{raw}").into_bytes();
            let external = format!("external:{raw}").into_bytes();
            fs::create_dir_all(physical.join(nested)).unwrap();
            fs::write(physical.join(&from), &original).unwrap();
            let version = digest(&original);
            let error = transfer_captured(&vault.root, &from, &to, &version, |phase| {
                if phase == "after-link" {
                    replace(&vault.root, &from, &external);
                }
                Ok(())
            })
            .unwrap_err();
            assert_eq!(error.status, 409);
            let recovery = &error.details["transfer_recovery"];
            assert_eq!(recovery["partial"], true);
            assert_eq!(recovery["completed"], false);
            assert_eq!(recovery["from"], from);
            assert_eq!(recovery["to"], to);
            assert_eq!(fs::read(alias.join(&from)).unwrap(), external);
            assert_eq!(fs::read(physical.join(&from)).unwrap(), external);
            assert_eq!(fs::read(alias.join(&to)).unwrap(), original);
            assert_eq!(fs::read(physical.join(&to)).unwrap(), original);
            let mut retained_bytes = vec![];
            let mut manifests = 0;
            for value in recovery["retained_paths"].as_array().unwrap() {
                let relative = value.as_str().unwrap();
                let path = Path::new(relative);
                assert!(!path.is_absolute());
                assert!(
                    path.components()
                        .all(|part| matches!(part, std::path::Component::Normal(_)))
                );
                assert!(error.message.contains(relative));
                assert_eq!(
                    fs::canonicalize(alias.join(path)).unwrap(),
                    fs::canonicalize(physical.join(path)).unwrap()
                );
                let bytes = fs::read(alias.join(path)).unwrap();
                assert_eq!(bytes, fs::read(physical.join(path)).unwrap());
                if path.file_name().unwrap() == "state.json" {
                    manifests += 1;
                    let state: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(state, json!({"from":from,"to":to,"version":version}));
                } else {
                    retained_bytes.push(bytes);
                }
            }
            assert_eq!(manifests, 1);
            assert!(retained_bytes.contains(&original));
            assert!(retained_bytes.contains(&external));
        }
    }
}

#[test]
fn language_rollback_retains_translation_and_prior_recovery_content() {
    let boundary = "x".repeat(256);
    for raw in [
        None,
        Some("中文😀\r\nbody"),
        Some(""),
        Some("\0body"),
        Some(boundary.as_str()),
    ] {
        for scenario in 0..3 {
            let directory = tempfile::tempdir().unwrap();
            let r = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let vault = r.vault("default").unwrap();
            let source = if let Some(raw) = raw {
                fs::write(vault.root.join("original.md"), format!("# Source\n{raw}")).unwrap();
                r.document(&resource_uri("default", "original.md")).unwrap()
            } else {
                r.create("default", "Original", "原始内容。", Metadata::new(), "", "")
                    .unwrap()
            };
            let target = format!("{}.en.md", source.relative.strip_suffix(".md").unwrap());
            let external = raw.map_or_else(
                || b"External translation.".to_vec(),
                |raw| format!("external translated bytes:{raw}").into_bytes(),
            );
            let incumbent = raw.map_or_else(
                || b"Prior recovery.".to_vec(),
                |raw| format!("existing recovery bytes:{raw}").into_bytes(),
            );
            let translation = raw.map_or_else(
                || "Read the source.".into(),
                |raw| format!("# Translation\n{raw}"),
            );
            let mut created = vec![];
            let mut withdrawn = PathBuf::new();
            let mut calls = 0;
            let error = r
                .create_language_with_hook(
                    &source.uri,
                    "en",
                    &translation,
                    &source.version,
                    ("zh", "Translation"),
                    || {
                        calls += 1;
                        created = fs::read(vault.root.join(&target)).unwrap();
                        let operations = fs::read_dir(vault.root.join(".coral-backups"))
                            .unwrap()
                            .collect::<std::io::Result<Vec<_>>>()
                            .unwrap();
                        assert_eq!(operations.len(), 1);
                        withdrawn = operations[0].path().join("withdrawn-language.md");
                        if scenario == 1 {
                            replace(&vault.root, &target, &external);
                        }
                        if scenario == 2 {
                            fs::write(&withdrawn, &incumbent).unwrap();
                        }
                        let mut error = Error::new(500, "injected source-save failure");
                        error.details = json!({"original_detail":"preserved"});
                        Err(error)
                    },
                )
                .err()
                .unwrap();
            assert_eq!(calls, 1);
            assert_eq!(error.status, 500);
            assert_eq!(error.details["original_detail"], "preserved");
            assert_eq!(error.details["recovery"]["partial"], scenario != 0);
            assert_eq!(r.document(&source.uri).unwrap().raw, source.raw);
            assert_eq!(
                fs::read(vault.root.join(&source.relative)).unwrap(),
                source.raw.as_bytes()
            );
            if scenario == 0 {
                assert!(!vault.root.join(&target).exists());
                assert_eq!(fs::read(withdrawn).unwrap(), created);
            } else {
                let expected = if scenario == 1 { &external } else { &created };
                assert_eq!(fs::read(vault.root.join(&target)).unwrap(), *expected);
                if scenario == 2 {
                    assert_eq!(fs::read(withdrawn).unwrap(), incumbent);
                }
                let conflicts = error.details["recovery"]["conflicts"].as_array().unwrap();
                assert_eq!(conflicts.len(), 1);
                assert_eq!(conflicts[0]["uri"], resource_uri("default", &target));
                let reason = conflicts[0]["reason"].as_str().unwrap();
                assert!(reason.contains(&target) && reason.contains("withdrawn-language.md"));
            }
        }
    }
}

#[test]
fn language_source_link_failures_preserve_original_fixtures() {
    for (title, filename, external) in [
        ("Rollback", "rollback", None),
        ("Concurrent", "concurrent", Some("# External writing")),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let r = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = r.vault("default").unwrap();
        let source = r
            .create(
                "default",
                title,
                "# Original",
                Metadata::new(),
                filename,
                "",
            )
            .unwrap();
        let target = format!("{filename}.en.md");
        let root = vault.root.clone();
        let translated = target.clone();
        let calls = Rc::new(Cell::new(0));
        let observed_calls = calls.clone();
        let guard = fail_during(vault.root.clone(), move |phase| {
            if phase == "before-file-replace" {
                observed_calls.set(observed_calls.get() + 1);
                let temporary: Vec<_> = fs::read_dir(&root)
                    .unwrap()
                    .map(|entry| entry.unwrap().path())
                    .filter(|path| {
                        path.file_name().unwrap().to_str().is_some_and(|name| {
                            name.starts_with(".coral-") && name.ends_with(".tmp")
                        })
                    })
                    .collect();
                assert_eq!(temporary.len(), 1);
                let (_, body) =
                    parse_markdown(&fs::read_to_string(&temporary[0]).unwrap()).unwrap();
                assert_eq!(body, "# Original");
                fs::remove_file(&temporary[0]).unwrap();
                if let Some(external) = external {
                    fs::write(root.join(&translated), external).unwrap();
                }
            }
            Ok(())
        });
        let error = r
            .create_language(&source.uri, "en", "# Translation", &source.version, "", "")
            .err()
            .unwrap();
        drop(guard);
        assert_eq!(calls.get(), 1);
        assert_eq!(error.status, 404);
        assert_eq!(error.details["recovery"]["partial"], external.is_some());
        assert_eq!(r.document(&source.uri).unwrap().raw, source.raw);
        assert_eq!(
            fs::read(vault.root.join(&source.relative)).unwrap(),
            source.raw.as_bytes()
        );
        let captures: Vec<_> = fs::read_dir(vault.root.join(".coral-backups"))
            .unwrap()
            .map(|entry| entry.unwrap().path().join(&source.relative))
            .filter(|path| path.is_file())
            .collect();
        assert_eq!(captures.len(), 1);
        assert_eq!(fs::read(&captures[0]).unwrap(), source.raw.as_bytes());
        let conflicts = error.details["recovery"]["conflicts"].as_array().unwrap();
        if let Some(external) = external {
            assert_eq!(
                fs::read(vault.root.join(&target)).unwrap(),
                external.as_bytes()
            );
            assert_eq!(conflicts.len(), 1);
            assert_eq!(conflicts[0]["uri"], resource_uri("default", &target));
        } else {
            assert!(!vault.root.join(&target).exists());
            assert!(conflicts.is_empty());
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

#[test]
fn generated_transfer_wrappers_keep_bytes_and_refuse_incumbents_and_stale_versions() {
    for seed in 0..16 {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let from = format!("中文-{seed}%.md");
        let to = format!("moved-{seed}#.md");
        let content = format!("\u{feff}# Note {seed}\r\n😀\0").into_bytes();
        fs::write(root.join(&from), &content).unwrap();
        fs::write(root.join(&to), b"incumbent").unwrap();
        assert!(transfer_file(root, &from, &to, &digest(&content)).is_err());
        assert_eq!(fs::read(root.join(&to)).unwrap(), b"incumbent");
        assert_eq!(fs::read(root.join(&from)).unwrap(), content);
        fs::remove_file(root.join(&to)).unwrap();
        assert_eq!(
            transfer_file(root, &from, &to, "stale").unwrap_err().status,
            409
        );
        assert!(!root.join(&to).exists());
        transfer_file(root, &from, &to, &digest(&content)).unwrap();
        assert_eq!(fs::read(root.join(&to)).unwrap(), content);
        assert!(!root.join(&from).exists());
        transfer_file(root, &to, &from, &digest(&content)).unwrap();
        assert_eq!(fs::read(root.join(&from)).unwrap(), content);
        assert!(!root.join(&to).exists());
    }
}

#[test]
fn generated_batch_rollback_keeps_recreated_sources_and_original_seed_bytes() {
    for seed in 0..16 {
        let directory = tempfile::tempdir().unwrap();
        let r = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = r.vault("default").unwrap();
        let original = format!("original-{seed}");
        let external = format!("external-{seed}-中文😀");
        fs::write(vault.root.join("first.md"), &original).unwrap();
        fs::write(vault.root.join("second.md"), b"unchanged second").unwrap();
        let moves = vec![
            (
                "first.md".into(),
                ".trash/batch/first.md".into(),
                digest(original.as_bytes()),
            ),
            (
                "second.md".into(),
                ".trash/batch/second.md".into(),
                digest(b"unchanged second"),
            ),
        ];
        let calls = Rc::new(Cell::new(0));
        let observed_calls = calls.clone();
        let root = vault.root.clone();
        let replacement = external.clone();
        let guard = fail_during(vault.root.clone(), move |phase| {
            if phase == "before-transfer" {
                observed_calls.set(observed_calls.get() + 1);
                if observed_calls.get() == 2 {
                    replace(&root, "first.md", replacement.as_bytes());
                    return Err(Error::new(500, "injected second-file failure"));
                }
            }
            Ok(())
        });
        let error = r.transfer_batch(&vault, &moves, "batch").unwrap_err();
        drop(guard);
        assert_eq!(calls.get(), 2);
        assert_eq!(error.details["recovery"]["partial"], true);
        assert_eq!(
            fs::read(vault.root.join("first.md")).unwrap(),
            external.as_bytes()
        );
        assert_eq!(
            fs::read(vault.root.join(".trash/batch/first.md")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            fs::read(vault.root.join("second.md")).unwrap(),
            b"unchanged second"
        );
    }
}

#[test]
fn grouped_trash_failures_keep_valid_records_and_restore_both_languages() {
    let paths = ["docs/缓存 空格.md", "docs/缓存 空格.en.md"];
    let replacement = b"External replacement must survive";
    let early_edit = b"External update in the moved inode";
    let late_edit = b"External late edit";
    for suffix in ["", "中文😀\r\n", "[保留](assets/pixel.png) % #\r\n"] {
        for stage in [
            "delete",
            "restore",
            "recreated delete",
            "early external delete",
            "external delete",
        ] {
            let directory = tempfile::tempdir().unwrap();
            let r = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let vault = r.vault("default").unwrap();
            fs::create_dir_all(vault.root.join("docs/assets")).unwrap();
            let id = "00000000-0000-4000-8000-000000000001";
            let raw = [
                format!(
                    "---\r\ntitle: 缓存原理\r\ncoral_note_id: {id}\r\ncoral_language: zh\r\ncoral_primary: true\r\ncustom: [ a, b ]\r\n---\r\n# 缓存原理\r\n![图片](assets/pixel.png)\r\n{suffix}"
                ),
                format!(
                    "---\r\ntitle: Cache mechanics\r\ncoral_note_id: {id}\r\ncoral_language: en\r\ncoral_primary: false\r\n---\r\n# Cache mechanics\r\n![Image](assets/pixel.png)\r\n{suffix}"
                ),
            ];
            for (relative, bytes) in paths.iter().zip(&raw) {
                fs::write(vault.root.join(relative), bytes).unwrap();
            }
            fs::write(vault.root.join("docs/assets/pixel.png"), [1, 2, 3]).unwrap();
            let family = r.family(&resource_uri("default", paths[0])).unwrap();
            assert!(family.grouped);
            assert!(family.issue.is_empty());
            let initial_receipt = if stage == "restore" {
                Some(
                    r.delete(
                        &family.primary.uri,
                        &family.primary.version,
                        &family.signature(),
                        false,
                    )
                    .unwrap(),
                )
            } else {
                None
            };
            let calls = Rc::new(Cell::new(0));
            let observed_calls = calls.clone();
            let first = Rc::new(Cell::new(usize::MAX));
            let observed_first = first.clone();
            let root = vault.root.clone();
            let guard = fail_during(vault.root.clone(), move |phase| {
                if stage == "external delete" && phase == "after-transfers" {
                    observed_calls.set(observed_calls.get() + 1);
                    let batches = fs::read_dir(root.join(".trash"))
                        .unwrap()
                        .collect::<std::io::Result<Vec<_>>>()
                        .unwrap();
                    assert_eq!(batches.len(), 1);
                    fs::write(batches[0].path().join(paths[0]), late_edit).unwrap();
                } else if stage != "external delete" && phase == "before-transfer" {
                    observed_calls.set(observed_calls.get() + 1);
                    if observed_calls.get() == 2 {
                        if stage == "recreated delete" || stage == "early external delete" {
                            let moved: Vec<_> = (0..paths.len())
                                .filter(|index| !root.join(paths[*index]).exists())
                                .collect();
                            assert_eq!(moved.len(), 1);
                            let index = moved[0];
                            observed_first.set(index);
                            if stage == "recreated delete" {
                                fs::write(root.join(paths[index]), replacement).unwrap();
                            } else {
                                let batches = fs::read_dir(root.join(".trash"))
                                    .unwrap()
                                    .collect::<std::io::Result<Vec<_>>>()
                                    .unwrap();
                                assert_eq!(batches.len(), 1);
                                fs::write(batches[0].path().join(paths[index]), early_edit)
                                    .unwrap();
                                return Ok(());
                            }
                        }
                        return Err(Error::new(500, "second file failure"));
                    }
                }
                Ok(())
            });
            let error = if let Some(receipt) = &initial_receipt {
                r.restore_trash(
                    "default",
                    receipt["entry_id"].as_str().unwrap(),
                    receipt["version"].as_str().unwrap(),
                    false,
                )
                .unwrap_err()
            } else {
                r.delete(
                    &family.primary.uri,
                    &family.primary.version,
                    &family.signature(),
                    false,
                )
                .unwrap_err()
            };
            drop(guard);
            assert_eq!(calls.get(), if stage == "external delete" { 1 } else { 2 });
            let partial = matches!(
                stage,
                "recreated delete" | "early external delete" | "external delete"
            );
            assert_eq!(
                error.status,
                if stage == "early external delete" || stage == "external delete" {
                    409
                } else {
                    500
                }
            );
            assert_eq!(error.details["recovery"]["partial"], partial);
            assert_eq!(
                fs::read(vault.root.join("docs/assets/pixel.png")).unwrap(),
                [1, 2, 3]
            );
            let listing = r.list_trash("default").unwrap();
            assert_eq!(
                listing["skipped"], 0,
                "{stage}, suffix {suffix:?}: {listing}"
            );
            let items = listing["items"].as_array().unwrap();
            assert_eq!(items.len(), usize::from(stage != "delete"));
            if stage == "delete" {
                for (relative, bytes) in paths.iter().zip(&raw) {
                    assert_eq!(
                        fs::read(vault.root.join(relative)).unwrap(),
                        bytes.as_bytes()
                    );
                }
                continue;
            }
            let batch_id = items[0]["id"].as_str().unwrap();
            assert_eq!(error.details["recovery"]["operation_id"], batch_id);
            if let Some(receipt) = &initial_receipt {
                assert_eq!(items[0]["id"], receipt["entry_id"]);
            }
            let batch = vault.root.join(".trash").join(batch_id);
            let (_, record, version, mut retained) = r.trash_batch("default", batch_id).unwrap();
            assert_eq!(items[0]["version"], version);
            let edited_index = if stage == "external delete" || stage == "restore" {
                0
            } else {
                first.get()
            };
            let mut expected_paths = if stage == "restore" {
                paths.to_vec()
            } else {
                vec![paths[edited_index]]
            };
            if stage == "restore" {
                assert!(paths.contains(&record["path"].as_str().unwrap()));
            } else {
                assert_eq!(record["path"], paths[edited_index]);
            }
            assert_eq!(record["kind"], "file");
            assert_eq!(items[0]["kind"], "file");
            assert_eq!(items[0]["path"], record["path"]);
            expected_paths.sort();
            retained.sort();
            assert_eq!(retained, expected_paths);
            let mut recorded: Vec<_> = record["members"]
                .as_array()
                .unwrap()
                .iter()
                .map(|path| path.as_str().unwrap())
                .collect();
            recorded.sort();
            assert_eq!(recorded, expected_paths);
            for (index, relative) in paths.iter().enumerate() {
                let edited = stage != "restore" && index == edited_index;
                if stage == "restore" || edited && stage != "recreated delete" {
                    assert!(!vault.root.join(relative).exists());
                } else {
                    let expected = if edited {
                        replacement.as_slice()
                    } else {
                        raw[index].as_bytes()
                    };
                    assert_eq!(fs::read(vault.root.join(relative)).unwrap(), expected);
                }
                if expected_paths.contains(relative) {
                    let expected = if edited && stage == "early external delete" {
                        early_edit.as_slice()
                    } else if edited && stage == "external delete" {
                        late_edit.as_slice()
                    } else {
                        raw[index].as_bytes()
                    };
                    assert_eq!(fs::read(batch.join(relative)).unwrap(), expected);
                } else {
                    assert!(!batch.join(relative).exists());
                }
            }
            if stage == "recreated delete" {
                let record_bytes = fs::read(batch.join(".coral-trash.json")).unwrap();
                let error = r
                    .restore_trash(
                        "default",
                        batch_id,
                        items[0]["version"].as_str().unwrap(),
                        false,
                    )
                    .unwrap_err();
                assert_eq!(error.status, 409);
                assert!(error.message.contains("同名"));
                assert_eq!(r.list_trash("default").unwrap(), listing);
                assert_eq!(
                    fs::read(vault.root.join(paths[edited_index])).unwrap(),
                    replacement
                );
                assert_eq!(
                    fs::read(vault.root.join(paths[1 - edited_index])).unwrap(),
                    raw[1 - edited_index].as_bytes()
                );
                assert_eq!(
                    fs::read(batch.join(paths[edited_index])).unwrap(),
                    raw[edited_index].as_bytes()
                );
                assert_eq!(
                    fs::read(batch.join(".coral-trash.json")).unwrap(),
                    record_bytes
                );
                continue;
            }
            r.restore_trash(
                "default",
                batch_id,
                items[0]["version"].as_str().unwrap(),
                false,
            )
            .unwrap();
            for (index, relative) in paths.iter().enumerate() {
                let expected = if stage == "early external delete" && index == edited_index {
                    early_edit.as_slice()
                } else if stage == "external delete" && index == edited_index {
                    late_edit.as_slice()
                } else {
                    raw[index].as_bytes()
                };
                assert_eq!(fs::read(vault.root.join(relative)).unwrap(), expected);
            }
            assert!(
                r.list_trash("default").unwrap()["items"]
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
            assert_eq!(
                fs::read(vault.root.join("docs/assets/pixel.png")).unwrap(),
                [1, 2, 3]
            );
        }
    }
}

#[test]
fn relocation_rollback_keeps_hidden_external_additions_after_a_failed_link_save() {
    let directory = tempfile::tempdir().unwrap();
    let r = Registry::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let vault = r.vault("default").unwrap();
    fs::create_dir_all(vault.root.join("docs/nested")).unwrap();
    fs::write(vault.root.join("docs/nested/note.md"), b"# Note").unwrap();
    fs::write(vault.root.join("source.md"), b"[note](docs/nested/note.md)").unwrap();
    let entry = r.entry(&resource_uri("default", "docs")).unwrap();
    let calls = Rc::new(Cell::new(0));
    let observed_calls = calls.clone();
    let root = vault.root.clone();
    let guard = fail_during(vault.root.clone(), move |phase| {
        if phase == "before-replace" {
            observed_calls.set(observed_calls.get() + 1);
            fs::write(root.join("renamed/.external"), b"Concurrent addition").unwrap();
            return Err(Error::new(500, "write failed"));
        }
        Ok(())
    });
    let error = r
        .relocate(&entry.uri, "renamed", &entry.version, "", true, false)
        .unwrap_err();
    drop(guard);
    assert_eq!(calls.get(), 1);
    assert_eq!(error.status, 500);
    assert_eq!(
        fs::read(vault.root.join("renamed/.external")).unwrap(),
        b"Concurrent addition"
    );
    assert_eq!(error.details["recovery"]["partial"], true);
    assert_eq!(
        fs::read(vault.root.join("source.md")).unwrap(),
        b"[note](docs/nested/note.md)"
    );
}

#[test]
fn generated_in_place_move_edits_retain_external_bytes_and_recovery() {
    for external in ["External edit must survive", "中文 😀\0\r\n"] {
        for update_links in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let root = registry.vault("default").unwrap().root;
            fs::create_dir(root.join("docs")).unwrap();
            fs::create_dir(root.join("archive")).unwrap();
            fs::write(root.join("docs/note.md"), "# Original").unwrap();
            let document = registry
                .document(&resource_uri("default", "docs/note.md"))
                .unwrap();
            let hook_root = root.clone();
            let calls = Rc::new(Cell::new(0));
            let observed = calls.clone();
            let guard = fail_during(root.clone(), move |phase| {
                if phase == "after-link" {
                    observed.set(observed.get() + 1);
                    fs::write(hook_root.join("docs/note.md"), external).unwrap();
                    assert_eq!(
                        fs::read(hook_root.join("archive/note.md")).unwrap(),
                        external.as_bytes()
                    );
                }
                Ok(())
            });
            let error = registry
                .relocate(
                    &document.uri,
                    "archive/note.md",
                    &document.version,
                    "",
                    update_links,
                    false,
                )
                .unwrap_err();
            drop(guard);
            assert_eq!(calls.get(), 1);
            assert_eq!(error.status, 409);
            for path in ["docs/note.md", "archive/note.md"] {
                assert_eq!(fs::read(root.join(path)).unwrap(), external.as_bytes());
            }
            let recovery = &error.details["transfer_recovery"];
            assert_eq!(recovery["partial"], true);
            assert_eq!(recovery["completed"], false);
            assert_eq!(recovery["from"], "docs/note.md");
            assert_eq!(recovery["to"], "archive/note.md");
            let retained = recovery["retained_paths"].as_array().unwrap();
            assert!(retained.len() >= 3);
            for path in retained {
                let path = root.join(path.as_str().unwrap());
                assert!(path.is_file());
                if path.file_name().unwrap() != "state.json" {
                    assert_eq!(fs::read(path).unwrap(), external.as_bytes());
                }
            }
            assert_eq!(error.details["recovery"]["partial"], true);
            let operation = error.details["recovery"]["operation_id"].as_str().unwrap();
            assert_eq!(
                registry.report("default", operation).unwrap_err().status,
                404
            );
        }
    }
}

#[test]
fn generated_relocations_reject_edits_between_version_validation_and_inventory() {
    for grouped in [false, true] {
        for changed_member in 0..if grouped { 2 } else { 1 } {
            for note_version in [false, true] {
                let directory = tempfile::tempdir().unwrap();
                let registry = Registry::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let root = registry.vault("default").unwrap().root;
                fs::create_dir(root.join("archive")).unwrap();
                let id = new_id();
                let mut originals = vec![("note.md", "# Original".to_string())];
                if grouped {
                    originals = vec![
                        (
                            "note.md",
                            format!(
                                "---\ncoral_note_id: {id}\ncoral_language: zh\ncoral_primary: true\n---\n# Original"
                            ),
                        ),
                        (
                            "note.en.md",
                            format!(
                                "---\ncoral_note_id: {id}\ncoral_language: en\ncoral_primary: false\n---\n# English"
                            ),
                        ),
                    ];
                }
                for (path, raw) in &originals {
                    fs::write(root.join(path), raw).unwrap();
                }
                let document = registry
                    .document(&resource_uri("default", "note.md"))
                    .unwrap();
                let signature = if note_version {
                    registry.family(&document.uri).unwrap().signature()
                } else {
                    String::new()
                };
                let (changed_path, original) = &originals[changed_member];
                let external = format!("{original}\nExternal late edit 中文 😀");
                let changed_path = *changed_path;
                let hook_root = root.clone();
                let hook_external = external.clone();
                let calls = Rc::new(Cell::new(0));
                let observed = calls.clone();
                let guard = fail_during(root.clone(), move |phase| {
                    if phase == "before-relocation-inventory" {
                        observed.set(observed.get() + 1);
                        fs::write(hook_root.join(changed_path), &hook_external).unwrap();
                    }
                    Ok(())
                });
                let error = registry
                    .relocate(
                        &document.uri,
                        "archive/note.md",
                        &document.version,
                        &signature,
                        false,
                        false,
                    )
                    .unwrap_err();
                drop(guard);
                assert_eq!(calls.get(), 1);
                assert_eq!(error.status, 409);
                for (index, (path, raw)) in originals.iter().enumerate() {
                    assert_eq!(
                        fs::read(root.join(path)).unwrap(),
                        if index == changed_member {
                            external.as_bytes()
                        } else {
                            raw.as_bytes()
                        }
                    );
                    assert!(!root.join("archive").join(path).exists());
                }
            }
        }
    }
}

#[test]
fn generated_incomplete_language_moves_restore_only_unchanged_completed_members() {
    for rename in [false, true] {
        for (fail_at, external) in [
            (2, None),
            (2, Some("External edit must survive")),
            (2, Some("中文 😀\0\r\n")),
            (1, None),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let root = registry.vault("default").unwrap().root;
            fs::create_dir_all(root.join("docs/assets")).unwrap();
            fs::create_dir(root.join("archive")).unwrap();
            let id = new_id();
            let originals = [
                (
                    "docs/缓存 空格.md",
                    format!(
                        "---\r\ntitle: 缓存原理\r\ncoral_note_id: {id}\r\ncoral_language: zh\r\ncoral_primary: true\r\ncustom: [ a, b ]\r\n---\r\n# 缓存原理\r\n![图片](assets/pixel.png)\r\n"
                    ),
                ),
                (
                    "docs/缓存 空格.en.md",
                    format!(
                        "---\r\ntitle: Cache mechanics\r\ncoral_note_id: {id}\r\ncoral_language: en\r\ncoral_primary: false\r\n---\r\n# Cache mechanics\r\n![Image](assets/pixel.png)\r\n"
                    ),
                ),
            ];
            let destinations = if rename {
                ["docs/new.md", "docs/new.en.md"]
            } else {
                ["archive/缓存 空格.md", "archive/缓存 空格.en.md"]
            };
            for (path, raw) in &originals {
                fs::write(root.join(path), raw).unwrap();
            }
            fs::write(root.join("docs/assets/pixel.png"), [1, 2, 3]).unwrap();
            let selected = registry
                .document(&resource_uri("default", originals[0].0))
                .unwrap();
            let calls = Rc::new(Cell::new(0));
            let observed = calls.clone();
            let moved_index = Rc::new(Cell::new(usize::MAX));
            let observed_index = moved_index.clone();
            let hook_root = root.clone();
            let guard = fail_during(root.clone(), move |phase| {
                if phase == "before-relocation-transfer" {
                    observed.set(observed.get() + 1);
                    if observed.get() == fail_at {
                        let moved: Vec<_> = destinations
                            .iter()
                            .enumerate()
                            .filter(|(_, path)| hook_root.join(path).exists())
                            .collect();
                        assert_eq!(moved.len(), fail_at - 1);
                        if let Some(raw) = external {
                            observed_index.set(moved[0].0);
                            fs::write(hook_root.join(moved[0].1), raw).unwrap();
                        }
                        return Err(Error::new(500, "Injected transfer failure"));
                    }
                }
                Ok(())
            });
            let error = if rename {
                registry.rename(&selected.uri, "new.md", &selected.version, "", false)
            } else {
                registry.relocate(
                    &selected.uri,
                    destinations[0],
                    &selected.version,
                    "",
                    true,
                    false,
                )
            }
            .unwrap_err();
            drop(guard);
            assert_eq!(calls.get(), fail_at);
            assert_eq!(error.status, 500);
            assert_eq!(error.details["recovery"]["partial"], external.is_some());
            for (index, ((from, raw), to)) in originals.iter().zip(destinations).enumerate() {
                if let Some(raw) = external.filter(|_| moved_index.get() == index) {
                    assert_eq!(fs::read(root.join(to)).unwrap(), raw.as_bytes());
                    assert!(!root.join(from).exists());
                    let uri = resource_uri("default", to);
                    assert!(
                        error.details["recovery"]["affected_uris"]
                            .as_array()
                            .unwrap()
                            .contains(&json!(uri))
                    );
                    assert!(
                        error.details["recovery"]["conflicts"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|conflict| conflict["uri"] == uri)
                    );
                } else {
                    assert_eq!(fs::read(root.join(from)).unwrap(), raw.as_bytes());
                    assert!(!root.join(to).exists());
                }
            }
            if external.is_none() {
                assert_eq!(error.details["recovery"]["conflicts"], json!([]));
                assert_eq!(registry.family(&selected.uri).unwrap().versions.len(), 2);
            }
            assert_eq!(
                fs::read(root.join("docs/assets/pixel.png")).unwrap(),
                [1, 2, 3]
            );
        }
    }
}

#[test]
fn generated_versioned_external_write_schedules_keep_external_bytes() {
    let samples = [
        (b"old".as_slice(), "new😀".as_bytes()),
        (
            b"---\ntitle: Before\n---\n".as_slice(),
            b"external\0data".as_slice(),
        ),
        (b"".as_slice(), b"".as_slice()),
        (b"plain".as_slice(), b"\xff\xfe\0\r\n".as_slice()),
    ];
    for (old, external) in samples {
        for during_replace in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let r = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let vault = r.vault("default").unwrap();
            let original = [b"Original:\n".as_slice(), old].concat();
            let external = [b"External:\n".as_slice(), external].concat();
            fs::write(vault.root.join("version.md"), &original).unwrap();
            let document = r.document(&resource_uri("default", "version.md")).unwrap();
            let calls = Rc::new(Cell::new(0));
            let observed_calls = calls.clone();
            let root = vault.root.clone();
            let replacement = external.clone();
            let guard = fail_during(vault.root.clone(), move |phase| {
                if phase == "before-file-replace" {
                    observed_calls.set(observed_calls.get() + 1);
                    fs::write(root.join("version.md"), &replacement).unwrap();
                }
                Ok(())
            });
            if !during_replace {
                fs::write(vault.root.join("version.md"), &external).unwrap();
            }
            let error = r
                .update(&document.uri, "attempted overwrite", &document.version)
                .err()
                .unwrap();
            drop(guard);
            assert_eq!(calls.get(), usize::from(during_replace));
            let expected_status = if !during_replace && std::str::from_utf8(&external).is_err() {
                400
            } else {
                409
            };
            assert_eq!(error.status, expected_status);
            let stale_status = if std::str::from_utf8(&external).is_ok() {
                409
            } else {
                400
            };
            assert_eq!(
                r.read(&document.uri, 0, 16000, None, &document.version)
                    .unwrap_err()
                    .status,
                stale_status
            );
            assert_eq!(
                r.delete(&document.uri, &document.version, "", false)
                    .unwrap_err()
                    .status,
                stale_status
            );
            assert_eq!(r.download(&document.uri).unwrap().0, external);
            assert_eq!(fs::read(vault.root.join("version.md")).unwrap(), external);
        }
    }
}

#[test]
fn generated_backup_schedules_keep_external_bytes_and_late_descriptor_writes() {
    for name in ["Concurrent", "中文 😀", "space # %"] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = registry.vault("default").unwrap();
        let document = registry
            .create("default", name, "Original", Metadata::new(), name, "")
            .unwrap();
        let target = vault.root.join(&document.relative);
        for phase in ["before-file-backup", "after-file-backup"] {
            fs::write(&target, document.raw.as_bytes()).unwrap();
            let external = format!("External edit {phase}: {name}\r\n").into_bytes();
            let replacement = external.clone();
            let destination = target.clone();
            let calls = Rc::new(Cell::new(0));
            let observed = calls.clone();
            let guard = fail_during(vault.root.clone(), move |current| {
                if current == phase {
                    observed.set(observed.get() + 1);
                    fs::write(&destination, &replacement).unwrap();
                }
                Ok(())
            });
            let error = registry
                .update(&document.uri, "Web edit", &document.version)
                .err()
                .unwrap();
            drop(guard);
            assert_eq!(calls.get(), 1, "{name}: {phase}");
            assert_eq!(error.status, 409, "{name}: {phase}");
            assert_eq!(fs::read(&target).unwrap(), external, "{name}: {phase}");
            let captured = if phase == "before-file-backup" {
                external.as_slice()
            } else {
                document.raw.as_bytes()
            };
            assert!(contains(&vault.root.join(".coral-backups"), captured));
        }
        fs::write(&target, document.raw.as_bytes()).unwrap();
        let updated = registry
            .update(&document.uri, "Successful edit", &document.version)
            .unwrap();
        assert_eq!(updated.body.as_ref(), "Successful edit");
        assert!(
            fs::read_dir(vault.root.join(".coral-backups"))
                .unwrap()
                .count()
                >= 3
        );
        assert_eq!(registry.scan("default").unwrap().documents.len(), 1);
        let mut descriptor = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&target)
            .unwrap();
        registry
            .update(&document.uri, "Next edit", &updated.version)
            .unwrap();
        let late = format!("Late write through an existing descriptor: {name}");
        descriptor.write_all(late.as_bytes()).unwrap();
        let retained = fs::read_dir(vault.root.join(".coral-backups"))
            .unwrap()
            .map(|batch| fs::read(batch.unwrap().path().join(&document.relative)).unwrap())
            .collect::<Vec<_>>();
        assert!(
            retained
                .iter()
                .any(|bytes| bytes.starts_with(late.as_bytes()))
        );
        assert_eq!(
            registry.document(&document.uri).unwrap().body.as_ref(),
            "Next edit"
        );
    }
}

#[cfg(unix)]
#[test]
fn generated_updates_remain_available_with_an_unreadable_language_inventory() {
    use std::os::unix::fs::PermissionsExt;

    struct RestorePermissions(PathBuf, fs::Permissions);

    impl Drop for RestorePermissions {
        fn drop(&mut self) {
            let _ = fs::set_permissions(&self.0, self.1.clone());
        }
    }

    for name in ["Note", "中文 😀"] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = registry.vault("default").unwrap();
        let ordinary = registry
            .create("default", name, "# Ordinary", Metadata::new(), name, "")
            .unwrap();
        let source = registry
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
            .create_language(&source.uri, "en", "# English", &source.version, "zh", "")
            .unwrap();
        let primary = registry.document(&source.uri).unwrap();
        let blocked = vault.root.join("unreadable");
        fs::create_dir(&blocked).unwrap();
        let restore = RestorePermissions(
            blocked.clone(),
            fs::metadata(&blocked).unwrap().permissions(),
        );
        fs::set_permissions(&blocked, fs::Permissions::from_mode(0o0)).unwrap();
        assert_eq!(
            fs::read_dir(&blocked).unwrap_err().kind(),
            std::io::ErrorKind::PermissionDenied
        );
        assert!(registry.scan("default").is_err());
        let updated = registry
            .update(&ordinary.uri, "# Still editable", &ordinary.version)
            .unwrap();
        assert_eq!(updated.body.as_ref(), "# Still editable");
        let updated = registry
            .update(
                &english.uri,
                "# English updated independently",
                &english.version,
            )
            .unwrap();
        assert_eq!(updated.body.as_ref(), "# English updated independently");
        assert!(updated.language_info_incomplete);
        assert!(updated.language_info_error.contains("无法读取"));
        assert_eq!(
            updated.metadata["coral_note_id"],
            english.metadata["coral_note_id"]
        );
        assert_eq!(
            fs::read(vault.root.join(&primary.relative)).unwrap(),
            primary.raw.as_bytes()
        );
        drop(restore);
    }
}

#[test]
fn generated_link_batch_failures_report_every_external_replacement() {
    for seed in ["", "中文😀", "percent % # [link]", "\r\nextra bytes"] {
        for scenario in [3, 2, 1, 0] {
            let directory = tempfile::tempdir().unwrap();
            let r = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let vault = r.vault("default").unwrap();
            fs::create_dir_all(vault.root.join("docs")).unwrap();
            fs::create_dir(vault.root.join("archive")).unwrap();
            let note = format!("# Note{seed}");
            let links = format!("[note](docs/note.md){seed}");
            let external = format!("External writer must survive{seed}");
            fs::write(vault.root.join("docs/note.md"), &note).unwrap();
            let sources: &[&str] = if scenario == 3 {
                &["source.md"]
            } else {
                &["a.md", "b.md"]
            };
            for name in sources {
                fs::write(vault.root.join(name), &links).unwrap();
            }
            let doc = r
                .document(&resource_uri("default", "docs/note.md"))
                .unwrap();
            let calls = Rc::new(Cell::new(0));
            let observed = calls.clone();
            let root = vault.root.clone();
            let replacement = external.clone();
            let failing_call = if scenario == 3 { 1 } else { 2 };
            let changed = match scenario {
                1 => "a.md",
                2 => "b.md",
                _ => "source.md",
            };
            let guard = fail_during(vault.root.clone(), move |phase| {
                if phase != "before-file-replace" {
                    return Ok(());
                }
                observed.set(observed.get() + 1);
                if observed.get() != failing_call {
                    return Ok(());
                }
                if scenario > 0 {
                    replace(&root, changed, replacement.as_bytes());
                }
                if scenario < 2 {
                    return Err(Error::new(500, "injected second-link failure"));
                }
                Ok(())
            });
            let error = r
                .relocate(&doc.uri, "archive/note.md", &doc.version, "", true, false)
                .unwrap_err();
            drop(guard);
            assert!(calls.get() >= failing_call);
            assert_eq!(error.status, if scenario >= 2 { 409 } else { 500 });
            let recovery = &error.details["recovery"];
            assert_eq!(recovery["partial"], scenario > 0);
            let op = recovery["operation_id"].as_str().unwrap();
            assert_eq!(r.report("default", op).unwrap_err().status, 404);
            assert!(contains(
                &vault.root.join(".coral-backups").join(op),
                links.as_bytes()
            ));
            if scenario == 0 {
                assert!(recovery["conflicts"].as_array().unwrap().is_empty());
                assert_eq!(
                    fs::read(vault.root.join("docs/note.md")).unwrap(),
                    note.as_bytes()
                );
                assert!(!vault.root.join("archive/note.md").exists());
            } else {
                let conflict_uri = resource_uri("default", changed);
                assert!(
                    recovery["conflicts"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|conflict| { conflict["uri"] == conflict_uri }),
                    "missing conflict {conflict_uri}: {recovery}"
                );
                assert!(
                    recovery["affected_uris"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(conflict_uri))
                );
                assert!(
                    recovery["affected_uris"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(resource_uri("default", "archive/note.md")))
                );
                assert!(!vault.root.join("docs/note.md").exists());
                assert_eq!(
                    fs::read(vault.root.join("archive/note.md")).unwrap(),
                    note.as_bytes()
                );
            }
            for name in sources {
                assert_eq!(
                    fs::read(vault.root.join(name)).unwrap(),
                    if scenario > 0 && *name == changed {
                        external.as_bytes()
                    } else {
                        links.as_bytes()
                    }
                );
            }
        }
    }
}

#[test]
fn recovery_conflicts_extend_affected_uris_in_order_without_duplicates() {
    let cases: [(&[&str], &[&str], &[&str]); 5] = [
        (&[], &[], &[]),
        (&[], &["a"], &["a"]),
        (&["a"], &["a"], &["a"]),
        (&["b"], &["a", "a"], &["b", "a"]),
        (&["b", "a"], &["a", "c", "b"], &["b", "a", "c"]),
    ];
    for (affected, conflicts, expected) in cases {
        let wrapped = recovery_error(
            Error::new(500, "failure"),
            "operation",
            conflicts
                .iter()
                .map(|uri| json!({"uri":uri,"reason":"changed"}))
                .collect(),
            affected.iter().map(|uri| (*uri).to_owned()).collect(),
        );
        assert_eq!(
            wrapped.details["recovery"]["affected_uris"],
            json!(expected)
        );
    }
}
