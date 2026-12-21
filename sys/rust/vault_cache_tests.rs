use super::*;

#[cfg(windows)]
mod restored_stamps {
    use super::*;
    use std::{
        ffi::c_void,
        mem::size_of,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    };

    #[repr(C)]
    #[derive(Default)]
    struct BasicInfo {
        created: i64,
        accessed: i64,
        written: i64,
        changed: i64,
        attributes: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            handle: *mut c_void,
            class: i32,
            info: *mut c_void,
            size: u32,
        ) -> i32;
        fn SetFileInformationByHandle(
            handle: *mut c_void,
            class: i32,
            info: *const c_void,
            size: u32,
        ) -> i32;
    }

    fn basic_info(path: &Path) -> BasicInfo {
        let file = fs::File::options()
            .access_mode(0x80)
            .share_mode(7)
            .open(path)
            .unwrap();
        let mut info = BasicInfo::default();
        let result = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                0,
                (&mut info as *mut BasicInfo).cast(),
                size_of::<BasicInfo>() as u32,
            )
        };
        let error = std::io::Error::last_os_error();
        drop(file);
        assert_ne!(result, 0, "{error}");
        info
    }

    fn restore_write_and_change_times(path: &Path, original: &BasicInfo) {
        let file = fs::File::options()
            .access_mode(0x180)
            .share_mode(7)
            .open(path)
            .unwrap();
        let info = BasicInfo {
            written: original.written,
            changed: original.changed,
            ..BasicInfo::default()
        };
        let result = unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                0,
                (&info as *const BasicInfo).cast(),
                size_of::<BasicInfo>() as u32,
            )
        };
        let error = std::io::Error::last_os_error();
        drop(file);
        assert_ne!(result, 0, "{error}");
    }

    fn check_fresh_bytes_after_restored_times(document_first: bool) {
        let original = "# Note\n\namber [[old]].\n";
        let replacement = "# Note\n\nbirch [[new]].\n";
        let original_version = "c81f2e514e886fbd8c1b2383cea083a096615decd5fe8d3aaff4c21719d88ec2";
        let replacement_version =
            "55d25258b05548b4b4ef3dd173458a050252500a93a491ef108d13e1e6ef31f0";
        assert_eq!(original.len(), replacement.len());
        for name in ["note.md", "中文 空格.md", "emoji😀 #%.md"] {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().join("data"),
                ..Config::default()
            })
            .unwrap();
            let vault = registry.vault("default").unwrap();
            fs::create_dir(vault.root.join("docs")).unwrap();
            let relative = format!("docs/{name}");
            let path = vault.root.join(&relative);
            let uri = resource_uri("default", &relative);
            fs::write(&path, original).unwrap();
            let primed = registry.document(&uri).unwrap();
            assert_eq!(primed.raw.as_ref(), original);
            assert_eq!(primed.version, original_version);
            let old_snapshot = snapshot(&vault.root, "docs").unwrap();
            let primed_browse = registry.browse("default", "").unwrap();
            assert_eq!(primed_browse.directories.len(), 1);
            assert_eq!(primed_browse.directories[0].version, old_snapshot.0);
            let before = file_stamp(&path).unwrap();
            assert!(!before.identity.is_empty(), "{name}");
            let times = basic_info(&path);
            assert!(times.written > 0 && times.changed > 0, "{name}");

            fs::write(&path, replacement).unwrap();
            restore_write_and_change_times(&path, &times);
            assert!(file_stamp(&path).unwrap() == before, "{name}");
            assert_eq!(fs::read(&path).unwrap(), replacement.as_bytes());
            assert!(file_stamp(&path).unwrap() == before, "{name}");
            let expected_snapshot = snapshot(&vault.root, "docs").unwrap();
            assert_ne!(expected_snapshot.0, old_snapshot.0, "{name}");
            assert_eq!(expected_snapshot.1, 1);

            let (document, browse) = if document_first {
                let document = registry.document(&uri).unwrap();
                (document, registry.browse("default", "").unwrap())
            } else {
                let browse = registry.browse("default", "").unwrap();
                (registry.document(&uri).unwrap(), browse)
            };
            assert_eq!(browse.directories.len(), 1);
            assert_eq!(
                (
                    document.raw.as_ref(),
                    document.version.as_str(),
                    browse.directories[0].version.as_str(),
                    browse.directories[0].file_count,
                ),
                (
                    replacement,
                    replacement_version,
                    expected_snapshot.0.as_str(),
                    expected_snapshot.1,
                ),
                "{name}, document_first={document_first}"
            );
            assert_eq!(document.wiki_targets().as_ref(), ["new"]);
            assert_eq!(primed.raw.as_ref(), original);
        }
    }

    #[test]
    fn generated_document_first_reads_refresh_after_windows_stamp_restoration() {
        check_fresh_bytes_after_restored_times(true);
    }

    #[test]
    fn generated_browse_first_reads_refresh_after_windows_stamp_restoration() {
        check_fresh_bytes_after_restored_times(false);
    }
}

