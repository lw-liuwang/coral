use coral::{
    config::Config,
    content::{encode_uri, resource_uri},
    markdown::{escape, view_url},
    vault::Registry,
    web::App,
};
use std::{fs, path::PathBuf, sync::Arc};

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

fn document_page(registry: &Registry, relative: &str) -> String {
    registry
        .document_page(&resource_uri("default", relative), "fixed-nonce", "", "")
        .unwrap()
}

fn lint_page(registry: &Registry) -> String {
    registry.lint_page("default", "fixed-nonce").unwrap()
}

fn article(page: &str) -> &str {
    page.split_once("<article ")
        .unwrap()
        .1
        .split_once("</article>")
        .unwrap()
        .0
}

fn href(relative: &str) -> String {
    escape(&view_url(&resource_uri("default", relative)))
}

fn has_link(page: &str, relative: &str) -> bool {
    article(page).contains(&format!(r#"href="{}""#, href(relative)))
}

fn broken_link(page: &str, title: &str) -> bool {
    let target = escape(&format!("/new?vault=default&title={}", encode_uri(title)));
    article(page).contains(&format!(
        r#"href="{target}" class="broken" title="页面不存在">{title}</a>"#
    ))
}

#[test]
fn cached_pages_resolve_paths_suffixes_unicode_percent_and_aliases() {
    let (_directory, app, root) = fixture();
    for (relative, raw) in [
        (
            "资料/目标 中文%.markdown",
            "---\naliases: [稳定别名, 重复别名]\n---\n# Target\n\n## Part\n",
        ),
        (
            "资料/duplicate.md",
            "---\naliases: [重复别名]\n---\n# Duplicate\n",
        ),
        ("docs/a%20b.md", "# Literal percent\n"),
        ("docs/a b.md", "# Space\n"),
        (
            "source.md",
            "[[资料/目标 中文%.markdown]] [[目标 中文%]] [[稳定别名]] [[重复别名]] [[docs/a%20b]] [[docs/a b]]\n",
        ),
    ] {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, raw).unwrap();
    }

    let page = app
        .execute(false, |registry| Ok(document_page(registry, "source.md")))
        .unwrap();
    assert!(
        has_link(&page, "资料/目标 中文%.markdown"),
        "{}",
        article(&page)
    );
    assert_eq!(
        article(&page)
            .matches(&format!(r#"href="{}""#, href("资料/目标 中文%.markdown")))
            .count(),
        3,
        "{}",
        article(&page)
    );
    assert!(has_link(&page, "docs/a%20b.md"), "{}", article(&page));
    assert!(has_link(&page, "docs/a b.md"), "{}", article(&page));
    assert!(broken_link(&page, "重复别名"), "{}", article(&page));

    let lint = app
        .execute(false, |registry| Ok(lint_page(registry)))
        .unwrap();
    assert!(lint.contains("断链 · 1"), "{lint}");
    assert!(lint.contains("重复别名"), "{lint}");

    assert_eq!(
        fs::read(root.join("source.md")).unwrap(),
        "[[资料/目标 中文%.markdown]] [[目标 中文%]] [[稳定别名]] [[重复别名]] [[docs/a%20b]] [[docs/a b]]\n"
            .as_bytes()
    );
}

#[test]
fn link_epochs_keep_old_aliases_until_refresh_then_invalidate_writes_and_renames() {
    let (_directory, app, root) = fixture();
    fs::write(
        root.join("one.md"),
        "---\naliases: [新别名, stable]\n---\n# One\n",
    )
    .unwrap();
    fs::write(root.join("source.md"), "[[新别名]]\n").unwrap();

    let source_uri = resource_uri("default", "source.md");
    let old = app
        .execute(false, |registry| {
            let page = document_page(registry, "source.md");
            let lint = lint_page(registry);
            Ok((registry.scoped(true), page, lint))
        })
        .unwrap();
    assert!(has_link(&old.1, "one.md"), "{}", article(&old.1));
    assert!(old.2.contains("没有断链"), "{}", old.2);

    fs::write(root.join("two.md"), "---\naliases: [新别名]\n---\n# Two\n").unwrap();
    let before_refresh = app
        .execute(false, |registry| {
            Ok((document_page(registry, "source.md"), lint_page(registry)))
        })
        .unwrap();
    assert!(
        has_link(&before_refresh.0, "one.md"),
        "{}",
        article(&before_refresh.0)
    );
    assert!(
        before_refresh.1.contains("没有断链"),
        "{}",
        before_refresh.1
    );

    app.refresh();
    for _ in 0..2 {
        let after_refresh = app
            .execute(false, |registry| {
                Ok((document_page(registry, "source.md"), lint_page(registry)))
            })
            .unwrap();
        assert!(
            broken_link(&after_refresh.0, "新别名"),
            "{}",
            article(&after_refresh.0)
        );
        assert!(after_refresh.1.contains("断链 · 1"), "{}", after_refresh.1);
        let old_page = document_page(&old.0, "source.md");
        let old_lint = lint_page(&old.0);
        assert!(has_link(&old_page, "one.md"), "{}", article(&old_page));
        assert!(old_lint.contains("没有断链"), "{}", old_lint);
    }

    let source = app
        .execute(false, |registry| registry.document(&source_uri))
        .unwrap();
    app.execute(true, |registry| {
        registry.update(&source_uri, "[[stable]]\n", &source.version)
    })
    .unwrap();
    let after_write = app
        .execute(false, |registry| Ok(document_page(registry, "source.md")))
        .unwrap();
    assert!(
        has_link(&after_write, "one.md"),
        "{}",
        article(&after_write)
    );
    assert!(
        !broken_link(&after_write, "stable"),
        "{}",
        article(&after_write)
    );

    let one_uri = resource_uri("default", "one.md");
    let one = app
        .execute(false, |registry| registry.document(&one_uri))
        .unwrap();
    app.execute(true, |registry| {
        registry.rename(&one_uri, "renamed.md", &one.version, "", false)
    })
    .unwrap();
    let after_rename = app
        .execute(false, |registry| Ok(document_page(registry, "source.md")))
        .unwrap();
    assert!(
        has_link(&after_rename, "renamed.md"),
        "{}",
        article(&after_rename)
    );
    assert!(
        !has_link(&after_rename, "one.md"),
        "{}",
        article(&after_rename)
    );
    assert!(
        app.execute(false, |registry| registry.document(&one_uri))
            .is_err(),
        "renamed document still resolved through the old URI"
    );

    let old_page = document_page(&old.0, "source.md");
    let old_lint = lint_page(&old.0);
    assert!(has_link(&old_page, "one.md"), "{}", article(&old_page));
    assert!(old_lint.contains("没有断链"), "{}", old_lint);
}
