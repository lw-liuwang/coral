use coral::{
    config::{Config, VaultConfig},
    content::{MAX_FILE_BYTES, Metadata, json_digest, resource_uri},
    vault::{Document, Registry},
    web::App,
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs, path::PathBuf, sync::Arc};

const NAMES: [&str; 3] = ["plain.md", "中文 空格.md", "emoji😀 #%.md"];

fn fixture() -> (tempfile::TempDir, Arc<App>, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let root = app.registry.vault("default").unwrap().root;
    fs::create_dir(root.join("folder")).unwrap();
    (directory, app, root)
}

fn browse_view(registry: &Registry, relative: &str) -> coral::Result<Value> {
    let browse = registry.browse("default", relative)?;
    Ok(json!({
        "documents": browse.documents.iter().map(Document::public).collect::<Vec<_>>(),
        "directories": browse.directories,
        "total": browse.total,
        "skipped": browse.skipped
    }))
}

fn navigation(app: &App) -> Value {
    app.execute(false, |registry| {
        Ok(json!({
            "scan": registry.scan("default")?.documents.iter().map(Document::public).collect::<Vec<_>>(),
            "root": browse_view(registry, "")?,
            "folder": browse_view(registry, "folder")?,
            "vaults": registry.list_vaults()?
        }))
    })
    .unwrap()
}

fn paths(documents: &Value) -> BTreeSet<&str> {
    documents
        .as_array()
        .unwrap()
        .iter()
        .map(|document| document["path"].as_str().unwrap())
        .collect()
}

fn assert_paths(app: &App, expected: &[&str]) -> Value {
    let view = navigation(app);
    assert_eq!(paths(&view["scan"]), expected.iter().copied().collect());
    assert_eq!(
        view["vaults"]["vaults"][0]["document_count"],
        expected.len()
    );
    view
}

fn document(app: &App, uri: &str) -> Document {
    app.execute(false, |registry| registry.document(uri))
        .unwrap()
}

#[test]
fn generated_owned_browse_changes_cannot_change_web_or_mcp_reads() {
    for name in NAMES {
        for directory in ["", "folder"] {
            let (_temporary, app, root) = fixture();
            let relative = if directory.is_empty() {
                name.to_string()
            } else {
                format!("folder/{name}")
            };
            fs::write(
                root.join(&relative),
                "---\ntitle: Original\ntags: [one, two]\n---\n# Original\n\nBody.\n",
            )
            .unwrap();
            let page = || {
                app.execute(false, |registry| {
                    registry.home("default", directory, "fixed-nonce", &Default::default())
                })
                .unwrap()
            };
            let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"browse_directory","arguments":{"vault_id":"default","directory":directory}}});
            let before_page = page();
            let before_mcp = app.mcp(&request).unwrap();
            assert!(before_mcp["result"]["isError"].is_null());
            let before_browse = app
                .execute(false, |registry| browse_view(registry, directory))
                .unwrap();
            let mut owned = app
                .execute(false, |registry| registry.browse("default", directory))
                .unwrap();
            owned.documents[0].title = "Changed by caller".into();
            owned.documents[0].metadata.clear();
            owned.documents[0].language_versions.clear();
            owned.documents.clear();
            owned.directories.clear();
            owned.total = 0;
            owned.skipped = usize::MAX;
            assert_eq!(page(), before_page);
            assert_eq!(app.mcp(&request).unwrap(), before_mcp);
            assert_eq!(
                app.execute(false, |registry| browse_view(registry, directory))
                    .unwrap(),
                before_browse
            );
            assert!(
                fs::read_to_string(root.join(relative))
                    .unwrap()
                    .contains("# Original")
            );
        }
    }
}

