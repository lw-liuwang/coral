use coral::{config::Config, vault::Registry};
use std::{collections::HashSet, fs};

#[test]
fn generated_folder_trees_keep_order_selection_ancestors_and_source_bytes() {
    let mut chain = vec![String::new()];
    for _ in 0..32 {
        let path = if chain.len() == 1 {
            "d".into()
        } else {
            format!("{}/d", chain.last().unwrap())
        };
        chain.push(path);
    }
    let shapes = [
        vec![String::new()],
        ["", "1", "2", "10"].map(String::from).to_vec(),
        ["", "1", "1/2", "1/2/3", "1/10", "10", "a&' #+%中文"]
            .map(String::from)
            .to_vec(),
        chain,
    ];
    let links = regex::Regex::new(
        r#"<a href="([^"]*)" aria-label="([^"]*)" title="([^"]*)"([^>]*)><i[^>]*></i><span>([^<]*)</span></a>"#,
    )
    .unwrap();
    let tags = regex::Regex::new(r"<(/?)(nav|ul|li|details|summary|a|i|span)\b[^>]*>").unwrap();
    for paths in shapes {
        for reverse in [false, true] {
            let temporary = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: temporary.path().into(),
                ..Config::default()
            })
            .unwrap();
            let root = registry.vault("default").unwrap().root;
            let mut creation = paths.iter().collect::<Vec<_>>();
            if reverse {
                creation.reverse();
            }
            for path in creation {
                fs::create_dir_all(root.join(path)).unwrap();
            }
            let source = "# Untouched\r\n\r\nTree read must not write.\r\n";
            fs::write(root.join("note.md"), source).unwrap();
            for selected in &paths {
                let html = registry.folder_tree("default", selected).unwrap();
                let rendered = links.captures_iter(&html).collect::<Vec<_>>();
                assert_eq!(rendered.len(), paths.len());
                let mut unique = HashSet::new();
                for (link, path) in rendered.iter().zip(&paths) {
                    let query = link[1].strip_prefix("/?").unwrap().replace("&amp;", "&");
                    let fields = url::form_urlencoded::parse(query.as_bytes()).collect::<Vec<_>>();
                    assert_eq!(fields.len(), 2);
                    assert_eq!(fields[0], ("directory".into(), path.as_str().into()));
                    assert_eq!(fields[1], ("vault".into(), "default".into()));
                    assert!(unique.insert(path));
                    let accessible = match path.as_str() {
                        "" => "根目录",
                        "a&' #+%中文" => "a&amp;&#39; #+%中文",
                        path => path,
                    };
                    let label = if path.is_empty() {
                        "根目录"
                    } else if path.contains('/') {
                        path.rsplit('/').next().unwrap()
                    } else {
                        accessible
                    };
                    assert_eq!(&link[2], format!("打开文件夹：{accessible}"));
                    assert_eq!(&link[3], accessible);
                    assert_eq!(&link[5], label);
                    assert_eq!(link[4].contains("aria-current=\"page\""), path == selected);
                }
                let mut stack = Vec::new();
                let mut index = 0;
                let mut branches = 0;
                for tag in tags.captures_iter(&html) {
                    let name = tag.get(2).unwrap().as_str();
                    if &tag[1] == "/" {
                        assert_eq!(stack.pop(), Some(name));
                        continue;
                    }
                    if name == "details" {
                        let path = &paths[index];
                        assert!(
                            paths
                                .iter()
                                .any(|child| child.starts_with(&format!("{path}/")))
                        );
                        let open = path == selected || selected.starts_with(&format!("{path}/"));
                        assert_eq!(tag[0].contains(" open"), open);
                        branches += 1;
                    }
                    if name == "a" {
                        let path = &paths[index];
                        let depth = stack.iter().filter(|name| **name == "li").count();
                        assert_eq!(
                            depth,
                            if path.is_empty() {
                                0
                            } else {
                                path.split('/').count()
                            }
                        );
                        index += 1;
                    }
                    stack.push(name);
                }
                assert!(stack.is_empty());
                assert_eq!(index, paths.len());
                assert_eq!(
                    branches,
                    paths
                        .iter()
                        .filter(|path| !path.is_empty()
                            && paths
                                .iter()
                                .any(|child| child.starts_with(&format!("{path}/"))))
                        .count()
                );
                assert_eq!(html.matches("aria-current=\"page\"").count(), 1);
                assert_eq!(fs::read(root.join("note.md")).unwrap(), source.as_bytes());
            }
        }
    }
}
