#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{content::*, vault::Registry};
use serde_json::json;
use std::fs;

#[cfg(unix)]
#[test]
fn generated_saves_preserve_every_owner_readable_unix_mode() {
    use std::os::unix::fs::PermissionsExt;

    let (_directory, registry) = fixture();
    let path = registry.vault("default").unwrap().root.join("shared.md");
    let uri = resource_uri("default", "shared.md");
    fs::write(&path, "Before.").unwrap();
    for owner in 4..8 {
        for group in 0..8 {
            for other in 0..8 {
                let mode = owner << 6 | group << 3 | other;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
                fs::write(&path, "Before.").unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
                let original = registry.document(&uri).unwrap();
                let body = format!("After mode {mode:o}.");
                let updated = registry.update(&uri, &body, &original.version).unwrap();
                assert_eq!(&*updated.body, body.as_str(), "mode {mode:o}");
                assert_eq!(
                    fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                    mode
                );
                let bytes = fs::read(&path).unwrap();
                assert_eq!(
                    registry
                        .update(&uri, "Stale.", &original.version)
                        .err()
                        .unwrap()
                        .status,
                    409
                );
                assert_eq!(fs::read(&path).unwrap(), bytes, "mode {mode:o}");
                assert_eq!(
                    fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                    mode
                );
            }
        }
    }
}

#[test]
fn generated_recursive_and_damaged_yaml_preserves_readable_source() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let payloads = [
        "value: &value\n  self: *value",
        "value: &value [*value]",
        "value: &value {self: *value}",
        "value: *missing",
        "value: [unfinished",
        "value: \"unfinished",
        "- unexpected sequence",
        "42",
    ];
    let mut count = 0;
    for payload in payloads {
        for ending in ["\n", "\r\n"] {
            for prefix in ["", "\u{feff}"] {
                let marker = format!("YAML_MARKER_{count}");
                let source = format!("---\n{payload}\n---\n\n{marker}\n").replace('\n', ending);
                let raw = format!("{prefix}{source}");
                let relative = format!("damaged-{count}.md");
                let uri = resource_uri("default", &relative);
                fs::write(vault.root.join(&relative), &raw).unwrap();
                let document = registry.document(&uri).unwrap();
                assert_eq!(&*document.body, raw.as_str(), "case {count}");
                assert!(!document.warning.is_empty(), "case {count}");
                assert_eq!(
                    registry.read(&uri, 0, 64000, None, "").unwrap()["content"],
                    raw
                );
                assert_eq!(registry.download(&uri).unwrap().0, raw.as_bytes());
                let page = registry.document_page(&document.uri, "", "", "").unwrap();
                assert!(
                    page.contains("YAML 属性格式无效，已显示原文"),
                    "case {count}"
                );
                assert!(page.contains(&marker), "case {count}");
                count += 1;
            }
        }
    }
    let scan = registry.scan("default").unwrap();
    assert_eq!(scan.documents.len(), count);
    assert_eq!(scan.skipped, 0);
}