#[cfg(windows)]
fn link_root(root: &Path, target: &Path) {
    let output = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(root)
        .arg(fs::canonicalize(target).unwrap())
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(
        root.is_dir(),
        "root={root:?}, target={target:?}, output={output:?}"
    );
}

#[cfg(unix)]
fn link_root(root: &Path, target: &Path) {
    std::os::unix::fs::symlink(target, root).unwrap();
}

#[cfg(any(unix, windows))]
#[test]
fn generated_document_loads_check_the_current_root_after_its_directory_is_renamed() {
    for folder in ["docs", "中文 空格", "emoji😀"] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().join("data"),
            ..Config::default()
        })
        .unwrap();
        let vault = registry.vault("default").unwrap();
        let original_root = directory.path().join("original-root");
        let renamed_root = directory.path().join("renamed-root");
        fs::rename(&vault.root, &original_root).unwrap();
        link_root(&vault.root, &original_root);
        let relative = format!("{folder}/note.md");
        fs::create_dir(original_root.join(folder)).unwrap();
        fs::create_dir(original_root.join(".private")).unwrap();
        fs::write(original_root.join(&relative), "Original body.\n").unwrap();
        fs::write(original_root.join(".private/note.md"), "Private body.\n").unwrap();
        let target = secure_path(&vault.root, &relative, true).unwrap();
        let current = file_stamp(&target).unwrap();
        #[cfg(unix)]
        let original_identity = {
            use std::os::unix::fs::MetadataExt;
            let info = fs::metadata(&vault.root).unwrap();
            (info.dev(), info.ino())
        };
        #[cfg(unix)]
        fs::remove_file(&vault.root).unwrap();
        #[cfg(windows)]
        fs::remove_dir(&vault.root).unwrap();
        fs::rename(&original_root, &renamed_root).unwrap();
        link_root(&vault.root, &renamed_root);
        fs::create_dir_all(original_root.join(folder)).unwrap();
        fs::write(original_root.join(&relative), "Unrelated body.\n").unwrap();
        fs::rename(renamed_root.join(folder), renamed_root.join("held-folder")).unwrap();
        #[cfg(unix)]
        link_root(&renamed_root.join(folder), Path::new(".private"));
        #[cfg(windows)]
        link_root(&renamed_root.join(folder), &renamed_root.join(".private"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let info = fs::metadata(&vault.root).unwrap();
            assert_eq!((info.dev(), info.ino()), original_identity);
        }
        assert_ne!(fs::canonicalize(&vault.root).unwrap(), original_root);
        assert!(
            !fs::symlink_metadata(original_root.join(folder))
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(
            fs::read(vault.root.join(&relative)).unwrap(),
            b"Private body.\n"
        );
        #[cfg(unix)]
        assert_eq!(
            open_root(&vault.root).unwrap().read(&relative).unwrap(),
            b"Private body.\n"
        );
        let error = registry
            .load_current_document(&vault, &relative, target, current)
            .err()
            .unwrap();
        assert_eq!(error.status, 400, "{folder}");
        assert!(registry.cache.lock().unwrap().is_empty());
        assert_eq!(
            fs::read(original_root.join(&relative)).unwrap(),
            b"Unrelated body.\n"
        );
        assert_eq!(
            fs::read(renamed_root.join(".private/note.md")).unwrap(),
            b"Private body.\n"
        );
        assert_eq!(
            fs::read(renamed_root.join("held-folder/note.md")).unwrap(),
            b"Original body.\n"
        );
    }
}

