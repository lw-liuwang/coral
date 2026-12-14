#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;
#[path = "support/disk.rs"]
mod disk_snapshot;
use disk_snapshot::disk_state;

use coral::{
    config::{Config, VaultConfig},
    content::{Metadata, parse_markdown, resource_uri},
    vault::Registry,
};
use serde_json::{Value, json};
use std::fs;

fn vault_version(registry: &Registry, id: &str) -> String {
    registry.list_vaults().unwrap()["vaults"]
        .as_array()
        .unwrap()
        .iter()
        .find(|vault| vault["id"] == id)
        .unwrap()["version"]
        .as_str()
        .unwrap()
        .into()
}

#[test]
fn generated_named_vaults_keep_identity_content_and_search_across_restart_and_restore() {
    let ids = regex::Regex::new(r"^[a-z][a-z0-9_-]{0,63}$").unwrap();
    for name in ["学习笔记", "ReadNotes", "Research 😀"] {
        let (directory, mut registry) = fixture();
        let vault = registry.create_named_vault(name, "研究记录").unwrap();
        let expected = json!({
            "id": vault.id,
            "name": name,
            "description": "研究记录",
            "root": directory.path().join("obsdian").join(&vault.id),
        });
        assert!(ids.is_match(&vault.id));
        assert_eq!(serde_json::to_value(&vault).unwrap(), expected);
        let document = registry
            .create(&vault.id, "研究", "可检索的内容", Metadata::new(), "", "")
            .unwrap();
        registry = Registry::new((*registry.config).clone()).unwrap();
        assert_eq!(
            serde_json::to_value(registry.vault(&vault.id).unwrap()).unwrap(),
            expected
        );
        let search = registry.search("可检索", &vault.id, 20, 0).unwrap();
        assert_eq!(search["total"], 1);
        assert_eq!(search["results"][0]["uri"], document.uri);
        let receipt = registry
            .delete_vault(&vault.id, &vault_version(&registry, &vault.id))
            .unwrap();
        assert_eq!(receipt["scope"], "vault");
        assert_eq!(receipt["vault_id"], vault.id);
        assert!(receipt.get("entry_id").is_none());
        assert!(!receipt["version"].as_str().unwrap().is_empty());
        registry = Registry::new((*registry.config).clone()).unwrap();
        registry
            .restore_vault(&vault.id, receipt["version"].as_str().unwrap(), false)
            .unwrap();
        assert_eq!(
            serde_json::to_value(registry.vault(&vault.id).unwrap()).unwrap(),
            expected
        );
        assert_eq!(registry.document(&document.uri).unwrap().raw, document.raw);
    }
}

#[test]
fn generated_vault_restore_uses_original_directory_with_current_and_legacy_state() {
    for legacy in [false, true] {
        let (directory, registry) = fixture();
        let vault = registry.create_vault("research", "", "Reading").unwrap();
        fs::write(vault.root.join("note.md"), b"Original content").unwrap();
        let receipt = registry
            .delete_vault(&vault.id, &vault_version(&registry, &vault.id))
            .unwrap();
        let mut version = receipt["version"].as_str().unwrap().to_string();
        if legacy {
            let path = registry.state_dir(&vault.id).unwrap().join("state.json");
            let mut record: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            record.as_object_mut().unwrap().remove("directory");
            fs::write(&path, serde_json::to_vec(&record).unwrap()).unwrap();
            let trash = registry.list_trash(&vault.id).unwrap();
            assert_eq!(trash["vaults"].as_array().unwrap().len(), 1);
            version = trash["vaults"][0]["version"].as_str().unwrap().into();
        }
        registry.restore_vault(&vault.id, &version, false).unwrap();
        let restored = registry.vault(&vault.id).unwrap();
        assert_eq!(restored.root, vault.root);
        assert_eq!(restored.name, "Reading");
        assert!(!directory.path().join("obsdian/reading").exists());
        assert_eq!(
            fs::read(restored.root.join("note.md")).unwrap(),
            b"Original content"
        );
    }
}

