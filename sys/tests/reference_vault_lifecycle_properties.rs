use coral::{
    config::{Config, VaultConfig},
    content::{Metadata, resource_uri},
    vault::Registry,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

fn fixture() -> (tempfile::TempDir, Registry, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let project = directory.path().join("project");
    fs::create_dir_all(project.join("docs")).unwrap();
    let mut config = Config {
        data_dir: directory.path().join("data"),
        ..Config::default()
    };
    config.vaults.insert(
        "project".into(),
        VaultConfig {
            name: "Project".into(),
            path: project.clone(),
            ..VaultConfig::default()
        },
    );
    (directory, Registry::new(config).unwrap(), project)
}

fn entry(listing: &Value, collection: &str, id: &str) -> Value {
    listing[collection]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == id)
        .unwrap()
        .clone()
}

fn delete_vault(registry: &Registry, id: &str) {
    let vault = entry(&registry.list_vaults().unwrap(), "vaults", id);
    registry
        .delete_vault(id, vault["version"].as_str().unwrap())
        .unwrap();
}

fn reject<T>(result: coral::Result<T>, status: u16, text: &str) {
    match result {
        Err(error) => {
            assert_eq!(error.status, status);
            assert!(error.message.contains(text), "{}", error.message);
        }
        Ok(_) => panic!("operation unexpectedly succeeded"),
    }
}

fn disk_state(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn visit(root: &Path, directory: &Path, state: &mut BTreeMap<PathBuf, Option<Vec<u8>>>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let content = if entry.file_type().unwrap().is_dir() {
                visit(root, &path, state);
                None
            } else {
                Some(fs::read(&path).unwrap())
            };
            state.insert(path.strip_prefix(root).unwrap().into(), content);
        }
    }
    let mut state = BTreeMap::new();
    visit(root, root, &mut state);
    state
}

#[test]
fn moved_data_directory_keeps_default_and_managed_trash_content() {
    let (directory, registry, _) = fixture();
    let managed = registry.create_vault("Relocated", "", "").unwrap();
    registry
        .create(
            &managed.id,
            "Retained",
            "Original content",
            Metadata::new(),
            "",
            "",
        )
        .unwrap();
    for id in ["default", managed.id.as_str()] {
        delete_vault(&registry, id);
    }
    let moved = directory.path().join("moved");
    fs::rename(&registry.config.data_dir, &moved).unwrap();
    let restarted = Registry::new(Config {
        data_dir: moved.clone(),
        ..Config::default()
    })
    .unwrap();
    for vault in restarted.list_trash("").unwrap()["vaults"]
        .as_array()
        .unwrap()
    {
        restarted
            .restore_vault(
                vault["id"].as_str().unwrap(),
                vault["version"].as_str().unwrap(),
                false,
            )
            .unwrap();
    }
    assert_eq!(
        restarted.vault("default").unwrap().root,
        moved.join("obsdian/default")
    );
    assert_eq!(
        restarted.vault(&managed.id).unwrap().root,
        moved.join("obsdian/relocated")
    );
    assert_eq!(
        &*restarted.scan(&managed.id).unwrap().documents[0].body,
        "Original content"
    );
    assert!(!registry.config.data_dir.exists());
}

#[test]
fn corrupt_vault_state_stays_hidden_and_survives_empty_trash_and_restart() {
    for bytes in ["{", "null", "[]"] {
        let (_directory, registry, _) = fixture();
        let vault = registry.create_vault("Damaged", "", "").unwrap();
        let state = registry.state_dir(&vault.id).unwrap().join("state.json");
        fs::create_dir_all(state.parent().unwrap()).unwrap();
        fs::write(&state, bytes).unwrap();
        assert!(
            !registry
                .vaults()
                .unwrap()
                .iter()
                .any(|item| item.id == vault.id)
        );
        assert_eq!(registry.list_trash("").unwrap()["skipped"], 1);
        assert_eq!(registry.list_trash(&vault.id).unwrap()["skipped"], 1);
        let listing = registry.list_trash("").unwrap();
        registry
            .empty_trash("", listing["version"].as_str().unwrap())
            .unwrap();
        assert_eq!(fs::read(&state).unwrap(), bytes.as_bytes());
        let restarted = Registry::new((*registry.config).clone()).unwrap();
        assert_eq!(restarted.list_trash("").unwrap()["skipped"], 1);
    }
}