#[cfg(windows)]
#[test]
fn generated_direct_file_stamps_keep_snapshot_size_and_modified_time() {
    use std::time::Duration;

    let directory = tempfile::tempdir().unwrap();
    let large = vec![0x81; 131_073];
    for name in ["empty.bin", "中文 空格.md", "emoji😀 #%.dat"] {
        for bytes in [b"".as_slice(), "中文😀\0\r\n".as_bytes(), &large] {
            for modified in [
                SystemTime::UNIX_EPOCH - Duration::from_secs(86_400),
                SystemTime::UNIX_EPOCH,
                SystemTime::UNIX_EPOCH + Duration::new(1_900_000_000, 123_456_700),
            ] {
                let path = directory.path().join(name);
                fs::write(&path, bytes).unwrap();
                fs::File::options()
                    .write(true)
                    .open(&path)
                    .unwrap()
                    .set_times(fs::FileTimes::new().set_modified(modified))
                    .unwrap();
                let expected = fs::symlink_metadata(&path).unwrap();
                let current = file_stamp(&path).unwrap();
                assert_eq!(current.size, expected.len());
                assert_eq!(current.modified, expected.modified().ok());
                if let Some(direct) = crate::windows_stamp::file_stamp(&path) {
                    assert_eq!(direct.size, bytes.len() as u64);
                    assert_eq!(direct.modified, Some(modified));
                    assert_eq!(direct.modified, expected.modified().ok());
                }
            }
        }
    }
}

#[test]
fn generated_root_replacements_do_not_cache_hashes_from_the_prior_directory() {
    let payloads: &[(&[u8], &[u8])] = &[
        (b"old bytes", b"new bytes"),
        (&[0, 255, 10], &[42, 0, 255]),
        (b"short", b"longer replacement"),
    ];
    for folder in ["assets", "中文 空格", "emoji😀"] {
        for (old, new) in payloads {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().join("data"),
                ..Config::default()
            })
            .unwrap();
            let vault = registry.vault("default").unwrap();
            #[cfg(windows)]
            {
                let prior = directory.path().join("prior-root");
                fs::rename(&vault.root, &prior).unwrap();
                link_root(&vault.root, &prior);
            }
            let relative = format!("{folder}/payload #%.bin");
            fs::create_dir(vault.root.join(folder)).unwrap();
            fs::write(vault.root.join(&relative), old).unwrap();
            let prior_root = open_root(&vault.root).unwrap();
            #[cfg(not(windows))]
            fs::rename(&vault.root, directory.path().join("prior-root")).unwrap();
            #[cfg(windows)]
            fs::remove_dir(&vault.root).unwrap();
            fs::create_dir_all(vault.root.join(folder)).unwrap();
            fs::write(vault.root.join(&relative), new).unwrap();
            let current = file_stamp(&vault.root.join(&relative)).unwrap();
            assert_eq!(
                registry
                    .cached_digest(&vault.root, &prior_root, &relative, &current)
                    .unwrap(),
                digest(old)
            );
            drop(prior_root);
            let expected = snapshot(&vault.root, folder).unwrap();
            for _ in 0..2 {
                let browse = registry.scoped(true).browse("default", "").unwrap();
                assert_eq!(browse.directories.len(), 1);
                assert_eq!(
                    (
                        browse.directories[0].version.clone(),
                        browse.directories[0].file_count
                    ),
                    expected
                );
            }
        }
    }
}