#[test]
fn legacy_manifest_ids_and_default_vault_restore_keep_their_original_directories() {
    let (directory, registry) = fixture();
    let root = directory.path().join("obsdian/archive");
    fs::create_dir(&root).unwrap();
    fs::write(
        root.join(".coral-vault.json"),
        br#"{"id":"stable-id","description":"Legacy manifest"}"#,
    )
    .unwrap();
    for (id, name, expected_root) in [
        ("stable-id", "archive", root),
        (
            "default",
            "default",
            directory.path().join("obsdian/default"),
        ),
    ] {
        let original = registry.vault(id).unwrap();
        assert_eq!(original.id, id);
        assert_eq!(original.name, name);
        assert_eq!(original.root, expected_root);
        let receipt = registry
            .delete_vault(id, &vault_version(&registry, id))
            .unwrap();
        registry
            .restore_vault(id, receipt["version"].as_str().unwrap(), false)
            .unwrap();
        assert_eq!(
            serde_json::to_value(registry.vault(id).unwrap()).unwrap(),
            serde_json::to_value(original).unwrap()
        );
    }
}

#[test]
fn mcp_vault_creation_keeps_ascii_ids_separate_from_display_names() {
    let (directory, registry) = fixture();
    let plain = registry
        .call_tool(
            "create_vault",
            &json!({"name":"MyNotes","description":"Original call"}),
        )
        .unwrap();
    assert_eq!(plain["vault_id"], "mynotes");
    assert_eq!(plain["name"], "mynotes");
    assert_eq!(plain["description"], "Original call");
    let named = registry
        .call_tool(
            "create_vault",
            &json!({"name":"team","display_name":"团队知识库"}),
        )
        .unwrap();
    assert_eq!(named["vault_id"], "team");
    assert_eq!(named["name"], "团队知识库");
    let before = disk_state(directory.path());
    assert_eq!(
        registry
            .call_tool("create_vault", &json!({"name":"团队"}))
            .err()
            .unwrap()
            .status,
        400
    );
    assert_eq!(disk_state(directory.path()), before);
}

#[test]
fn invalid_named_vaults_leave_all_paths_and_bytes_unchanged() {
    let (directory, registry) = fixture();
    let before = disk_state(directory.path());
    for name in [
        "".into(),
        "  ".into(),
        "first\nsecond".into(),
        "界".repeat(201),
    ] {
        assert_eq!(
            registry.create_named_vault(&name, "").err().unwrap().status,
            400
        );
        assert_eq!(disk_state(directory.path()), before, "{name:?}");
    }
    let vaults = registry.vaults().unwrap();
    assert_eq!(vaults.len(), 1);
    assert_eq!(vaults[0].id, "default");
}

#[test]
fn generated_receipts_restore_the_exact_first_bilingual_batch_after_a_second_delete() {
    for name in ["Note", "中文 😀", "space # 100%"] {
        let (directory, registry) = fixture();
        let source = registry
            .create("default", name, "Original Chinese", Metadata::new(), "", "")
            .unwrap();
        registry
            .create_language(
                &source.uri,
                "en",
                "Original English",
                &source.version,
                "zh",
                "English",
            )
            .unwrap();
        let family = registry.family(&source.uri).unwrap();
        let first = registry
            .delete(
                &family.primary.uri,
                &family.primary.version,
                &family.signature(),
                false,
            )
            .unwrap();
        assert_eq!(first["scope"], "item");
        assert_eq!(first["vault_id"], "default");
        assert!(!first["entry_id"].as_str().unwrap().is_empty());
        assert!(!first["version"].as_str().unwrap().is_empty());
        let replacement = registry
            .create("default", name, "Second deletion", Metadata::new(), "", "")
            .unwrap();
        assert_eq!(replacement.uri, family.primary.uri);
        let second = registry
            .delete(&replacement.uri, &replacement.version, "", false)
            .unwrap();
        assert_ne!(second["entry_id"], first["entry_id"]);
        registry
            .restore_trash(
                "default",
                first["entry_id"].as_str().unwrap(),
                first["version"].as_str().unwrap(),
                false,
            )
            .unwrap();
        let root = registry.vault("default").unwrap().root;
        for document in &family.versions {
            assert_eq!(registry.document(&document.uri).unwrap().raw, document.raw);
            assert_eq!(
                fs::read(root.join(&document.relative)).unwrap(),
                document.raw.as_bytes()
            );
        }
        let before = disk_state(directory.path());
        assert_eq!(
            registry
                .restore_trash(
                    "default",
                    second["entry_id"].as_str().unwrap(),
                    second["version"].as_str().unwrap(),
                    false
                )
                .err()
                .unwrap()
                .status,
            409
        );
        assert_eq!(disk_state(directory.path()), before);
        assert_eq!(
            registry.document(&family.primary.uri).unwrap().body,
            family.primary.body
        );
    }
}

