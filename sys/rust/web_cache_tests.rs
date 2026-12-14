use super::*;

#[test]
fn generated_read_scopes_retain_external_changes_until_refresh() {
    for read_count in [0, 1, 5, 9] {
        let directory = tempfile::tempdir().unwrap();
        let app = App::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let path = directory.path().join("obsdian/default/note.md");
        fs::write(&path, "Old body.\n").unwrap();
        let first = app.read_scope();
        let scan = first.scan("default").unwrap();
        assert_eq!(scan.documents.len(), 1);
        fs::write(&path, "New body.\n").unwrap();
        fs::write(path.with_file_name("added.md"), "Added body.\n").unwrap();
        for _ in 0..read_count {
            app.execute(false, |registry| {
                assert!(Arc::ptr_eq(&registry.scan("default")?, &scan));
                assert_eq!(
                    registry
                        .document("coral://vault/default/note.md")?
                        .raw
                        .as_ref(),
                    "Old body.\n"
                );
                Ok(())
            })
            .unwrap();
        }
        app.refresh();
        let refreshed = app.read_scope();
        assert_eq!(refreshed.scan("default").unwrap().documents.len(), 2);
        assert!(!Arc::ptr_eq(&refreshed.scan("default").unwrap(), &scan));
        assert_eq!(
            refreshed
                .document("coral://vault/default/note.md")
                .unwrap()
                .raw
                .as_ref(),
            "New body.\n"
        );
    }
}