#[test]
fn generated_root_round_trips_do_not_cache_other_roots_document_text() {
    for relative in ["note.md", "中文 空格.md", "emoji😀 #%.md"] {
        for (old, new) in [
            (
                "Original [[old-target]].\n",
                "Replacement [[new-target]].\n",
            ),
            ("短 [[原文]].\r\n", "Longer 中文 [[新版]].\r\n"),
            (
                "# Original\n\n😀\n",
                "---\ntitle: Replacement\n---\nOther.\n",
            ),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().join("data"),
                ..Config::default()
            })
            .unwrap();
            let vault = registry.vault("default").unwrap();
            let prior = directory.path().join("prior-root");
            let next = directory.path().join("next-root");
            #[cfg(windows)]
            {
                fs::rename(&vault.root, &prior).unwrap();
                link_root(&vault.root, &prior);
            }
            fs::write(vault.root.join(relative), old).unwrap();
            fs::create_dir(&next).unwrap();
            fs::write(next.join(relative), new).unwrap();
            let target = secure_path(&vault.root, relative, true).unwrap();
            let current = file_stamp(&target).unwrap();
            #[cfg(not(windows))]
            {
                fs::rename(&vault.root, &prior).unwrap();
                fs::rename(&next, &vault.root).unwrap();
            }
            #[cfg(windows)]
            {
                fs::remove_dir(&vault.root).unwrap();
                link_root(&vault.root, &next);
            }
            let observed = registry
                .load_document(&vault, relative, target, current.clone())
                .unwrap();
            assert_eq!(observed.raw.as_ref(), new);
            #[cfg(not(windows))]
            {
                fs::rename(&vault.root, &next).unwrap();
                fs::rename(&prior, &vault.root).unwrap();
            }
            #[cfg(windows)]
            {
                fs::remove_dir(&vault.root).unwrap();
                link_root(&vault.root, &prior);
            }
            let target = secure_path(&vault.root, relative, true).unwrap();
            assert!(file_stamp(&target).unwrap() == current);
            for _ in 0..2 {
                let restored = registry.document_at(&vault, relative).unwrap();
                assert_eq!(restored.raw.as_ref(), old, "{relative}");
                assert_eq!(restored.version, digest(old.as_bytes()), "{relative}");
            }
        }
    }
}

#[test]
fn generated_concurrent_first_scans_share_one_cached_build() {
    for workers in [2, 8, 24] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().join("data"),
            ..Config::default()
        })
        .unwrap()
        .cached_reads();
        let vault = registry.vault("default").unwrap();
        for i in 0..96 {
            fs::write(
                vault.root.join(format!("note-{i}.md")),
                format!("Body {i}.\n"),
            )
            .unwrap();
        }
        let concurrent_scan = |registry: &Registry| {
            let barrier = std::sync::Barrier::new(workers);
            let scans = std::thread::scope(|scope| {
                (0..workers)
                    .map(|_| {
                        let barrier = &barrier;
                        scope.spawn(move || {
                            barrier.wait();
                            registry.scoped(true).scan("default").unwrap()
                        })
                    })
                    .collect::<Vec<_>>()
                    .into_iter()
                    .map(|handle| handle.join().unwrap())
                    .collect::<Vec<_>>()
            });
            assert!(scans.iter().all(|scan| Arc::ptr_eq(&scans[0], scan)));
            let reads = registry.reads.as_ref().unwrap().lock().unwrap();
            assert_eq!(reads.scans.len(), 1);
            let cached = reads.scans.values().next().unwrap();
            assert_eq!(cached.builds.load(std::sync::atomic::Ordering::Relaxed), 1);
            scans[0].clone()
        };
        let first = concurrent_scan(&registry);
        assert_eq!(first.documents.len(), 96);
        for document in &first.documents {
            assert_eq!(
                document.raw.as_bytes(),
                fs::read(vault.root.join(&document.relative)).unwrap()
            );
        }
        fs::write(vault.root.join("added 中文😀.md"), "After refresh.\n").unwrap();
        assert!(Arc::ptr_eq(&concurrent_scan(&registry), &first));
        let refreshed = registry.cached_reads();
        let next = concurrent_scan(&refreshed);
        assert_eq!(next.documents.len(), 97);
        assert!(!Arc::ptr_eq(&first, &next));
        assert!(Arc::ptr_eq(&concurrent_scan(&registry), &first));
    }
}