#[test]
fn generated_external_edits_and_tree_changes_wait_for_refresh() {
    for name in NAMES {
        for change in ["edit", "add", "remove", "rename"] {
            let (_directory, app, root) = fixture();
            let relative = format!("folder/{name}");
            let uri = resource_uri("default", &relative);
            let original = "# Original\nOriginal body.\n";
            let external = "# External\n外部 😀 content.\n";
            fs::write(root.join("selected.md"), "Selected body.\n").unwrap();
            fs::write(root.join(&relative), original).unwrap();
            assert_eq!(document(&app, &uri).raw.as_ref(), original);
            let before = navigation(&app);
            let expected = match change {
                "edit" => {
                    fs::write(root.join(&relative), external).unwrap();
                    vec!["selected.md".to_string(), relative.clone()]
                }
                "add" => {
                    fs::write(root.join("folder/added.md"), external).unwrap();
                    vec![
                        "selected.md".to_string(),
                        relative.clone(),
                        "folder/added.md".to_string(),
                    ]
                }
                "remove" => {
                    fs::remove_file(root.join(&relative)).unwrap();
                    vec!["selected.md".to_string()]
                }
                "rename" => {
                    fs::rename(root.join(&relative), root.join("folder/renamed.md")).unwrap();
                    vec!["selected.md".to_string(), "folder/renamed.md".to_string()]
                }
                _ => unreachable!(),
            };
            for _ in 0..2 {
                assert_eq!(navigation(&app), before, "{name}: {change}");
                if change == "edit" {
                    assert_eq!(document(&app, &uri).raw.as_ref(), original);
                    let read = app
                        .execute(false, |registry| registry.read(&uri, 0, 64000, None, ""))
                        .unwrap();
                    assert_eq!(read["content"], original);
                }
            }
            app.refresh();
            let expected: Vec<_> = expected.iter().map(String::as_str).collect();
            let after = assert_paths(&app, &expected);
            assert_ne!(after, before, "{name}: {change}");
            assert_eq!(
                paths(&after["folder"]["documents"]),
                expected
                    .iter()
                    .copied()
                    .filter(|path| path.starts_with("folder/"))
                    .collect()
            );
            assert_eq!(
                after["root"]["directories"][0]["file_count"],
                expected.len() - 1
            );
            if change == "edit" {
                assert_eq!(document(&app, &uri).raw.as_ref(), external);
            }
            if change == "add" {
                let added = resource_uri("default", "folder/added.md");
                assert_eq!(document(&app, &added).raw.as_ref(), external);
            }
            if change == "rename" {
                let renamed = resource_uri("default", "folder/renamed.md");
                assert_eq!(document(&app, &renamed).raw.as_ref(), original);
            }
            assert_eq!(
                fs::read(root.join("selected.md")).unwrap(),
                b"Selected body.\n"
            );
        }
    }
}

#[test]
fn generated_external_vault_changes_wait_for_refresh() {
    for name in ["notes", "archive"] {
        for change in ["add", "remove", "rename"] {
            let (directory, app, _root) = fixture();
            let path = directory.path().join("obsdian").join(name);
            if change != "add" {
                fs::create_dir(&path).unwrap();
                fs::write(path.join("note.md"), "Vault body.\n").unwrap();
            }
            let before = app.execute(false, Registry::list_vaults).unwrap();
            match change {
                "add" => {
                    fs::create_dir(&path).unwrap();
                    fs::write(path.join("note.md"), "Vault body.\n").unwrap();
                }
                "remove" => fs::remove_dir_all(&path).unwrap(),
                "rename" => fs::rename(&path, path.with_file_name("renamed")).unwrap(),
                _ => unreachable!(),
            }
            let cached = app.execute(false, Registry::list_vaults).unwrap();
            assert_eq!(
                cached["vaults"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|vault| vault["id"].as_str().unwrap())
                    .collect::<BTreeSet<_>>(),
                before["vaults"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|vault| vault["id"].as_str().unwrap())
                    .collect()
            );
            if change == "add" {
                assert_eq!(cached, before);
            }
            app.refresh();
            let after = app.execute(false, Registry::list_vaults).unwrap();
            let actual: BTreeSet<_> = after["vaults"]
                .as_array()
                .unwrap()
                .iter()
                .map(|vault| vault["id"].as_str().unwrap())
                .collect();
            let mut expected = BTreeSet::from(["default"]);
            if change == "add" {
                expected.insert(name);
            }
            if change == "rename" {
                expected.insert("renamed");
            }
            assert_eq!(actual, expected);
            for vault in after["vaults"].as_array().unwrap() {
                assert_eq!(
                    vault["document_count"],
                    usize::from(vault["id"] != "default")
                );
            }
        }
    }
}

