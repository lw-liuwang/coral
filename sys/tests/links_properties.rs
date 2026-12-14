use coral::{config::Config, markdown::Links, vault::Registry};
use serde_json::json;
use std::fs;

#[test]
fn generated_link_keys_keep_suffix_alias_ambiguity_and_document_identity() {
    for name in ["note", "中文 空格", "emoji😀"] {
        let temporary = tempfile::tempdir().unwrap();
        let registry = Registry::new(Config {
            data_dir: temporary.path().into(),
            ..Config::default()
        })
        .unwrap();
        let root = registry.vault("default").unwrap().root;
        for folder in ["a/deep", "b", "a/local"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let first = format!("a/deep/{name}.md");
        let second = format!("b/{name}.md");
        let local = "a/local/source.md";
        fs::write(root.join(&first), "---\ntitle: First\n---\n# First\n").unwrap();
        fs::write(root.join(&second), "---\ntitle: Second\n---\n# Second\n").unwrap();
        fs::write(root.join(local), "---\ntitle: Source\n---\n# Source\n").unwrap();
        let mut documents = registry.scan("default").unwrap().documents.clone();
        let first_index = documents.iter().position(|d| d.relative == first).unwrap();
        let source = documents
            .iter()
            .find(|d| d.relative == local)
            .unwrap()
            .clone();
        for aliases in [
            json!([
                name,
                name,
                format!("deep/{name}"),
                format!("a/deep/{name}"),
                "独立别名",
                "独立别名",
                null,
                42
            ]),
            json!([
                42,
                null,
                "独立别名",
                format!("a/deep/{name}"),
                format!("deep/{name}"),
                name,
                name
            ]),
        ] {
            documents[first_index]
                .metadata
                .insert("aliases".into(), aliases);
            for reverse in [false, true] {
                let mut ordered = documents.clone();
                if reverse {
                    ordered.reverse();
                }
                let links = Links::new(&ordered);
                for target in [
                    format!("a/deep/{name}"),
                    format!("deep/{name}"),
                    "独立别名".into(),
                ] {
                    assert_eq!(links.resolve(&target, None, false).unwrap().title, "First");
                }
                assert!(links.resolve(name, None, false).is_none());
                assert_eq!(
                    links
                        .resolve(&format!("../../b/{name}.md"), Some(&source), true)
                        .unwrap()
                        .title,
                    "Second"
                );
                assert_eq!(
                    links
                        .resolve(&format!("../deep/{name}.md"), Some(&source), true)
                        .unwrap()
                        .title,
                    "First"
                );
                assert!(links.resolve("独立别名", Some(&source), true).is_none());
                let mut first_copy = documents[first_index].clone();
                first_copy.title = "First copy".into();
                let mut second_copy = first_copy.clone();
                second_copy.title = "Second copy".into();
                let duplicates = if reverse {
                    vec![second_copy, first_copy]
                } else {
                    vec![first_copy, second_copy]
                };
                let links = Links::new(&duplicates);
                assert!(links.resolve("独立别名", None, false).is_none());
                assert_eq!(
                    links
                        .resolve(&format!("a/deep/{name}"), None, false)
                        .unwrap()
                        .title,
                    if reverse { "Second copy" } else { "First copy" }
                );
            }
        }
        assert_eq!(
            fs::read(root.join(&first)).unwrap(),
            b"---\ntitle: First\n---\n# First\n"
        );
        assert_eq!(
            fs::read(root.join(&second)).unwrap(),
            b"---\ntitle: Second\n---\n# Second\n"
        );
        assert_eq!(
            fs::read(root.join(local)).unwrap(),
            b"---\ntitle: Source\n---\n# Source\n"
        );
    }
}
