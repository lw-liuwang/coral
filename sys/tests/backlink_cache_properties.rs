use coral::{config::Config, content::resource_uri, vault::Registry, web::App};
use std::{fs, path::PathBuf, sync::LazyLock};

fn fixture() -> (tempfile::TempDir, std::sync::Arc<App>, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let root = app.registry.vault("default").unwrap().root;
    (directory, app, root)
}

fn backlinks(registry: &Registry, relative: &str) -> Vec<String> {
    static LINKS: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"<a href="([^"]*)""#).unwrap());
    let uri = resource_uri("default", relative);
    let html = registry.document_page(&uri, "test-nonce", "", "").unwrap();
    let Some((_, section)) = html.split_once(r#"<section class="backlinks">"#) else {
        return vec![];
    };
    let section = section.split_once("</section>").unwrap().0;
    LINKS
        .captures_iter(section)
        .map(|capture| {
            let url = url::Url::parse(&format!("http://coral.invalid{}", &capture[1])).unwrap();
            assert_eq!(url.path(), "/document", "{section}");
            assert!(url.fragment().is_none(), "{section}");
            url.query_pairs()
                .find(|(key, _)| key == "uri")
                .unwrap()
                .1
                .into_owned()
        })
        .collect()
}

fn app_backlinks(app: &App, relative: &str) -> Vec<String> {
    app.execute(false, |registry| Ok(backlinks(registry, relative)))
        .unwrap()
}

#[test]
fn generated_backlinks_follow_current_family_members_with_an_older_scan() {
    for newline in ["\n", "\r\n"] {
        for queries in [
            ["target.md", "target.en.md", "target.md"],
            ["target.en.md", "target.md", "target.en.md"],
        ] {
            let (_directory, app, root) = fixture();
            for (relative, raw) in [
                (
                    "target.md",
                    "---\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: zh\ncoral_primary: true\n---\n# Target\n",
                ),
                (
                    "target.en.md",
                    "---\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: en\ncoral_primary: false\n---\n# English target\n",
                ),
                ("source.md", "[[target.en]] [[target.en#Part]]\n"),
            ] {
                fs::write(root.join(relative), raw.replace('\n', newline)).unwrap();
            }
            let registry = app.registry.scoped(true);
            let scan = registry.scan("default").unwrap();
            let target_uri = resource_uri("default", "target.md");
            assert_eq!(scan.groups[&target_uri].versions.len(), 2);
            let external = "# Target without language metadata\n".replace('\n', newline);
            fs::write(root.join("target.md"), &external).unwrap();
            assert_eq!(registry.family(&target_uri).unwrap().versions.len(), 1);
            for query in queries {
                let expected = if query == "target.en.md" {
                    vec![resource_uri("default", "source.md")]
                } else {
                    vec![]
                };
                assert_eq!(backlinks(&registry, query), expected, "{query}");
            }
            assert_eq!(
                fs::read_to_string(root.join("target.md")).unwrap(),
                external
            );
        }
    }
}

#[test]
fn generated_cached_backlink_queries_keep_each_targets_first_matching_source_order() {
    for repetitions in [1, 2, 15] {
        for queries in [
            ["10-target.md", "40-other.md", "10-target.en.md"],
            ["40-other.md", "10-target.en.md", "10-target.md"],
        ] {
            let (_directory, app, root) = fixture();
            for (relative, metadata, body) in [
                (
                    "01-source.en.md",
                    "title: English source\ncoral_note_id: 00000000-0000-0000-0000-000000000002\ncoral_language: en\ncoral_primary: false",
                    "[[10-target.en]]\n\n".repeat(repetitions),
                ),
                (
                    "10-target.md",
                    "title: Target\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: zh\ncoral_primary: true",
                    "[[10-target]] [[10-target.en]] [[#Part]]\n".into(),
                ),
                (
                    "10-target.en.md",
                    "title: English target\ncoral_note_id: 00000000-0000-0000-0000-000000000001\ncoral_language: en\ncoral_primary: false",
                    "[[10-target.en]] [[10-target]] [[#Part]]\n".into(),
                ),
                (
                    "20-second.md",
                    "title: Second source",
                    "[[10-target]] [[10-target.en]] [[40-other]]\n\n".repeat(repetitions),
                ),
                (
                    "30-source.md",
                    "title: Primary source\ncoral_note_id: 00000000-0000-0000-0000-000000000002\ncoral_language: zh\ncoral_primary: true",
                    "[[10-target]] [[40-other]]\n\n".repeat(repetitions),
                ),
                (
                    "40-other.md",
                    "title: Other target",
                    "[[40-other]]\n".into(),
                ),
                (
                    "50-decoy.md",
                    "title: Code decoy",
                    "`[[10-target]] [[40-other]]`\n\n```md\n[[10-target.en]] [[40-other]]\n```\n"
                        .into(),
                ),
            ] {
                fs::write(root.join(relative), format!("---\n{metadata}\n---\n{body}")).unwrap();
            }
            for _ in 0..2 {
                for query in queries {
                    let expected = if query == "40-other.md" {
                        ["20-second.md", "30-source.md"]
                    } else {
                        ["30-source.md", "20-second.md"]
                    }
                    .map(|relative| resource_uri("default", relative));
                    assert_eq!(
                        app_backlinks(&app, query),
                        expected,
                        "repetitions={repetitions}, query={query}"
                    );
                }
            }
        }
    }
}

#[test]
fn generated_backlink_epochs_change_after_refresh_and_completed_writes() {
    for repetitions in [1, 2, 15] {
        let (_directory, app, root) = fixture();
        for (relative, raw) in [
            ("a.md", "# Target A\n"),
            ("b.md", "# Target B\n"),
            ("source.md", "[[a]]\n"),
        ] {
            fs::write(root.join(relative), raw).unwrap();
        }
        fs::create_dir(root.join("occupied")).unwrap();
        let source_uri = resource_uri("default", "source.md");
        assert_eq!(
            app_backlinks(&app, "a.md"),
            std::slice::from_ref(&source_uri)
        );
        assert!(app_backlinks(&app, "b.md").is_empty());
        let external = "[[b]]\n\n".repeat(repetitions);
        fs::write(root.join("source.md"), &external).unwrap();
        assert!(app_backlinks(&app, "b.md").is_empty());
        assert_eq!(
            app_backlinks(&app, "a.md"),
            std::slice::from_ref(&source_uri)
        );
        app.refresh();
        assert!(app_backlinks(&app, "a.md").is_empty());
        assert_eq!(
            app_backlinks(&app, "b.md"),
            std::slice::from_ref(&source_uri)
        );
        let source = app
            .execute(false, |registry| registry.document(&source_uri))
            .unwrap();
        assert_eq!(source.raw.as_ref(), external);
        app.execute(true, |registry| {
            registry.update(&source_uri, "[[a]]\n", &source.version)
        })
        .unwrap();
        assert!(app_backlinks(&app, "b.md").is_empty());
        assert_eq!(
            app_backlinks(&app, "a.md"),
            std::slice::from_ref(&source_uri)
        );
        let source = app
            .execute(false, |registry| registry.document(&source_uri))
            .unwrap();
        let result = app.execute(true, |registry| {
            registry.update(&source_uri, &external, &source.version)?;
            registry.create_directory("default", "", "occupied")
        });
        assert_eq!(result.unwrap_err().status, 409);
        assert!(app_backlinks(&app, "a.md").is_empty());
        assert_eq!(
            app_backlinks(&app, "b.md"),
            std::slice::from_ref(&source_uri)
        );
        let source = app
            .execute(false, |registry| registry.document(&source_uri))
            .unwrap();
        assert_eq!(source.body.as_ref(), external);
    }
}

#[test]
fn generated_retained_scopes_cannot_replace_new_epoch_backlinks() {
    for old_target_first in [false, true] {
        let (_directory, app, root) = fixture();
        for (relative, raw) in [
            ("a.md", "# Target A\n"),
            ("b.md", "# Target B\n"),
            ("source.md", "[[a]]\n"),
        ] {
            fs::write(root.join(relative), raw).unwrap();
        }
        let old = app
            .execute(false, |registry| Ok(registry.scoped(true)))
            .unwrap();
        let old_scan = old.scan("default").unwrap();
        fs::write(root.join("source.md"), "[[b]]\n\nExternal body.\n").unwrap();
        app.refresh();
        let source_uri = resource_uri("default", "source.md");
        if old_target_first {
            assert_eq!(backlinks(&old, "a.md"), std::slice::from_ref(&source_uri));
        }
        assert!(app_backlinks(&app, "a.md").is_empty());
        assert_eq!(
            app_backlinks(&app, "b.md"),
            std::slice::from_ref(&source_uri)
        );
        assert_eq!(backlinks(&old, "a.md"), std::slice::from_ref(&source_uri));
        assert!(backlinks(&old, "b.md").is_empty());
        assert!(app_backlinks(&app, "a.md").is_empty());
        assert_eq!(app_backlinks(&app, "b.md"), [source_uri]);
        assert_eq!(old_scan.documents.len(), 3);
        assert_eq!(
            fs::read_to_string(root.join("a.md")).unwrap(),
            "# Target A\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("b.md")).unwrap(),
            "# Target B\n"
        );
    }
}
