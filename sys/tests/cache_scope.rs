use coral::{
    config::{Config, VaultConfig},
    content::resource_uri,
    vault::Registry,
};
use std::{fs, path::Path};

fn registry_with_aliases(directory: &Path, aliases: &[(&str, &Path)]) -> Registry {
    let mut config = Config {
        data_dir: directory.join("data"),
        ..Config::default()
    };
    for (id, root) in aliases {
        config.vaults.insert(
            (*id).into(),
            VaultConfig {
                path: root.to_path_buf(),
                ..VaultConfig::default()
            },
        );
    }
    Registry::new(config).unwrap()
}

#[test]
fn generated_shared_root_aliases_keep_requested_vault_identity() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shared");
    fs::create_dir(&root).unwrap();
    let ids = ["first", "second", "third"];
    let registry = registry_with_aliases(directory.path(), &ids.map(|id| (id, root.as_path())));
    let folders = [
        ("1", 1, 0),
        ("2", 2, 1),
        ("10", 1, 0),
        ("empty", 0, 0),
        ("中文😀", 1, 0),
    ];
    for (relative, count, _) in folders {
        fs::create_dir(root.join(relative)).unwrap();
        if count > 0 {
            fs::write(root.join(relative).join("payload.bin"), [0, 255, 13, 10]).unwrap();
        }
    }
    fs::write(root.join("2/note.md"), "Nested note.\n").unwrap();
    let mut folder_versions = Vec::new();
    for (round, relative) in ["Shared.md", "中文😀.md", "space #%.md"].iter().enumerate() {
        let raw = format!("---\ntitle: Shared title\n---\naliasword{round}\n");
        fs::write(root.join(relative), &raw).unwrap();
        for index in 0..ids.len() * 3 {
            let id = ids[(index + round) % ids.len()];
            let uri = resource_uri(id, relative);
            let document = registry.document(&uri).unwrap();
            assert_eq!(document.uri, uri);
            assert_eq!(document.vault_id, id);
            assert_eq!(document.relative, *relative);
            assert_eq!(document.title, "Shared title");
            assert_eq!(document.raw.as_ref(), raw);
            let read = registry.read(&uri, 0, 64000, None, "").unwrap();
            assert_eq!(read["uri"], uri);
            assert_eq!(read["vault_id"], id);
            assert_eq!(read["path"], *relative);
            assert_eq!(read["content"], raw);
            for document in &registry.scan(id).unwrap().documents {
                assert_eq!(document.vault_id, id);
                assert_eq!(document.uri, resource_uri(id, &document.relative));
            }
            let request = registry.scoped(true);
            let browse = request.browse(id, "").unwrap();
            assert_eq!(browse.total, round + 2);
            assert_eq!(browse.skipped, 0);
            assert_eq!(browse.documents.len(), round + 1);
            for document in &browse.documents {
                assert_eq!(document.vault_id, id);
                assert_eq!(document.uri, resource_uri(id, &document.relative));
            }
            assert_eq!(browse.directories.len(), folders.len());
            for (directory, (relative, file_count, document_count)) in
                browse.directories.iter().zip(folders)
            {
                assert_eq!(directory.name, relative);
                assert_eq!(directory.relative, relative);
                assert_eq!(directory.uri, resource_uri(id, relative));
                assert_eq!(directory.file_count, file_count, "{id}: {relative}");
                assert_eq!(directory.document_count, document_count, "{id}: {relative}");
            }
            let current_versions = browse
                .directories
                .iter()
                .map(|directory| directory.version.clone())
                .collect::<Vec<_>>();
            if folder_versions.is_empty() {
                folder_versions = current_versions;
            } else {
                assert_eq!(current_versions, folder_versions, "{id}");
            }
            let nested = request.browse(id, "2").unwrap();
            assert_eq!(nested.documents.len(), 1);
            assert_eq!(nested.documents[0].vault_id, id);
            assert_eq!(nested.documents[0].relative, "2/note.md");
            assert_eq!(nested.documents[0].uri, resource_uri(id, "2/note.md"));
            let search = registry
                .search(&format!("aliasword{round}"), id, 100, 0)
                .unwrap();
            let results = search["results"].as_array().unwrap();
            assert_eq!(results.len(), 1);
            assert_eq!(results[0]["uri"], uri);
            assert_eq!(results[0]["vault_id"], id);
            assert_eq!(results[0]["path"], *relative);
        }
    }
}