#[test]
fn generated_stale_writes_keep_external_bytes_and_invalidate_read_views() {
    for name in NAMES {
        for operation in ["update", "delete"] {
            let (_directory, app, root) = fixture();
            let relative = format!("folder/{name}");
            let uri = resource_uri("default", &relative);
            fs::write(root.join(&relative), "Original body.\n").unwrap();
            let original = document(&app, &uri);
            let before = navigation(&app);
            let external = "External 中文 😀 content.\n";
            fs::write(root.join(&relative), external).unwrap();
            assert_eq!(document(&app, &uri).raw.as_ref(), "Original body.\n");
            assert_eq!(navigation(&app), before);
            let result = app.execute(true, |registry| {
                if operation == "update" {
                    registry.update(&uri, "Replacement must not be saved.\n", &original.version)?;
                } else {
                    registry.delete(&uri, &original.version, "", false)?;
                }
                Ok(())
            });
            assert_eq!(result.unwrap_err().status, 409, "{name}: {operation}");
            assert_eq!(fs::read(root.join(&relative)).unwrap(), external.as_bytes());
            let current = document(&app, &uri);
            assert_eq!(current.raw.as_ref(), external);
            assert_ne!(current.version, original.version);
            assert_ne!(navigation(&app), before);
            assert_eq!(
                app.registry.list_trash("default").unwrap()["items"],
                json!([])
            );
        }
    }
}

#[test]
fn generated_internal_document_and_directory_writes_are_visible_immediately() {
    for name in NAMES {
        let (_directory, app, root) = fixture();
        assert_paths(&app, &[]);
        let created = app
            .execute(true, |registry| {
                registry.create(
                    "default",
                    "Created title",
                    "Created body.\n",
                    Metadata::new(),
                    name.strip_suffix(".md").unwrap(),
                    "folder",
                )
            })
            .unwrap();
        let relative = format!("folder/{name}");
        assert_eq!(created.relative, relative);
        assert_paths(&app, &[&relative]);
        assert_eq!(
            document(&app, &created.uri).body.as_ref(),
            "Created body.\n"
        );
        let updated = app
            .execute(true, |registry| {
                registry.update(&created.uri, "Updated 中文 😀 body.\n", &created.version)
            })
            .unwrap();
        assert_ne!(updated.version, created.version);
        assert_eq!(
            document(&app, &updated.uri).body.as_ref(),
            "Updated 中文 😀 body.\n"
        );
        let before_directory = navigation(&app);
        app.execute(true, |registry| {
            registry.create_directory("default", "", "destination")
        })
        .unwrap();
        let after_directory = navigation(&app);
        assert_ne!(after_directory, before_directory);
        assert!(
            after_directory["root"]["directories"]
                .as_array()
                .unwrap()
                .iter()
                .any(|directory| directory["relative"] == "destination")
        );
        app.execute(true, |registry| {
            registry.rename(&updated.uri, "renamed.md", &updated.version, "", false)
        })
        .unwrap();
        assert_paths(&app, &["folder/renamed.md"]);
        let renamed_uri = resource_uri("default", "folder/renamed.md");
        let renamed = document(&app, &renamed_uri);
        assert_eq!(renamed.body.as_ref(), "Updated 中文 😀 body.\n");
        app.execute(true, |registry| {
            registry.relocate(
                &renamed_uri,
                "destination/renamed.md",
                &renamed.version,
                "",
                false,
                false,
            )
        })
        .unwrap();
        assert_paths(&app, &["destination/renamed.md"]);
        let moved_uri = resource_uri("default", "destination/renamed.md");
        let moved = document(&app, &moved_uri);
        assert_eq!(moved.body.as_ref(), "Updated 中文 😀 body.\n");
        app.execute(true, |registry| {
            registry.delete(&moved_uri, &moved.version, "", false)
        })
        .unwrap();
        assert_paths(&app, &[]);
        assert!(!root.join("destination/renamed.md").exists());
        let directory_uri = resource_uri("default", "destination");
        app.execute(true, |registry| {
            let entry = registry.entry(&directory_uri)?;
            registry.delete(&directory_uri, &entry.version, "", true)
        })
        .unwrap();
        let final_view = navigation(&app);
        assert!(!root.join("destination").exists());
        assert!(
            final_view["root"]["directories"]
                .as_array()
                .unwrap()
                .iter()
                .all(|directory| directory["relative"] != "destination")
        );
    }
}