#[test]
fn generated_directory_receipts_keep_attachments_and_refuse_recreated_directories() {
    for name in ["nested", "中文 #100%"] {
        for attachment in [b"Attachment bytes".as_slice(), &[0, 255, 42, 0]] {
            let (directory, registry) = fixture();
            let root = registry.vault("default").unwrap().root;
            let path = root.join(name);
            fs::create_dir_all(path.join("child")).unwrap();
            fs::create_dir_all(path.join("assets")).unwrap();
            fs::write(path.join("child/note.md"), b"Nested note").unwrap();
            fs::write(path.join("assets/picture.txt"), attachment).unwrap();
            let uri = resource_uri("default", name);
            let entry = registry.entry(&uri).unwrap();
            let receipt = registry.delete(&uri, &entry.version, "", true).unwrap();
            fs::create_dir(&path).unwrap();
            fs::write(path.join("new.md"), b"New content").unwrap();
            let before = disk_state(directory.path());
            assert_eq!(
                registry
                    .restore_trash(
                        "default",
                        receipt["entry_id"].as_str().unwrap(),
                        receipt["version"].as_str().unwrap(),
                        false
                    )
                    .err()
                    .unwrap()
                    .status,
                409
            );
            assert_eq!(disk_state(directory.path()), before);
            fs::remove_file(path.join("new.md")).unwrap();
            fs::remove_dir(&path).unwrap();
            registry
                .restore_trash(
                    "default",
                    receipt["entry_id"].as_str().unwrap(),
                    receipt["version"].as_str().unwrap(),
                    false,
                )
                .unwrap();
            assert_eq!(
                fs::read(path.join("child/note.md")).unwrap(),
                b"Nested note"
            );
            assert_eq!(
                fs::read(path.join("assets/picture.txt")).unwrap(),
                attachment
            );
        }
    }
}

#[test]
fn frontmatter_keeps_unquoted_date_strings_and_empty_metadata() {
    for ending in ["\n", "\r\n"] {
        let raw = "---\ncreated: 2026-11-26\ncustom: [2026-11-25, true, 3]\n---\nBody"
            .replace('\n', ending);
        let (metadata, body) = parse_markdown(&raw).unwrap();
        assert_eq!(metadata["created"], "2026-11-26");
        assert_eq!(metadata["custom"], json!(["2026-11-25", true, 3]));
        assert_eq!(body, "Body");
        let raw = "---\n---\nEmpty properties".replace('\n', ending);
        let (metadata, body) = parse_markdown(&raw).unwrap();
        assert!(metadata.is_empty());
        assert_eq!(body, "Empty properties");
    }
}

#[test]
fn generated_external_vault_registration_restore_keeps_original_paths_and_bytes() {
    for raw in ["External", "# External\r\n中文 😀\r\n"] {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("external");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("note.md"), raw).unwrap();
        fs::write(root.join("attachment.bin"), [0, 255, 13, 10]).unwrap();
        let saved = disk_state(&root);
        let mut config = Config {
            data_dir: directory.path().join("managed"),
            ..Config::default()
        };
        config.vaults.insert(
            "external".into(),
            VaultConfig {
                path: root.clone(),
                ..VaultConfig::default()
            },
        );
        let registry = Registry::new(config).unwrap();
        let receipt = registry
            .delete_vault("external", &vault_version(&registry, "external"))
            .unwrap();
        assert!(registry.vault("external").is_err());
        assert_eq!(disk_state(&root), saved);
        registry
            .restore_vault("external", receipt["version"].as_str().unwrap(), false)
            .unwrap();
        assert_eq!(registry.vault("external").unwrap().root, root);
        assert_eq!(
            registry
                .document(&resource_uri("external", "note.md"))
                .unwrap()
                .raw
                .as_ref(),
            raw
        );
        assert_eq!(disk_state(&root), saved);
    }
}