#[test]
fn normalized_ascii_vaults_are_visible_to_running_registries_and_preserve_collisions() {
    let (directory, registry, _) = fixture();
    let observer = Registry::new((*registry.config).clone()).unwrap();
    let vault = registry
        .create_vault(" Project-Notes ", "设计文档", "")
        .unwrap();
    assert_eq!(vault.name, "project-notes");
    assert_eq!(
        vault.root,
        registry.config.data_dir.join("obsdian/project-notes")
    );
    assert!(vault.root.join(".obsidian").exists());
    let doc = registry
        .create(&vault.id, "设计", "独立知识库内容", Metadata::new(), "", "")
        .unwrap();
    assert_eq!(
        entry(&observer.list_vaults().unwrap(), "vaults", &vault.id)["document_count"],
        1
    );
    assert_eq!(
        &*observer.document(&doc.uri).unwrap().body,
        "独立知识库内容"
    );
    assert!(observer.scan("default").unwrap().documents.is_empty());
    assert!(
        !observer
            .list_vaults()
            .unwrap()
            .to_string()
            .contains(directory.path().to_str().unwrap())
    );
    let restarted = Registry::new((*registry.config).clone()).unwrap();
    assert_eq!(restarted.vault(&vault.id).unwrap().description, "设计文档");
    for name in [
        "default",
        "project",
        "project-notes",
        "../escape",
        ".hidden",
        "a/b",
        "",
        " ",
    ] {
        assert!(registry.create_vault(name, "", "").is_err(), "{name:?}");
    }
    let unregistered = registry.config.data_dir.join("obsdian/unregistered");
    fs::create_dir(&unregistered).unwrap();
    fs::write(unregistered.join("keep.md"), b"keep").unwrap();
    assert!(registry.create_vault("unregistered", "", "").is_err());
    assert_eq!(fs::read(unregistered.join("keep.md")).unwrap(), b"keep");
}

#[test]
fn ascii_vault_names_keep_directory_identity_and_reject_invalid_or_trashed_names() {
    let (_directory, registry, _) = fixture();
    let vault = registry.create_vault(" Kernel ", "内核知识", "").unwrap();
    assert_eq!(vault.id, "kernel");
    assert_eq!(vault.name, "kernel");
    assert_eq!(vault.root, registry.config.data_dir.join("obsdian/kernel"));
    reject(registry.create_vault("KERNEL", "", ""), 409, "同名");
    for name in [
        "内核",
        "../kernel",
        ".hidden",
        "kernel/notes",
        "kernel notes",
        "123",
        &"a".repeat(65),
    ] {
        reject(registry.create_vault(name, "", ""), 400, "仓库名称");
    }
    delete_vault(&registry, "kernel");
    reject(registry.create_vault("kernel", "", ""), 409, "回收站");
    delete_vault(&registry, "default");
    assert!(registry.create_vault("default", "", "").is_err());
}

#[test]
fn migrated_vault_ids_reserve_the_original_directory_while_in_trash() {
    for (name, id) in [
        ("kernel", "old-uuid"),
        ("kernel_2", "old_uuid_2"),
        ("kernel-3", "old-id-3"),
    ] {
        let (_directory, registry, _) = fixture();
        let root = registry.config.data_dir.join("obsdian").join(name);
        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::write(root.join("notes.md"), b"Core knowledge").unwrap();
        fs::write(
            root.join(".coral-vault.json"),
            json!({"id":id,"name":"Old title","description":"Migrated"}).to_string(),
        )
        .unwrap();
        delete_vault(&registry, id);
        let vault = entry(&registry.list_trash("").unwrap(), "vaults", id);
        let saved = disk_state(&registry.config.data_dir);
        reject(registry.create_vault(name, "", ""), 409, "回收站");
        assert_eq!(disk_state(&registry.config.data_dir), saved);
        registry
            .restore_vault(id, vault["version"].as_str().unwrap(), false)
            .unwrap();
        assert_eq!(registry.vault(id).unwrap().root, root);
        assert_eq!(
            &*registry
                .document(&resource_uri(id, "notes.md"))
                .unwrap()
                .body,
            "Core knowledge"
        );
        delete_vault(&registry, id);
        let vault = entry(&registry.list_trash("").unwrap(), "vaults", id);
        registry
            .restore_vault(id, vault["version"].as_str().unwrap(), true)
            .unwrap();
        let fresh = registry.create_vault(name, "", "").unwrap();
        assert_eq!(fresh.root, root);
        assert!(registry.scan(&fresh.id).unwrap().documents.is_empty());
    }
}