#[test]
fn generated_failed_write_sequences_invalidate_completed_changes() {
    for name in ["created", "中文 空格", "emoji😀 #100%"] {
        let (_directory, app, root) = fixture();
        let before = navigation(&app);
        let result = app.execute(true, |registry| {
            registry.create_directory("default", "", name)?;
            registry.create_directory("default", "", name)
        });
        assert_eq!(result.unwrap_err().status, 409);
        assert!(root.join(name).is_dir());
        let after = navigation(&app);
        assert_ne!(after, before);
        assert!(
            after["root"]["directories"]
                .as_array()
                .unwrap()
                .iter()
                .any(|directory| directory["relative"] == name)
        );
    }
}

#[test]
fn generated_internal_vault_writes_invalidate_vault_discovery() {
    for name in ["notes", "archive"] {
        let (_directory, app, _root) = fixture();
        let before = app.execute(false, Registry::list_vaults).unwrap();
        assert_eq!(before["vaults"].as_array().unwrap().len(), 1);
        let created = app
            .execute(true, |registry| {
                registry.create_vault(name, "Description", "Display name")
            })
            .unwrap();
        let after = app.execute(false, Registry::list_vaults).unwrap();
        assert_eq!(after["vaults"].as_array().unwrap().len(), 2);
        assert!(
            after["vaults"]
                .as_array()
                .unwrap()
                .iter()
                .any(|vault| vault["id"] == name && vault["name"] == "Display name")
        );
        app.execute(true, |registry| {
            registry.delete_vault(name, &json_digest(&created))
        })
        .unwrap();
        assert_eq!(app.execute(false, Registry::list_vaults).unwrap(), before);
    }
}

#[test]
fn generated_direct_registries_and_new_request_scopes_keep_fresh_reads() {
    for name in NAMES {
        let (_directory, app, root) = fixture();
        let relative = format!("folder/{name}");
        let uri = resource_uri("default", &relative);
        fs::write(root.join(&relative), "Original body.\n").unwrap();
        let registry = Registry::new(app.registry.config.as_ref().clone()).unwrap();
        assert_eq!(
            registry.document(&uri).unwrap().raw.as_ref(),
            "Original body.\n"
        );
        registry.scoped(true).scan("default").unwrap();
        let before = navigation(&app);
        fs::write(root.join(&relative), "External body.\n").unwrap();
        fs::write(root.join("folder/added.md"), "Added body.\n").unwrap();
        assert_eq!(navigation(&app), before);
        for current in [&registry, &registry.scoped(true), &registry.scoped(false)] {
            assert_eq!(
                current.document(&uri).unwrap().raw.as_ref(),
                "External body.\n"
            );
            assert_eq!(current.scan("default").unwrap().documents.len(), 2);
            assert_eq!(
                current.browse("default", "folder").unwrap().documents.len(),
                2
            );
        }
        let fresh = Registry::new(app.registry.config.as_ref().clone()).unwrap();
        assert_eq!(
            fresh.document(&uri).unwrap().raw.as_ref(),
            "External body.\n"
        );
        assert_eq!(fresh.scan("default").unwrap().documents.len(), 2);
    }
}