#[test]
fn generated_damaged_trash_records_do_not_hide_healthy_data_or_get_purged() {
    let states = [
        "{".into(),
        "[]".into(),
        "{}".into(),
        json!({"id":"other","source":"managed","state":"trash","directory":"damaged"}).to_string(),
        json!({"id":"damaged","source":"unknown","state":"trash"}).to_string(),
        json!({"id":"damaged","source":"managed","state":"unknown"}).to_string(),
        json!({"id":"damaged","source":"managed","state":"trash","directory":"../escape"})
            .to_string(),
        json!({"id":"damaged","source":"managed","state":"trash","directory":"C:"}).to_string(),
    ];
    let records = [
        "{".into(),
        "[]".into(),
        "{}".into(),
        json!({"path":"../../../../outside.md","kind":"file"}).to_string(),
        json!({"path":"/absolute.md","kind":"file"}).to_string(),
        json!({"path":"old.md","kind":"unknown"}).to_string(),
        json!({"path":"old.md","kind":"file","members":["old.md","old.md"]}).to_string(),
        json!({"path":"old.md","kind":"file","members":["old.md","other.md","third.md"]})
            .to_string(),
    ];
    for (seed, (state, record)) in states.into_iter().zip(records).enumerate() {
        let (directory, registry) = fixture();
        let default = registry.vault("default").unwrap();
        let healthy = registry.create_named_vault("Healthy", "").unwrap();
        let damaged = registry.create_named_vault("Damaged", "").unwrap();
        let keep = format!("Keep original bytes {seed}.\r\n");
        for vault in [&default, &healthy, &damaged] {
            fs::write(vault.root.join("Keep.md"), &keep).unwrap();
        }
        let state_path = directory
            .path()
            .join(".coral/vault-trash/damaged/state.json");
        fs::create_dir_all(state_path.parent().unwrap()).unwrap();
        fs::write(&state_path, &state).unwrap();
        let outside = directory.path().join("outside.md");
        fs::write(&outside, "Outside bytes.").unwrap();
        let legacy_id = "11111111-1111-4111-8111-111111111111";
        let damaged_id = "22222222-2222-4222-8222-222222222222";
        let legacy = default
            .root
            .join(".trash")
            .join(legacy_id)
            .join("old/path/Legacy.md");
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        fs::write(&legacy, "Legacy bytes.\r\n").unwrap();
        let batch = default.root.join(".trash").join(damaged_id);
        fs::create_dir_all(&batch).unwrap();
        let record_path = batch.join(".coral-trash.json");
        fs::write(&record_path, &record).unwrap();
        fs::write(batch.join("old.md"), "Damaged batch payload.").unwrap();
        let discarded = registry
            .create(
                "default",
                "Discarded",
                "Delete these bytes.",
                Metadata::new(),
                "",
                "",
            )
            .unwrap();
        let receipt = registry
            .delete(&discarded.uri, &discarded.version, "", false)
            .unwrap();
        let listing = registry.list_trash("").unwrap();
        assert_eq!(listing["skipped"], 3, "seed {seed}");
        assert_eq!(listing["items"].as_array().unwrap().len(), 1, "seed {seed}");
        assert_eq!(listing["items"][0]["id"], receipt["entry_id"]);
        assert_eq!(registry.list_trash("default").unwrap()["skipped"], 2);
        assert_eq!(registry.list_trash("damaged").unwrap()["skipped"], 1);
        assert_eq!(registry.list_trash("healthy").unwrap()["skipped"], 0);
        let ids = registry.list_vaults().unwrap()["vaults"]
            .as_array()
            .unwrap()
            .iter()
            .map(|vault| vault["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert!(ids.iter().any(|id| id == "default"));
        assert!(ids.iter().any(|id| id == "healthy"));
        assert!(!ids.iter().any(|id| id == "damaged"));
        for purge in [false, true] {
            for id in [legacy_id, damaged_id] {
                let error = registry
                    .restore_trash("default", id, "untrusted", purge)
                    .err()
                    .unwrap();
                assert!(
                    matches!(error.status, 400 | 404),
                    "seed {seed}, item {id}: {error}"
                );
            }
            let error = registry
                .restore_vault("damaged", "untrusted", purge)
                .err()
                .unwrap();
            assert!(
                matches!(error.status, 400 | 404),
                "seed {seed}, damaged vault: {error}"
            );
        }
        registry
            .empty_trash("", listing["version"].as_str().unwrap())
            .unwrap();
        assert!(
            !default
                .root
                .join(".trash")
                .join(receipt["entry_id"].as_str().unwrap())
                .exists()
        );
        let reopened = Registry::new((*registry.config).clone()).unwrap();
        for registry in [&registry, &reopened] {
            let listing = registry.list_trash("").unwrap();
            assert_eq!(listing["skipped"], 3, "seed {seed}");
            assert_eq!(listing["items"], json!([]));
            assert_eq!(listing["vaults"], json!([]));
            for id in ["default", "healthy"] {
                assert_eq!(
                    &*registry.document(&resource_uri(id, "Keep.md")).unwrap().raw,
                    keep.as_str()
                );
            }
            assert!(registry.vault("damaged").is_err());
            assert!(registry.catalog("", false, "").is_ok());
            assert!(registry.trash_page("", "", "").is_ok());
        }
        assert_eq!(
            fs::read(&state_path).unwrap(),
            state.as_bytes(),
            "seed {seed}"
        );
        assert_eq!(
            fs::read(&record_path).unwrap(),
            record.as_bytes(),
            "seed {seed}"
        );
        assert_eq!(fs::read(&legacy).unwrap(), b"Legacy bytes.\r\n");
        assert_eq!(
            fs::read(batch.join("old.md")).unwrap(),
            b"Damaged batch payload."
        );
        assert_eq!(fs::read(&outside).unwrap(), b"Outside bytes.");
        assert_eq!(
            fs::read(damaged.root.join("Keep.md")).unwrap(),
            keep.as_bytes()
        );
    }
}
