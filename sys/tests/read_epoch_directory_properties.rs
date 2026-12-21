use coral::{
    config::Config,
    content::{join, resource_uri},
    markdown::escape,
    vault::snapshot,
    views::directory_url,
    web::App,
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs, path::PathBuf, sync::Arc};

fn fixture() -> (tempfile::TempDir, Arc<App>, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let root = app.registry.vault("default").unwrap().root;
    (directory, app, root)
}

fn mcp(app: &App, name: &str, arguments: Value) -> Value {
    let response = app
        .mcp(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}}))
        .unwrap();
    assert!(response["result"]["isError"].is_null(), "{response}");
    response["result"]["structuredContent"].clone()
}

fn directory_paths(app: &App, relative: &str) -> BTreeSet<String> {
    mcp(
        app,
        "browse_directory",
        json!({"vault_id":"default","directory":relative}),
    )["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["kind"] == "directory")
        .map(|entry| entry["relative"].as_str().unwrap().to_string())
        .collect()
}

fn home(app: &App, relative: &str) -> String {
    app.execute(false, |registry| {
        registry.home("default", relative, "fixed-nonce", &Default::default())
    })
    .unwrap()
}

fn directory_sections(html: &str) -> [&str; 2] {
    let tree = html.split_once("<nav class=\"folder-tree\"").unwrap().1;
    let list = html
        .split_once("<ul class=\"page-list file-list\"")
        .unwrap()
        .1;
    [
        tree.split_once("</nav>").unwrap().0,
        list.split_once("</ul>").unwrap().0,
    ]
}

#[test]
fn generated_unvisited_directories_wait_for_refresh_in_web_and_mcp() {
    for name in ["added", "中文 空格", "emoji😀 #%"] {
        for relative in ["", "Nested parent 中文"] {
            for warm in ["scan", "other-directory"] {
                for first_read in ["web", "mcp"] {
                    let (_temporary, app, root) = fixture();
                    let known = join(relative, "known");
                    let added = join(relative, name);
                    fs::create_dir_all(root.join(&known)).unwrap();
                    fs::create_dir(root.join("neighbor")).unwrap();
                    fs::write(root.join(join(relative, "current.md")), "Current body.\n").unwrap();
                    app.execute(false, |registry| {
                        if warm == "scan" {
                            registry.scan("default")?;
                        } else {
                            registry.browse("default", "neighbor")?;
                        }
                        Ok(())
                    })
                    .unwrap();
                    fs::create_dir(root.join(&added)).unwrap();
                    let note = join(&added, "note.md");
                    let raw = "# External 中文😀\r\n\r\nNew body.\r\n";
                    fs::write(root.join(&note), raw).unwrap();
                    let known_link =
                        format!("href=\"{}\"", escape(&directory_url("default", &known)));
                    let added_link =
                        format!("href=\"{}\"", escape(&directory_url("default", &added)));
                    let expected: BTreeSet<_> = if relative.is_empty() {
                        [known.clone(), "neighbor".to_string()]
                            .into_iter()
                            .collect()
                    } else {
                        [known.clone()].into_iter().collect()
                    };
                    let assert_web = || {
                        let html = home(&app, relative);
                        for section in directory_sections(&html) {
                            assert!(
                                section.contains(&known_link),
                                "{relative}: {warm}: {first_read}"
                            );
                            assert!(
                                !section.contains(&added_link),
                                "{name}: {relative}: {warm}: {first_read}"
                            );
                        }
                    };
                    let assert_mcp = || {
                        assert_eq!(
                            directory_paths(&app, relative),
                            expected,
                            "{name}: {relative}: {warm}: {first_read}"
                        );
                    };
                    if first_read == "web" {
                        assert_web();
                        assert_mcp();
                        app.refresh();
                    } else {
                        assert_mcp();
                        assert_web();
                        mcp(&app, "refresh_vaults", json!({}));
                    }
                    let html = home(&app, relative);
                    for section in directory_sections(&html) {
                        assert!(
                            section.contains(&added_link),
                            "{name}: {relative}: {warm}: {first_read}"
                        );
                    }
                    let mut refreshed = expected;
                    refreshed.insert(added.clone());
                    assert_eq!(directory_paths(&app, relative), refreshed);
                    let child = mcp(
                        &app,
                        "browse_directory",
                        json!({"vault_id":"default","directory":added}),
                    );
                    assert_eq!(child["entries"].as_array().unwrap().len(), 1);
                    assert_eq!(child["entries"][0]["path"], note);
                    assert_eq!(fs::read(root.join(note)).unwrap(), raw.as_bytes());
                }
            }
        }
    }
}

#[test]
fn direct_registries_still_discover_external_directories_after_a_scan() {
    for read_only in [false, true] {
        for name in ["added", "中文 空格", "emoji😀 #%"] {
            let (_temporary, app, root) = fixture();
            let registry = app.registry.scoped(read_only);
            registry.scan("default").unwrap();
            fs::create_dir(root.join(name)).unwrap();
            fs::write(root.join(name).join("note.md"), "New body.\n").unwrap();
            let browse = registry.browse("default", "").unwrap();
            assert_eq!(browse.directories.len(), 1);
            assert_eq!(browse.directories[0].relative, name);
        }
    }
}

#[test]
fn known_directory_snapshots_keep_current_bytes_and_stale_delete_conflicts() {
    let (_temporary, app, root) = fixture();
    fs::create_dir(root.join("known")).unwrap();
    let attachment = root.join("known/attachment.bin");
    fs::write(&attachment, b"original").unwrap();
    app.execute(false, |registry| registry.scan("default"))
        .unwrap();
    fs::write(&attachment, b"external before first browse").unwrap();
    fs::write(root.join("known/added.bin"), [0, 255, 13, 10]).unwrap();
    let expected = snapshot(&root, "known").unwrap();
    let browse = app
        .execute(false, |registry| registry.browse("default", ""))
        .unwrap();
    let folder = &browse.directories[0];
    assert_eq!(
        (&folder.version, folder.file_count),
        (&expected.0, expected.1)
    );
    assert_eq!(folder.file_count, 2);
    fs::write(&attachment, b"external after first browse").unwrap();
    let error = app
        .execute(true, |registry| {
            registry.delete(&resource_uri("default", "known"), &folder.version, "", true)
        })
        .unwrap_err();
    assert_eq!(error.status, 409);
    assert_eq!(
        fs::read(attachment).unwrap(),
        b"external after first browse"
    );
    assert_eq!(
        fs::read(root.join("known/added.bin")).unwrap(),
        [0, 255, 13, 10]
    );
    assert_eq!(
        app.registry.list_trash("default").unwrap()["items"],
        json!([])
    );
}