#[test]
fn a_waiting_scan_does_not_lock_other_vaults() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("data");
    let other = directory.path().join("other");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("other.md"), "Other vault.\n").unwrap();
    let registry = Registry::new(Config {
        data_dir: data,
        vaults: BTreeMap::from([(
            "other".into(),
            crate::config::VaultConfig {
                path: other,
                ..Default::default()
            },
        )]),
        ..Config::default()
    })
    .unwrap()
    .cached_reads();
    let vault = registry.vault("default").unwrap();
    let key = (vault.id, secure_path(&vault.root, "", true).unwrap());
    let cached = Arc::new(CachedScan::default());
    registry
        .reads
        .as_ref()
        .unwrap()
        .lock()
        .unwrap()
        .scans
        .insert(key, cached.clone());
    let guard = cached.scan.lock().unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    let result = std::thread::scope(|scope| {
        let default = scope.spawn(|| registry.scoped(true).scan("default"));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !cached.entered.load(std::sync::atomic::Ordering::Acquire)
            && std::time::Instant::now() < deadline
        {
            std::thread::yield_now();
        }
        if !cached.entered.load(std::sync::atomic::Ordering::Acquire) {
            drop(guard);
            let _ = default.join();
            panic!("default scan did not reach its cached slot");
        }
        let other = scope.spawn(|| {
            sender.send(registry.scoped(true).scan("other")).unwrap();
        });
        let result = receiver.recv_timeout(std::time::Duration::from_secs(10));
        let other_completed = result.is_ok();
        drop(guard);
        default.join().unwrap().unwrap();
        let other_result = match result {
            Ok(result) => result,
            Err(_) => {
                other.join().unwrap();
                receiver.recv().unwrap()
            }
        };
        assert!(
            other_completed,
            "other vault scan waited for the default slot"
        );
        other_result
    })
    .unwrap();
    assert_eq!(result.documents.len(), 1);
    assert_eq!(result.documents[0].raw.as_ref(), "Other vault.\n");
    assert_eq!(result.documents[0].vault_id, "other");
}

#[cfg(unix)]
#[test]
fn failed_scans_can_retry_in_the_same_read_epoch() {
    for name in ["bad:path", "bad\\path", "bad\u{7f}path"] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().join("data"),
            ..Config::default()
        })
        .unwrap()
        .cached_reads();
        let vault = registry.vault("default").unwrap();
        fs::create_dir(vault.root.join(name)).unwrap();
        fs::write(vault.root.join("note.md"), "Retried scan.\n").unwrap();
        for _ in 0..2 {
            assert_eq!(registry.scan("default").err().unwrap().status, 400);
        }
        fs::remove_dir(vault.root.join(name)).unwrap();
        let scan = registry.scan("default").unwrap();
        assert_eq!(scan.documents.len(), 1);
        assert_eq!(scan.documents[0].raw.as_ref(), "Retried scan.\n");
        assert!(Arc::ptr_eq(&scan, &registry.scan("default").unwrap()));
        let reads = registry.reads.as_ref().unwrap().lock().unwrap();
        let cached = reads.scans.values().next().unwrap();
        assert_eq!(cached.builds.load(std::sync::atomic::Ordering::Relaxed), 3);
    }
}