#[test]
fn empty_trash_rejects_stale_snapshots_and_preserves_unrecognized_records_and_outside_bytes() {
    let (directory, registry, _) = fixture();
    let root = registry.vault("default").unwrap().root;
    let old = root.join(".trash/11111111-1111-4111-8111-111111111111/old/path/Legacy.md");
    fs::create_dir_all(old.parent().unwrap()).unwrap();
    fs::write(&old, b"Exact old bytes").unwrap();
    assert!(
        registry.list_trash("").unwrap()["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(registry.list_trash("").unwrap()["skipped"], 1);
    let doc = registry
        .create("default", "Discard", "Gone", Metadata::new(), "", "")
        .unwrap();
    registry.delete(&doc.uri, &doc.version, "", false).unwrap();
    let snapshot = registry.list_trash("").unwrap();
    let second = registry
        .create(
            "default",
            "Second",
            "Keep until confirmed",
            Metadata::new(),
            "",
            "",
        )
        .unwrap();
    registry
        .delete(&second.uri, &second.version, "", false)
        .unwrap();
    reject(
        registry.empty_trash("", snapshot["version"].as_str().unwrap()),
        409,
        "变化",
    );
    assert_eq!(
        registry.list_trash("").unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let bad_id = "22222222-2222-4222-8222-222222222222";
    let bad = root.join(".trash").join(bad_id);
    fs::create_dir(&bad).unwrap();
    fs::write(
        bad.join(".coral-trash.json"),
        json!({"path":"../outside.md","kind":"file","deleted_at":"2026-11-26T00:00:00Z"})
            .to_string(),
    )
    .unwrap();
    let outside = directory.path().join("outside.md");
    fs::write(&outside, b"Keep outside").unwrap();
    assert!(
        registry
            .restore_trash("default", bad_id, "x", false)
            .is_err()
    );
    assert!(
        registry
            .restore_trash("default", "../escape", "x", true)
            .is_err()
    );
    let listing = registry.list_trash("").unwrap();
    assert_eq!(listing["skipped"], 2);
    registry
        .empty_trash("", listing["version"].as_str().unwrap())
        .unwrap();
    assert!(
        registry.list_trash("").unwrap()["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(bad.exists());
    assert_eq!(fs::read(old).unwrap(), b"Exact old bytes");
    assert_eq!(fs::read(outside).unwrap(), b"Keep outside");
}

#[test]
fn managed_vault_recycle_restore_and_purge_remain_visible_to_running_observers() {
    for content in [
        "Unique recycled content",
        "\u{feff}---\r\ntitle: 中文\r\n---\r\nUnique recycled content\r\n",
    ] {
        let (_directory, registry, _) = fixture();
        let vault = registry.create_vault("recycle", "", "").unwrap();
        fs::write(vault.root.join("Document.md"), content).unwrap();
        let uri = resource_uri("recycle", "Document.md");
        let observer = Registry::new((*registry.config).clone()).unwrap();
        assert_eq!(
            registry
                .search("Unique recycled content", "", 20, 0)
                .unwrap()["results"][0]["uri"],
            uri
        );
        delete_vault(&registry, &vault.id);
        assert!(!vault.root.exists());
        assert!(!observer.vaults().unwrap().iter().any(|v| v.id == vault.id));
        assert_eq!(
            registry
                .search("Unique recycled content", "", 20, 0)
                .unwrap()["total"],
            0
        );
        assert!(observer.document(&uri).is_err());
        assert!(registry.create_vault("recycle", "", "").is_err());
        let item = entry(&observer.list_trash("").unwrap(), "vaults", &vault.id);
        assert_eq!(item["external"], false);
        assert!(!item.to_string().contains(vault.root.to_str().unwrap()));
        fs::create_dir(&vault.root).unwrap();
        reject(
            registry.restore_vault(&vault.id, item["version"].as_str().unwrap(), false),
            409,
            "已存在",
        );
        fs::remove_dir(&vault.root).unwrap();
        registry
            .restore_vault(&vault.id, item["version"].as_str().unwrap(), false)
            .unwrap();
        assert_eq!(&*observer.document(&uri).unwrap().raw, content);
        delete_vault(&registry, &vault.id);
        let item = entry(&registry.list_trash("").unwrap(), "vaults", &vault.id);
        registry
            .restore_vault(&vault.id, item["version"].as_str().unwrap(), true)
            .unwrap();
        assert!(
            !observer.list_trash("").unwrap()["vaults"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["id"] == vault.id)
        );
        assert!(!observer.vaults().unwrap().iter().any(|v| v.id == vault.id));
        assert!(
            registry
                .restore_vault(&vault.id, item["version"].as_str().unwrap(), false)
                .is_err()
        );
        let fresh = registry.create_vault("recycle", "", "").unwrap();
        assert_eq!(observer.vault(&vault.id).unwrap().name, fresh.name);
        assert!(observer.scan(&vault.id).unwrap().documents.is_empty());
    }
}

#[test]
fn external_vault_purge_keeps_source_bytes_and_default_stays_deleted_after_restart() {
    let (_directory, registry, project) = fixture();
    let root = registry.vault("default").unwrap().root;
    let source = project.join("docs/External.md");
    fs::write(&source, b"Obsidian source").unwrap();
    delete_vault(&registry, "project");
    let item = entry(&registry.list_trash("").unwrap(), "vaults", "project");
    assert_eq!(item["external"], true);
    assert_eq!(fs::read(&source).unwrap(), b"Obsidian source");
    registry
        .restore_vault("project", item["version"].as_str().unwrap(), false)
        .unwrap();
    delete_vault(&registry, "project");
    let item = entry(&registry.list_trash("").unwrap(), "vaults", "project");
    registry
        .restore_vault("project", item["version"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(fs::read(source).unwrap(), b"Obsidian source");
    reject(registry.create_vault("project", "", ""), 409, "已存在");
    assert!(!registry.config.data_dir.join("obsdian/project").exists());
    assert!(!registry.vaults().unwrap().iter().any(|v| v.id == "project"));
    delete_vault(&registry, "default");
    let restarted = Registry::new((*registry.config).clone()).unwrap();
    assert!(!root.exists());
    assert!(restarted.vaults().unwrap().is_empty());
    let item = entry(&restarted.list_trash("").unwrap(), "vaults", "default");
    restarted
        .restore_vault("default", item["version"].as_str().unwrap(), false)
        .unwrap();
    assert!(root.exists());
    assert!(registry.vaults().unwrap().iter().any(|v| v.id == "default"));

    let (directory, registry, _) = fixture();
    let external = registry.config.data_dir.join("obsdian/external-target");
    fs::create_dir(&external).unwrap();
    fs::write(external.join("note.md"), b"Retained external source").unwrap();
    let mut config = (*registry.config).clone();
    config.vaults.insert(
        "external-id".into(),
        VaultConfig {
            path: external.clone(),
            ..VaultConfig::default()
        },
    );
    let registry = Registry::new(config).unwrap();
    delete_vault(&registry, "external-id");
    let saved = directory.path().join("saved-external");
    fs::rename(&external, &saved).unwrap();
    let fresh = registry.create_vault("external-target", "", "").unwrap();
    assert_eq!(fresh.root, external);
    assert!(registry.scan(&fresh.id).unwrap().documents.is_empty());
    assert_eq!(
        fs::read(saved.join("note.md")).unwrap(),
        b"Retained external source"
    );
}

#[test]
fn scoped_empty_trash_keeps_other_vault_entries() {
    for (cleared, retained) in [("default", "project"), ("project", "default")] {
        let (_directory, registry, _) = fixture();
        for (id, title, body) in [("default", "First", "one"), ("project", "Second", "two")] {
            let doc = registry
                .create(id, title, body, Metadata::new(), "", "")
                .unwrap();
            registry.delete(&doc.uri, &doc.version, "", false).unwrap();
        }
        let listing = registry.list_trash(cleared).unwrap();
        registry
            .empty_trash(cleared, listing["version"].as_str().unwrap())
            .unwrap();
        assert!(
            registry.list_trash(cleared).unwrap()["items"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            registry.list_trash(retained).unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}