#[test]
fn writes_through_an_alias_invalidate_both_vault_views() {
    for name in NAMES {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("obsdian/default");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(name), "Original body.\n").unwrap();
        let mut config = Config {
            data_dir: directory.path().into(),
            ..Config::default()
        };
        config.vaults.insert(
            "alias".into(),
            VaultConfig {
                path: root,
                ..VaultConfig::default()
            },
        );
        let app = App::new(config).unwrap();
        for id in ["default", "alias"] {
            app.execute(false, |registry| registry.scan(id)).unwrap();
            assert_eq!(
                document(&app, &resource_uri(id, name)).body.as_ref(),
                "Original body.\n"
            );
        }
        let uri = resource_uri("alias", name);
        let previous = document(&app, &uri);
        app.execute(true, |registry| {
            registry.update(&uri, "Updated through alias.\n", &previous.version)
        })
        .unwrap();
        for id in ["default", "alias"] {
            let uri = resource_uri(id, name);
            let current = document(&app, &uri);
            assert_eq!(current.uri, uri);
            assert_eq!(current.vault_id, id);
            assert_eq!(current.body.as_ref(), "Updated through alias.\n");
            let scan = app.execute(false, |registry| registry.scan(id)).unwrap();
            assert_eq!(scan.documents[0].uri, uri);
            assert_eq!(scan.documents[0].version, current.version);
        }
    }
}

#[test]
fn cached_folder_versions_cannot_delete_external_attachment_changes() {
    let (_directory, app, root) = fixture();
    let path = root.join("folder/attachment.bin");
    fs::write(&path, b"original").unwrap();
    let browse = app
        .execute(false, |registry| registry.browse("default", ""))
        .unwrap();
    let version = &browse.directories[0].version;
    fs::write(&path, b"external").unwrap();
    let uri = resource_uri("default", "folder");
    let error = app
        .execute(true, |registry| registry.delete(&uri, version, "", true))
        .unwrap_err();
    assert_eq!(error.status, 409);
    assert_eq!(fs::read(&path).unwrap(), b"external");
    let current = app
        .execute(false, |registry| registry.browse("default", ""))
        .unwrap();
    assert_ne!(&current.directories[0].version, version);
    assert_eq!(
        app.registry.list_trash("default").unwrap()["items"],
        json!([])
    );
}

#[test]
fn cached_document_reads_keep_file_type_and_size_limits() {
    for replacement in ["large", "directory"] {
        let (_directory, app, root) = fixture();
        let path = root.join("note.md");
        let uri = resource_uri("default", "note.md");
        fs::write(&path, "Original body.\n").unwrap();
        document(&app, &uri);
        if replacement == "large" {
            fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_len(MAX_FILE_BYTES as u64 + 1)
                .unwrap();
        } else {
            fs::remove_file(&path).unwrap();
            fs::create_dir(&path).unwrap();
        }
        let error = app
            .execute(false, |registry| registry.document(&uri))
            .err()
            .unwrap();
        assert_eq!(error.status, if replacement == "large" { 413 } else { 404 });
    }
}

#[cfg(unix)]
#[test]
fn generated_cached_documents_still_reject_replaced_symlinks() {
    for replacement in ["file", "parent"] {
        let (directory, app, root) = fixture();
        let relative = "folder/note.md";
        let uri = resource_uri("default", relative);
        let outside = directory.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(
            outside.join("note.md"),
            "Outside bytes must stay private.\n",
        )
        .unwrap();
        fs::write(root.join(relative), "Original body.\n").unwrap();
        assert_eq!(document(&app, &uri).raw.as_ref(), "Original body.\n");
        navigation(&app);
        if replacement == "file" {
            fs::remove_file(root.join(relative)).unwrap();
            std::os::unix::fs::symlink(outside.join("note.md"), root.join(relative)).unwrap();
        } else {
            fs::rename(root.join("folder"), directory.path().join("prior-folder")).unwrap();
            std::os::unix::fs::symlink(&outside, root.join("folder")).unwrap();
        }
        for refresh in [false, true] {
            if refresh {
                app.refresh();
            }
            let error = app
                .execute(false, |registry| registry.document(&uri))
                .err()
                .unwrap();
            assert_eq!(error.status, 400, "{replacement}: {refresh}");
            let error = app
                .execute(false, |registry| registry.read(&uri, 0, 64000, None, ""))
                .unwrap_err();
            assert_eq!(error.status, 400, "{replacement}: {refresh}");
            assert_eq!(
                fs::read(outside.join("note.md")).unwrap(),
                b"Outside bytes must stay private.\n"
            );
        }
    }
}

