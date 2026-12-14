use coral::{
    config::{Config, VaultConfig},
    content::json_digest,
    vault::Registry,
};
use regex::Regex;
use serde_json::Value;
use std::{collections::BTreeSet, fs};
use url::Url;

fn fixture(vaults: &[(&str, &str)]) -> (tempfile::TempDir, Registry) {
    let directory = tempfile::tempdir().unwrap();
    let mut config = Config {
        data_dir: directory.path().into(),
        ..Config::default()
    };
    for (id, name) in vaults {
        let path = directory.path().join("external").join(id);
        fs::create_dir_all(&path).unwrap();
        config.vaults.insert(
            (*id).into(),
            VaultConfig {
                name: (*name).into(),
                path,
                ..VaultConfig::default()
            },
        );
    }
    (directory, Registry::new(config).unwrap())
}

fn result_uris(result: &Value) -> BTreeSet<String> {
    let results = result["results"].as_array().unwrap();
    let uris = results
        .iter()
        .map(|item| item["uri"].as_str().unwrap().to_owned())
        .collect::<BTreeSet<_>>();
    assert_eq!(results.len(), uris.len());
    assert_eq!(result["total"], results.len());
    uris
}

fn page_uris(page: &str) -> BTreeSet<String> {
    let pattern = Regex::new(r#"data-document-uri="([^"]+)""#).unwrap();
    let matches = pattern
        .captures_iter(page)
        .map(|capture| capture[1].to_owned())
        .collect::<Vec<_>>();
    let uris = matches.iter().cloned().collect::<BTreeSet<_>>();
    assert_eq!(matches.len(), uris.len());
    uris
}

#[test]
fn generated_search_scopes_trim_ascii_and_unicode_whitespace() {
    let (_directory, registry) = fixture(&[("project", "Project"), ("other", "Other")]);
    for id in ["default", "project", "other"] {
        let root = registry.vault(id).unwrap().root;
        fs::write(root.join("note.md"), "catalogneedle").unwrap();
        fs::write(root.join("unrelated.md"), "unrelated content").unwrap();
    }
    let cases = [
        (
            "",
            vec![
                "coral://vault/default/note.md",
                "coral://vault/project/note.md",
                "coral://vault/other/note.md",
            ],
        ),
        ("default", vec!["coral://vault/default/note.md"]),
        ("project", vec!["coral://vault/project/note.md"]),
        ("other", vec!["coral://vault/other/note.md"]),
    ];
    for padding in [
        "",
        " ",
        "\t",
        "\r\n",
        "\u{b}\u{c}",
        "\u{a0}",
        "\u{2003}",
        "\u{2028}\u{2029}",
        "\u{3000}",
        " \t\u{a0}\u{2003}\r\n",
    ] {
        for (id, expected) in &cases {
            let scope = format!("{padding}{id}{padding}");
            let expected = expected.iter().map(|uri| (*uri).to_owned()).collect();
            let found = registry.search("catalogneedle", &scope, 100, 0).unwrap();
            assert_eq!(result_uris(&found), expected, "scope {scope:?}");
            assert!(found["unavailable_vaults"].as_array().unwrap().is_empty());
            let page = registry
                .search_page(&scope, "catalogneedle", 0, "")
                .unwrap();
            assert_eq!(page_uris(&page), expected, "scope {scope:?}");
            if id.is_empty() {
                assert!(!page.contains(" selected>"), "scope {scope:?}");
            } else {
                assert!(
                    page.contains(&format!(r#"<option value="{id}" selected>"#)),
                    "scope {scope:?}"
                );
            }
        }
    }
}

#[test]
fn generated_global_search_keeps_results_and_escapes_all_unavailable_names() {
    let missing = [
        (
            "missing-a",
            "<b>离线</b> & \"A\"",
            "&lt;b&gt;离线&lt;/b&gt; &amp; &#34;A&#34;",
            "coral://vault/missing-a/",
        ),
        (
            "missing-b",
            "中文 <script>bad</script>",
            "中文 &lt;script&gt;bad&lt;/script&gt;",
            "coral://vault/missing-b/",
        ),
        ("missing-c", "", "missing-c", "coral://vault/missing-c/"),
    ];
    let alerts = Regex::new(r#"<div class="alert" role="alert">([^<]*)</div>"#).unwrap();
    for count in 1..=missing.len() {
        let mut vaults = vec![("readable", "Readable")];
        vaults.extend(missing[..count].iter().map(|(id, name, _, _)| (*id, *name)));
        let (_directory, registry) = fixture(&vaults);
        for id in ["default", "readable"] {
            fs::write(
                registry.vault(id).unwrap().root.join("note.md"),
                "catalogneedle",
            )
            .unwrap();
        }
        for (id, _, _, _) in &missing[..count] {
            fs::remove_dir(registry.vault(id).unwrap().root).unwrap();
        }
        let found = registry.search("catalogneedle", "", 100, 0).unwrap();
        let expected = BTreeSet::from([
            "coral://vault/default/note.md".to_owned(),
            "coral://vault/readable/note.md".to_owned(),
        ]);
        assert_eq!(result_uris(&found), expected, "{count} unavailable vaults");
        assert_eq!(
            found["unavailable_vaults"]
                .as_array()
                .unwrap()
                .iter()
                .map(|uri| uri.as_str().unwrap())
                .collect::<Vec<_>>(),
            missing[..count]
                .iter()
                .map(|(_, _, _, uri)| *uri)
                .collect::<Vec<_>>()
        );
        let page = registry.search_page("", "catalogneedle", 0, "").unwrap();
        assert_eq!(page_uris(&page), expected, "{count} unavailable vaults");
        let warnings = alerts
            .captures_iter(&page)
            .map(|capture| capture[1].to_owned())
            .collect::<Vec<_>>();
        let names = missing[..count]
            .iter()
            .map(|(_, _, escaped, _)| *escaped)
            .collect::<Vec<_>>()
            .join("、");
        assert_eq!(
            warnings,
            [format!("部分知识库暂不可用，未包含在搜索结果中：{names}。")]
        );
        for (id, _, _, _) in &missing[..count] {
            for error in [
                registry.search("catalogneedle", id, 100, 0).unwrap_err(),
                registry
                    .search_page(id, "catalogneedle", 0, "")
                    .unwrap_err(),
            ] {
                assert_eq!(error.status, 404, "{id}");
                assert_eq!(error.message, "知识库暂不可用", "{id}");
            }
        }
    }
}

fn assert_trash_navigation(registry: &Registry, id: &str, available: bool) {
    let page = registry.trash_page(id, "", "").unwrap();
    let anchors = Regex::new(r#"(?s)<a\b[^>]*\bhref="([^"]*)"[^>]*>(.*?)</a>"#).unwrap();
    let links = anchors
        .captures_iter(&page)
        .map(|capture| {
            let href = capture[1].replace("&amp;", "&");
            (
                Url::options()
                    .base_url(Some(&Url::parse("http://coral.test").unwrap()))
                    .parse(&href)
                    .unwrap(),
                capture[2].contains("返回知识库"),
            )
        })
        .collect::<Vec<_>>();
    let back = links.iter().filter(|(_, back)| *back).collect::<Vec<_>>();
    assert_eq!(back.len(), 1, "{id}: available={available}");
    let url = &back[0].0;
    assert_eq!(url.path(), "/");
    if available {
        assert!(
            url.query_pairs()
                .any(|(key, value)| key == "vault" && value == id)
        );
        assert!(
            url.query_pairs()
                .any(|(key, value)| key == "directory" && value.is_empty())
        );
    } else {
        assert_eq!(url.query(), None);
        assert!(
            links.iter().all(|(url, _)| {
                url.path() != "/"
                    || !url
                        .query_pairs()
                        .any(|(key, value)| key == "vault" && value == id)
            }),
            "{id}: stale directory link"
        );
    }
}

#[test]
fn generated_recycled_and_purged_external_vaults_link_to_catalog_and_keep_source_bytes() {
    for id in ["project", "work-notes", "vault_2"] {
        for raw in [
            b"\xef\xbb\xbf---\r\ntitle: Original\r\n---\r\nBody\r\n".as_slice(),
            "中文😀\n\n原始字节\n".as_bytes(),
        ] {
            let (_directory, registry) = fixture(&[(id, "External")]);
            let source = registry.vault(id).unwrap().root.join("source.md");
            let sentinel = registry.vault("default").unwrap().root.join("sentinel.md");
            fs::write(&source, raw).unwrap();
            fs::write(&sentinel, b"default sentinel\r\n").unwrap();
            assert_trash_navigation(&registry, id, true);
            assert_eq!(
                registry.list_trash(id).unwrap()["vaults"]
                    .as_array()
                    .unwrap()
                    .len(),
                0
            );
            let vault = registry.vault(id).unwrap();
            let receipt = registry.delete_vault(id, &json_digest(&vault)).unwrap();
            assert_eq!(registry.vault_state(id).unwrap()["state"], "trash");
            assert_eq!(
                registry.list_trash(id).unwrap()["vaults"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
            for phase in ["recycled", "purged"] {
                if phase == "purged" {
                    registry
                        .restore_vault(id, receipt["version"].as_str().unwrap(), true)
                        .unwrap();
                    assert_eq!(registry.vault_state(id).unwrap()["state"], "removed");
                    assert!(
                        registry.list_trash(id).unwrap()["vaults"]
                            .as_array()
                            .unwrap()
                            .is_empty()
                    );
                }
                assert_trash_navigation(&registry, id, false);
                assert_trash_navigation(&registry, "default", true);
                assert_eq!(fs::read(&source).unwrap(), raw, "{id}: {phase}");
                assert_eq!(
                    fs::read(&sentinel).unwrap(),
                    b"default sentinel\r\n",
                    "{id}: {phase}"
                );
            }
        }
    }
}
