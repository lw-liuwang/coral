use coral::{config::Config, content::resource_uri, markdown::Links, vault::Registry, web::App};
use std::{fs, sync::mpsc, thread, time::Duration};

#[test]
fn independent_read_operations_finish_while_another_reader_is_held() {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let (entered, first_entered) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let first_app = app.clone();
    let first = thread::spawn(move || {
        first_app.execute(false, |_| {
            entered.send(()).unwrap();
            released.recv().unwrap();
            Ok(())
        })
    });
    first_entered.recv_timeout(Duration::from_secs(5)).unwrap();
    let (finished, second_finished) = mpsc::channel();
    let second = thread::spawn(move || finished.send(app.execute(false, |_| Ok(42))).unwrap());
    let result = second_finished.recv_timeout(Duration::from_secs(5));
    release.send(()).unwrap();
    first.join().unwrap().unwrap();
    second.join().unwrap();
    assert_eq!(result.unwrap().unwrap(), 42);
    assert!(!directory.path().join(".coral/write.lock").exists());
}

#[test]
fn fresh_link_snapshots_observe_alias_collisions_and_renames_without_changing_old_snapshots() {
    for ending in ["\n", "\r\n"] {
        let directory = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let vault = registry.vault("default").unwrap();
        fs::create_dir(vault.root.join("docs")).unwrap();
        fs::write(
            vault.root.join("docs/a.md"),
            format!("---{ending}aliases: [shared, 中文]{ending}---{ending}Original"),
        )
        .unwrap();
        fs::write(
            vault.root.join("ref.md"),
            format!("[[shared]]{ending}{ending}```text{ending}[[ghost]]{ending}```"),
        )
        .unwrap();
        let first = registry.scan("default").unwrap();
        let initial = Links::new(&first.documents);
        let uri = resource_uri("default", "docs/a.md");
        assert_eq!(initial.resolve("shared", None, false).unwrap().uri, uri);
        assert_eq!(
            initial
                .resolve("%E4%B8%AD%E6%96%87", None, false)
                .unwrap()
                .uri,
            uri
        );
        let page = registry.document_page(&uri, "test-nonce", "", "").unwrap();
        assert!(
            page.contains(
                r#"<section class="backlinks"><h2>反向链接 <span class="muted">1</span>"#
            )
        );
        assert_eq!(
            first
                .documents
                .iter()
                .find(|d| d.relative == "ref.md")
                .unwrap()
                .wiki_targets()
                .as_ref(),
            ["shared"]
        );

        fs::write(
            vault.root.join("other.md"),
            format!("---{ending}aliases: [shared]{ending}---{ending}Other"),
        )
        .unwrap();
        let ambiguous = registry.scan("default").unwrap();
        let current = Links::new(&ambiguous.documents);
        assert!(current.resolve("shared", None, false).is_none());
        assert_eq!(current.resolve("中文", None, false).unwrap().uri, uri);
        let page = registry.document_page(&uri, "test-nonce", "", "").unwrap();
        assert!(!page.contains(r#"<section class="backlinks">"#));

        fs::rename(
            vault.root.join("docs/a.md"),
            vault.root.join("docs/renamed.md"),
        )
        .unwrap();
        let renamed = registry.scan("default").unwrap();
        let current = Links::new(&renamed.documents);
        assert!(current.resolve("docs/a", None, false).is_none());
        assert_eq!(
            current.resolve("docs/renamed", None, false).unwrap().uri,
            resource_uri("default", "docs/renamed.md")
        );
        assert_eq!(initial.resolve("shared", None, false).unwrap().uri, uri);
        assert_eq!(
            initial
                .resolve("docs/a", None, false)
                .unwrap()
                .body
                .as_ref(),
            "Original"
        );
        assert!(initial.resolve("docs/renamed", None, false).is_none());
    }
}