#[test]
fn a_retained_scope_cannot_fill_the_new_epoch_after_refresh() {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let path = directory.path().join("obsdian/default/note.md");
    fs::write(&path, "Old body.\n").unwrap();
    let old = app.read_scope();
    old.scan("default").unwrap();
    fs::write(&path, "New body.\n").unwrap();
    app.refresh();
    let old_browse = old.browse("default", "").unwrap();
    assert_eq!(old_browse.documents[0].raw.as_ref(), "Old body.\n");
    app.execute(false, |registry| {
        let browse = registry.browse("default", "")?;
        assert_eq!(browse.documents[0].raw.as_ref(), "New body.\n");
        assert_eq!(registry.scan("default")?.documents.len(), 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn browser_reload_headers_request_fresh_reads() {
    for (name, value, expected) in [
        ("cache-control", "no-cache", true),
        ("cache-control", "max-age=0", true),
        ("cache-control", "max-age = \"0\"", true),
        ("cache-control", "max-age=60, No-Cache", true),
        ("cache-control", "MAX-AGE=0, no-store", true),
        ("cache-control", "max-age=1", false),
        ("cache-control", "max-age=10", false),
        ("cache-control", "no-store", false),
        ("cache-control", "no-cache-elsewhere", false),
        ("pragma", "no-cache", true),
        ("pragma", "other, NO-CACHE", true),
        ("pragma", "no-cache-elsewhere", false),
    ] {
        let mut headers = HeaderMap::new();
        headers.insert("sec-fetch-mode", "navigate".parse().unwrap());
        headers.insert(name, value.parse().unwrap());
        assert_eq!(browser_refresh(&headers), expected, "{name}: {value}");
    }
    assert!(!browser_refresh(&HeaderMap::new()));
    let mut headers = HeaderMap::new();
    headers.insert("sec-fetch-mode", "navigate".parse().unwrap());
    headers.append("cache-control", "max-age=60".parse().unwrap());
    headers.append("cache-control", "no-cache".parse().unwrap());
    assert!(browser_refresh(&headers));
    for mode in ["same-origin", "cors", "no-cors"] {
        headers.insert("sec-fetch-mode", mode.parse().unwrap());
        assert!(!browser_refresh(&headers), "{mode}");
    }
    headers.remove("sec-fetch-mode");
    assert!(!browser_refresh(&headers));
}

#[test]
fn mcp_refresh_replaces_the_shared_web_and_mcp_read_epoch() {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let path = directory.path().join("obsdian/default/note.md");
    let uri = "coral://vault/default/note.md";
    fs::write(&path, "Old body.\n").unwrap();
    let read = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_document","arguments":{"uri":uri}}});
    assert_eq!(
        app.mcp(&read).unwrap()["result"]["structuredContent"]["content"],
        "Old body.\n"
    );
    fs::write(&path, "New body.\n").unwrap();
    assert_eq!(
        app.mcp(&read).unwrap()["result"]["structuredContent"]["content"],
        "Old body.\n"
    );
    let refresh = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"refresh_vaults","arguments":{}}});
    let response = app.mcp(&refresh).unwrap();
    assert!(response["result"]["isError"].is_null());
    assert_eq!(
        response["result"]["structuredContent"]["vaults"][0]["document_count"],
        1
    );
    assert_eq!(
        app.mcp(&read).unwrap()["result"]["structuredContent"]["content"],
        "New body.\n"
    );
    app.execute(false, |registry| {
        assert_eq!(registry.document(uri)?.raw.as_ref(), "New body.\n");
        Ok(())
    })
    .unwrap();
}

#[tokio::test]
async fn fetch_no_store_keeps_the_epoch_and_browser_reload_replaces_it() {
    use hyper::service::Service;
    use hyper_util::service::TowerToHyperService;

    for (name, value) in [("cache-control", "max-age=0"), ("pragma", "no-cache")] {
        let directory = tempfile::tempdir().unwrap();
        let app = App::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let path = directory.path().join("obsdian/default/note.md");
        fs::write(&path, "Old body.\n").unwrap();
        app.execute(false, |registry| registry.scan("default"))
            .unwrap();
        fs::write(&path, "New body.\n").unwrap();
        for (mode, expected) in [("same-origin", "Old body.\n"), ("navigate", "New body.\n")] {
            let request = axum::http::Request::builder()
                .uri("/api/document?uri=coral://vault/default/note.md")
                .header("sec-fetch-mode", mode)
                .header(name, value)
                .body(Body::empty())
                .unwrap();
            let response = TowerToHyperService::new(app.clone().router())
                .call(request)
                .await
                .unwrap();
            assert_eq!(response.status(), 200);
            let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
            let result: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(result["content"], expected, "{name}: {mode}");
        }
    }
}

#[test]
fn generated_document_pages_preserve_fragments_and_follow_read_epoch_changes() {
    let uri = "coral://vault/default/note.md";
    for title in ["Before", "原始标题"] {
        for newline in ["\n", "\r\n"] {
            for indent in ["none", "2em"] {
                let directory = tempfile::tempdir().unwrap();
                let app = App::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                let path = directory.path().join("obsdian/default/note.md");
                let content = format!("---\ntitle: {title}\nparagraph_indent: {indent}\n---\n# {title}\n\n## Child\n\nOriginal marker. [[shared]]\n").replace('\n', newline);
                fs::write(&path, content).unwrap();
                fs::write(
                    path.with_file_name("target.md"),
                    "---\naliases: [shared]\n---\n# Target\n",
                )
                .unwrap();
                let page = || {
                    app.execute(false, |registry| {
                        registry.document_page(uri, "fixed-nonce", "", "")
                    })
                    .unwrap()
                };
                let original = page();
                assert!(original.contains("Original marker."));
                assert!(original.contains(&format!(
                    "<a href=\"{}\">shared</a>",
                    crate::markdown::view_url("coral://vault/default/target.md")
                )));
                assert_eq!(original.matches("<h2 id=\"child\">").count(), 1);
                assert_eq!(original.matches("<h1 ").count(), 1);
                assert!(original.contains("<a href=\"#child\">Child</a>"));
                assert_eq!(
                    original.contains("<p class=\"paragraph-indent\">"),
                    indent == "2em"
                );
                for _ in 0..3 {
                    assert_eq!(page(), original);
                }
                let old_version = app
                    .execute(false, |registry| Ok(registry.document(uri)?.version))
                    .unwrap();
                fs::write(&path, "---\ntitle: External\nparagraph_indent: none\n---\n# External\n\nExternal marker.\n").unwrap();
                assert_eq!(page(), original);
                let rejected = app
                    .execute(true, |registry| {
                        registry.update(uri, "Rejected marker.", &old_version)
                    })
                    .err()
                    .unwrap();
                assert_eq!(rejected.status, 409);
                let external = page();
                assert!(external.contains("External marker."));
                assert!(!external.contains("Original marker."));
                assert!(!external.contains("<p class=\"paragraph-indent\">"));
                let version = app
                    .execute(false, |registry| Ok(registry.document(uri)?.version))
                    .unwrap();
                app.execute(true, |registry| {
                    registry.update(uri, "# Saved\n\n## Child\n\nSaved marker.\n", &version)
                })
                .unwrap();
                let saved = page();
                assert!(saved.contains("Saved marker."));
                assert_eq!(page(), saved);
                fs::write(&path, "# Refreshed\n\nBrowser marker.\n").unwrap();
                assert_eq!(page(), saved);
                app.refresh();
                assert!(page().contains("Browser marker."));
                fs::write(&path, "# Refreshed\n\nMCP marker.\n").unwrap();
                assert!(!page().contains("MCP marker."));
                let refresh = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"refresh_vaults","arguments":{}}});
                let response = app.mcp(&refresh).unwrap();
                assert!(response["result"]["isError"].is_null());
                assert!(page().contains("MCP marker."));
                fs::remove_file(&path).unwrap();
                fs::create_dir(&path).unwrap();
                assert_eq!(
                    app.execute(false, |registry| registry.document_page(
                        uri,
                        "fixed-nonce",
                        "",
                        ""
                    ))
                    .unwrap_err()
                    .status,
                    404
                );
                fs::remove_dir(&path).unwrap();
                let file = fs::File::create(&path).unwrap();
                file.set_len(MAX_FILE_BYTES as u64 + 1).unwrap();
                assert_eq!(
                    app.execute(false, |registry| registry.document_page(
                        uri,
                        "fixed-nonce",
                        "",
                        ""
                    ))
                    .unwrap_err()
                    .status,
                    413
                );
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn generated_document_pages_follow_link_snapshots_when_a_vault_root_moves() {
    use crate::config::VaultConfig;
    use std::os::unix::fs::symlink;

    for title in ["Stable", "相同内容"] {
        for newline in ["\n", "\r\n"] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path();
            let alias = root.join("alias");
            let note = format!("# {title}\n\n[[shared]]\n").replace('\n', newline);
            for (folder, target) in [("first", "alpha"), ("second", "beta")] {
                fs::create_dir(root.join(folder)).unwrap();
                fs::write(root.join(folder).join("note.md"), &note).unwrap();
                fs::write(
                    root.join(folder).join(format!("{target}.md")),
                    "---\naliases: [shared]\n---\n# Target\n",
                )
                .unwrap();
            }
            symlink(root.join("first"), &alias).unwrap();
            let app = App::new(Config {
                data_dir: root.join("data"),
                vaults: [(
                    "linked".into(),
                    VaultConfig {
                        path: alias.clone(),
                        ..VaultConfig::default()
                    },
                )]
                .into(),
                ..Config::default()
            })
            .unwrap();
            let uri = "coral://vault/linked/note.md";
            let mut previous = None;
            let mut version = None;
            for (folder, target) in [("first", "alpha"), ("second", "beta"), ("first", "alpha")] {
                fs::remove_file(&alias).unwrap();
                symlink(root.join(folder), &alias).unwrap();
                app.execute(false, |registry| {
                    let scan = registry.scan("linked")?;
                    if let Some(old) = &previous {
                        assert!(!Arc::ptr_eq(old, &scan));
                    }
                    let document = registry.document(uri)?;
                    if let Some(old) = &version {
                        assert_eq!(old, &document.version);
                    }
                    version = Some(document.version);
                    let page = registry.document_page(uri, "fixed-nonce", "", "")?;
                    let expected = format!(
                        "<a href=\"{}\">shared</a>",
                        crate::markdown::view_url(&format!("coral://vault/linked/{target}.md"))
                    );
                    assert!(page.contains(&expected), "missing {expected}");
                    assert_eq!(registry.document_page(uri, "fixed-nonce", "", "")?, page);
                    previous = Some(scan);
                    Ok(())
                })
                .unwrap();
            }
        }
    }
}