#[test]
fn generated_nested_root_aliases_keep_relative_paths_and_search_tokens() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shared");
    let inner = root.join("scopeword");
    fs::create_dir_all(&inner).unwrap();
    let aliases = [("outer", root.as_path()), ("inner", inner.as_path())];
    for order in [aliases, [aliases[1], aliases[0]]] {
        let registry = registry_with_aliases(directory.path(), &aliases);
        for round in 0..4 {
            let raw = format!("---\ntitle: Neutral title {round}\n---\nbodyword{round}\n");
            fs::write(inner.join("note.md"), &raw).unwrap();
            for (id, _) in order {
                let relative = if id == "outer" {
                    "scopeword/note.md"
                } else {
                    "note.md"
                };
                let uri = resource_uri(id, relative);
                let document = registry.document(&uri).unwrap();
                assert_eq!(document.uri, uri);
                assert_eq!(document.vault_id, id);
                assert_eq!(document.relative, relative);
                assert_eq!(document.title, format!("Neutral title {round}"));
                assert_eq!(document.raw.as_ref(), raw);
                let read = registry.read(&uri, 0, 64000, None, "").unwrap();
                assert_eq!(read["uri"], uri);
                assert_eq!(read["vault_id"], id);
                assert_eq!(read["path"], relative);
                let scan = registry.scan(id).unwrap();
                assert_eq!(scan.documents.len(), 1);
                assert_eq!(scan.documents[0].relative, relative);
                assert_eq!(scan.documents[0].uri, uri);
                for query in [format!("bodyword{round}"), format!("Neutral title {round}")] {
                    let search = registry.search(&query, id, 100, 0).unwrap();
                    assert_eq!(search["total"], 1);
                    assert_eq!(search["results"][0]["uri"], uri);
                    assert_eq!(search["results"][0]["vault_id"], id);
                    assert_eq!(search["results"][0]["path"], relative);
                }
                let path_search = registry.search("scopeword", id, 100, 0).unwrap();
                assert_eq!(path_search["total"], usize::from(id == "outer"));
                if id == "outer" {
                    assert_eq!(path_search["results"][0]["uri"], uri);
                }
            }
        }
    }
}

#[test]
fn generated_same_id_nested_roots_keep_each_document_context() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shared");
    let inner = root.join("sub");
    fs::create_dir_all(&inner).unwrap();
    let raw = "---\ntitle: Alias probe\n---\nFixed body.\n";
    let version = "26a311f21c49ca5d74a888175d8066f8a6fafa07fa54fecf69ee4cbf02167706";
    let files = [
        ("a.md", "a.md"),
        ("中文😀.md", "%E4%B8%AD%E6%96%87%F0%9F%98%80.md"),
        ("space #%.md", "space%20%23%25.md"),
    ];
    for (name, _) in files {
        fs::write(inner.join(name), raw).unwrap();
    }
    for first_inner in [false, true] {
        let registry = registry_with_aliases(directory.path(), &[("alias", root.as_path())]);
        let outer_vault = registry.vault("alias").unwrap();
        let mut inner_vault = outer_vault.clone();
        inner_vault.root = inner.clone();
        for (name, encoded) in files {
            for use_inner in [first_inner, !first_inner, first_inner, !first_inner] {
                let (vault, prefix) = if use_inner {
                    (&inner_vault, "")
                } else {
                    (&outer_vault, "sub/")
                };
                let relative = format!("{prefix}{name}");
                let uri = format!("coral://vault/alias/{prefix}{encoded}");
                let actual = registry.document_at(vault, &relative).unwrap();
                let fresh = Registry::new(registry.config.as_ref().clone())
                    .unwrap()
                    .document_at(vault, &relative)
                    .unwrap();
                for document in [&actual, &fresh] {
                    assert_eq!(document.uri, uri);
                    assert_eq!(document.vault_id, "alias");
                    assert_eq!(document.relative, relative);
                    assert_eq!(document.raw.as_ref(), raw);
                    assert_eq!(document.body.as_ref(), "Fixed body.\n");
                    assert_eq!(document.size_bytes, 39);
                    assert_eq!(document.version, version);
                    assert_eq!(document.title, "Alias probe");
                }
                assert_eq!(actual.public(), fresh.public());
                assert_eq!(fs::read(inner.join(name)).unwrap(), raw.as_bytes());
            }
        }
    }
}