#[cfg(unix)]
#[test]
fn generated_cached_document_reads_recheck_current_unix_permissions() {
    use std::os::unix::fs::PermissionsExt;

    struct RestorePermissions {
        path: PathBuf,
        permissions: fs::Permissions,
    }

    impl Drop for RestorePermissions {
        fn drop(&mut self) {
            let _ = fs::set_permissions(&self.path, self.permissions.clone());
        }
    }

    for name in NAMES {
        for boundary in ["file-read", "ancestor-traverse"] {
            for order in ["document-first", "navigation-first"] {
                let (_directory, app, root) = fixture();
                let relative = format!("folder/{name}");
                let uri = resource_uri("default", &relative);
                let path = root.join(&relative);
                let original = "Old cached text.\n";
                let external = "External 中文 😀 changed content.\n";
                fs::write(&path, original).unwrap();
                if order == "document-first" {
                    assert_eq!(document(&app, &uri).raw.as_ref(), original);
                }
                let _ = navigation(&app);
                if order == "navigation-first" {
                    assert_eq!(document(&app, &uri).raw.as_ref(), original);
                }
                fs::write(&path, external).unwrap();
                let protected = if boundary == "file-read" {
                    path.clone()
                } else {
                    root.join("folder")
                };
                let restore = RestorePermissions {
                    permissions: fs::metadata(&protected).unwrap().permissions(),
                    path: protected,
                };
                let denied_bits = if boundary == "file-read" {
                    0o444
                } else {
                    0o111
                };
                fs::set_permissions(
                    &restore.path,
                    fs::Permissions::from_mode(restore.permissions.mode() & !denied_bits),
                )
                .unwrap();
                assert_eq!(
                    fs::read(&path).unwrap_err().kind(),
                    std::io::ErrorKind::PermissionDenied,
                    "{name}: {boundary}: {order}"
                );
                let document_error = app
                    .execute(false, |registry| registry.document(&uri))
                    .err()
                    .unwrap();
                let read_error = app
                    .execute(false, |registry| registry.read(&uri, 0, 64000, None, ""))
                    .unwrap_err();
                fs::set_permissions(&restore.path, restore.permissions.clone()).unwrap();
                assert_eq!(document_error.status, 404, "{name}: {boundary}: {order}");
                assert_eq!(read_error.status, 404, "{name}: {boundary}: {order}");
                let restored = document(&app, &uri);
                let restored_read = app
                    .execute(false, |registry| registry.read(&uri, 0, 64000, None, ""))
                    .unwrap();
                assert_eq!(
                    restored.raw.as_ref(),
                    original,
                    "{name}: {boundary}: {order}"
                );
                assert_eq!(
                    restored_read["content"], original,
                    "{name}: {boundary}: {order}"
                );
                app.refresh();
                assert_eq!(
                    document(&app, &uri).raw.as_ref(),
                    external,
                    "{name}: {boundary}: {order}"
                );
                let refreshed_read = app
                    .execute(false, |registry| registry.read(&uri, 0, 64000, None, ""))
                    .unwrap();
                assert_eq!(
                    refreshed_read["content"], external,
                    "{name}: {boundary}: {order}"
                );
                assert_eq!(fs::read(&path).unwrap(), external.as_bytes());
            }
        }
    }
}
