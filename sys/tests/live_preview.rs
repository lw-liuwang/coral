use coral::{
    config::Config,
    content::Metadata,
    markdown::{self, LiveBlock},
    vault::Registry,
};
use serde_json::{Value, json};
use std::fs;

fn source_range(source: &str, from: usize, to: usize) -> String {
    let units = source.encode_utf16().collect::<Vec<_>>();
    String::from_utf16(&units[from..to]).unwrap()
}

fn assert_blocks(source: &str, blocks: &[LiveBlock], expected: &[(&str, &str)]) {
    assert_eq!(blocks.len(), expected.len(), "{blocks:?}");
    let mut end = 0;
    for (block, (kind, original)) in blocks.iter().zip(expected) {
        assert!(block.from >= end && block.from < block.to, "{block:?}");
        assert_eq!(block.kind, *kind);
        assert_eq!(
            source_range(source, block.from, block.to).trim_end_matches(['\r', '\n']),
            original.trim_end_matches(['\r', '\n'])
        );
        end = block.to;
    }
}

#[test]
fn complex_blocks_map_original_unicode_text_through_all_preparation_steps() {
    let examples = [
        ("paragraph", "文字**（测试）**加\\(x_i\\)与[[Target|😀]]。"),
        (
            "table",
            "| 中文 😀 | Value |\n| --- | --- |\n| \\(a\\) | [[Target]] |",
        ),
        ("math", "$$\nx_i + 😀\n$$"),
        ("math", "\\[\ny_i + 中文\n\\]"),
        ("math", "```math\nx^2\n```"),
        ("math", "```tex\ny^2\n```"),
        (
            "code",
            "```rust\nlet literal = r\"[[Keep]] \\(keep\\)\";\n```",
        ),
        ("mermaid", "```mermaid\ngraph TD; A-->B;\n```"),
        ("html", "```html\n<script>window.x = 1</script>\n```"),
        ("code", "```html source\n<script>window.x = 2</script>\n```"),
        ("image", "![😀](assets/pixel.png) ![[assets/pixel.png|200]]"),
        ("paragraph", "[Reference][later] with $z^2$"),
        ("html", "<script>[[Unsafe]]</script>"),
    ];
    for newline in ["\n", "\r\n"] {
        for prefix in [
            "Plain intro.",
            "中文 😀 e\u{301} **text**.",
            "[[Other|变化]]",
        ] {
            let expected = examples
                .iter()
                .map(|(kind, source)| (*kind, source.replace('\n', newline)))
                .collect::<Vec<_>>();
            let source = format!(
                "{prefix}{newline}{newline}{}{newline}{newline}[later]: https://example.com/page{newline}",
                expected
                    .iter()
                    .map(|(_, source)| source.as_str())
                    .collect::<Vec<_>>()
                    .join(&format!("{newline}{newline}"))
            );
            let (preview, mut blocks) =
                markdown::render_preview(&source, &[], None, &Metadata::new());
            assert_eq!(
                preview.html,
                markdown::render(&source, &[], None, &Metadata::new()).html
            );
            if prefix.starts_with("[[") {
                assert_eq!(
                    source_range(&source, blocks[0].from, blocks[0].to)
                        .trim_end_matches(['\r', '\n']),
                    prefix
                );
                blocks.remove(0);
            }
            let borrowed = expected
                .iter()
                .map(|(kind, source)| (*kind, source.as_str()))
                .collect::<Vec<_>>();
            assert_blocks(&source, &blocks, &borrowed);
            for block in &blocks {
                assert!(!block.html.is_empty());
                assert!(preview.html.contains(&block.html));
            }
            assert!(preview.html.contains("href=\"https://example.com/page\""));
            assert!(blocks[0].html.contains("<strong>（测试）</strong>"));
            assert!(blocks[0].html.contains("data-tex=\"x_i\""));
            assert!(blocks[8].html.contains("&lt;script&gt;"));
            assert!(!blocks[8].html.contains("<script>"));
        }
    }
}

#[test]
fn block_html_keeps_full_document_heading_reference_and_caption_context() {
    let metadata = Metadata::from_iter([("coral_language".into(), "en".into())]);
    let source = "# Same ![i](pixel.png)\n\n# Same ![i](pixel.png)\n\n| Link |\n| --- |\n| [late][target] |\n\nFigure 1: $x$\n\nNarrative $y$.\n\n[target]: https://example.com/late\n";
    let (preview, blocks) = markdown::render_preview(source, &[], None, &metadata);
    assert_eq!(
        preview.html,
        markdown::render(source, &[], None, &metadata).html
    );
    assert!(blocks[0].html.starts_with("<h1 id=\"same-i\">"));
    assert!(blocks[1].html.starts_with("<h1 id=\"same-i-1\">"));
    assert!(blocks[2].html.contains("href=\"https://example.com/late\""));
    assert!(blocks[3].html.starts_with("<p>Figure 1:"));
    assert!(
        blocks[4]
            .html
            .starts_with("<p class=\"paragraph-indent\">Narrative")
    );
    assert_eq!(preview.headings[1].id, "same-i-1");
}

#[test]
fn cjk_only_emphasis_and_raw_inline_html_keep_the_reading_renderer_policy() {
    let examples = [
        ("**参考答案：**不能", "<strong>参考答案：</strong>不能"),
        ("前文**（中文）**后文", "前文<strong>（中文）</strong>后文"),
        (
            "# **参考答案：**不能",
            "<strong>参考答案：</strong>不能</h1>",
        ),
        ("Text <b>unsafe</b>", "Text &lt;b&gt;unsafe&lt;/b&gt;"),
    ];
    for (source, expected_html) in examples {
        let source = format!("😀 intro\n\n{source}\n");
        let (preview, blocks) = markdown::render_preview(&source, &[], None, &Metadata::new());
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].kind, "paragraph");
        assert_eq!(
            source_range(&source, blocks[0].from, blocks[0].to),
            source["😀 intro\n\n".len()..]
        );
        assert!(blocks[0].html.contains(expected_html), "{}", blocks[0].html);
        assert_eq!(
            preview.html,
            markdown::render(&source, &[], None, &Metadata::new()).html
        );
    }
}

#[test]
fn table_cells_map_parser_ranges_with_escaped_pipes_and_prepared_text() {
    let source = "😀 prefix\n\n| Name | Math 😀 |\n| --- | --- |\n| a\\|b | 文字**（强调）**与\\(x\\) |\n| [[Target|中文]] | ![image](pixel.png) |\n";
    let (preview, blocks) = markdown::render_preview(source, &[], None, &Metadata::new());
    assert_eq!(blocks.len(), 1);
    let table = &blocks[0];
    assert_eq!(table.kind, "table");
    let cells = table
        .cells
        .iter()
        .map(|cell| {
            assert!(cell.from >= table.from && cell.to <= table.to);
            source_range(source, cell.from, cell.to)
        })
        .collect::<Vec<_>>();
    assert_eq!(
        cells,
        [
            "Name",
            "Math 😀",
            "a\\|b",
            "文字**（强调）**与\\(x\\)",
            "[[Target|中文]]",
            "![image](pixel.png)"
        ]
    );
    assert_eq!(table.html.matches("<th>").count(), 2);
    assert_eq!(table.html.matches("<td>").count(), 4);
    assert!(preview.html.contains(&table.html));
}

#[test]
fn generated_empty_and_uneven_table_rows_keep_monotonic_original_cell_ranges() {
    let rows = [
        ("| |", None),
        ("|  |   |", Some(["", ""])),
        ("| 😀 |", None),
        ("| a\\|b | extra | ignored |", Some(["a\\|b", "extra"])),
        (
            "| [[Target|中文😀]] | \\(x_i\\) |",
            Some(["[[Target|中文😀]]", "\\(x_i\\)"]),
        ),
        (
            "| 文字**（强调）** | ![[pixel.png|200]] |",
            Some(["文字**（强调）**", "![[pixel.png|200]]"]),
        ),
        ("| [ref][later] | $😀$ |", Some(["[ref][later]", "$😀$"])),
        ("| \t padded \t | \t \t |", Some(["padded", ""])),
        (
            "| \u{a0}留\u{a0} | ` spaced ` |",
            Some(["\u{a0}留\u{a0}", "` spaced `"]),
        ),
    ];
    for newline in ["\n", "\r\n"] {
        for prefix in ["", "😀 中文 e\u{301}\n\n", "文字**（先前）**与\\(a\\)\n\n"] {
            for (row, expected) in rows {
                let table =
                    format!("| Name 😀 | 中文 |{newline}| --- | --- |{newline}{row}{newline}");
                let source = format!(
                    "{}{table}{newline}![tail](pixel.png){newline}{newline}[later]: https://example.com{newline}",
                    prefix.replace('\n', newline)
                );
                let (preview, blocks) =
                    markdown::render_preview(&source, &[], None, &Metadata::new());
                assert_eq!(
                    preview.html,
                    markdown::render(&source, &[], None, &Metadata::new()).html
                );
                let mut block_end = 0;
                for block in &blocks {
                    assert!(
                        block.from >= block_end && block.from < block.to,
                        "{block:?}: {source}"
                    );
                    assert!(preview.html.contains(&block.html));
                    assert!(!source_range(&source, block.from, block.to).is_empty());
                    block_end = block.to;
                }
                let block = blocks.iter().find(|block| block.kind == "table").unwrap();
                assert_eq!(source_range(&source, block.from, block.to), table);
                let Some(expected) = expected else {
                    assert!(block.cells.is_empty());
                    continue;
                };
                let mut cell_end = block.from;
                let cells = block
                    .cells
                    .iter()
                    .map(|cell| {
                        assert!(
                            cell.from >= cell_end && cell.from <= cell.to && cell.to <= block.to,
                            "{cell:?}: {source}"
                        );
                        cell_end = cell.to;
                        source_range(&source, cell.from, cell.to)
                    })
                    .collect::<Vec<_>>();
                assert_eq!(
                    cells,
                    ["Name 😀", "中文", expected[0], expected[1]],
                    "{source}"
                );
            }
        }
    }
}

#[test]
fn an_explicit_empty_table_cell_range_is_a_valid_insertion_point() {
    let source = "| First | Second |\n| --- | --- |\n| Present |  |\n";
    let (_, blocks) = markdown::render_preview(source, &[], None, &Metadata::new());
    let cell = blocks[0].cells.last().unwrap();
    assert_eq!(cell.from, cell.to);
    let mut units = source.encode_utf16().collect::<Vec<_>>();
    units.splice(cell.from..cell.to, "Filled".encode_utf16());
    let updated = String::from_utf16(&units).unwrap();
    assert_eq!(
        updated,
        "| First | Second |\n| --- | --- |\n| Present |  Filled|\n"
    );
    let html = markdown::render(&updated, &[], None, &Metadata::new()).html;
    assert!(html.contains("<td>Present</td><td>Filled</td>"), "{html}");
}

#[test]
fn inferred_missing_table_cells_keep_the_whole_table_edit_path() {
    for ending in ["", "\n", "\r\n"] {
        for row in ["| Present |", "| Present", "Present"] {
            let source = format!("| First | Second |\n| --- | --- |\n{row}{ending}");
            let (preview, blocks) = markdown::render_preview(&source, &[], None, &Metadata::new());
            assert_eq!(blocks.len(), 1);
            let table = &blocks[0];
            assert_eq!(table.kind, "table");
            assert_eq!(source_range(&source, table.from, table.to), source);
            assert!(table.cells.is_empty(), "{table:?}");
            assert_eq!(
                preview.html,
                markdown::render(&source, &[], None, &Metadata::new()).html
            );
        }
    }
}

#[test]
fn table_cells_that_split_one_preparation_edit_keep_a_whole_block_edit_path() {
    let source = "| First | Second |\n| --- | --- |\n| [[Target|a|b]] | tail |\n";
    let (preview, blocks) = markdown::render_preview(source, &[], None, &Metadata::new());
    assert_eq!(blocks.len(), 1);
    let table = &blocks[0];
    assert_eq!(table.kind, "table");
    assert_eq!(source_range(source, table.from, table.to), source);
    assert!(table.cells.is_empty());
    assert_eq!(
        preview.html,
        markdown::render(source, &[], None, &Metadata::new()).html
    );
}

#[test]
fn incomplete_blocks_and_unknown_syntax_keep_exact_source_ranges() {
    for source in [
        "😀\n\n```mermaid\ngraph TD; A-->B;",
        "中文\n\n$$\nx_i\n",
        "Plain\n\n    indented 😀 code\n",
        "[[Target]]\n\n![x](pixel.png)\n\n\\[\nunclosed math",
        "> Quoted $x$\n> ![i](pixel.png)\n",
        "- [ ] Task with $x$\n- ![[pixel.png]]\n",
    ] {
        let (preview, blocks) = markdown::render_preview(source, &[], None, &Metadata::new());
        assert_eq!(
            preview.html,
            markdown::render(source, &[], None, &Metadata::new()).html
        );
        let mut end = 0;
        for block in blocks {
            assert!(block.from >= end && block.from < block.to);
            assert!(!source_range(source, block.from, block.to).is_empty());
            assert!(preview.html.contains(&block.html));
            end = block.to;
        }
    }
    for source in [
        "",
        "# Plain\n\nNormal **bold** text.\n\n- simple list",
        "[definition]: https://example.com",
    ] {
        let (_, blocks) = markdown::render_preview(source, &[], None, &Metadata::new());
        assert!(blocks.is_empty(), "{blocks:?}");
    }
}

async fn request_preview(app: &std::sync::Arc<coral::web::App>, fields: Value) -> Value {
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use hyper::service::Service;
    use hyper_util::service::TowerToHyperService;
    let response = TowerToHyperService::new(app.clone().router())
        .call(
            Request::post("/api/preview")
                .header("Content-Type", "application/json")
                .body(Body::from(fields.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

#[tokio::test]
async fn preview_api_maps_original_frontmatter_bom_and_context_without_writes() {
    let directory = tempfile::tempdir().unwrap();
    let config = Config {
        data_dir: directory.path().into(),
        ..Config::default()
    };
    let registry = Registry::new(config.clone()).unwrap();
    let vault = registry.vault("default").unwrap();
    fs::create_dir_all(vault.root.join("docs/assets")).unwrap();
    let current_bytes = "---\ncoral_language: en\n---\n# Current\n";
    fs::write(vault.root.join("docs/current.md"), current_bytes).unwrap();
    fs::write(vault.root.join("docs/target.md"), "# Target\n").unwrap();
    fs::write(vault.root.join("docs/assets/pixel.png"), [1, 2, 3]).unwrap();
    let app = coral::web::App::new(config).unwrap();
    let paragraph = "😀 文字**（测试）** ![i](assets/pixel.png) [[target]] \\(x\\)";
    let table = "| 中文 | 😀 |\r\n| --- | --- |\r\n| a | b |";
    for prefix in [
        "",
        "\u{feff}",
        "\u{feff}---\r\ntitle: 😀\r\ncustom: keep\r\n---\r\n",
    ] {
        let source = format!("{prefix}{paragraph}\r\n\r\n{table}\r\n");
        for context_key in ["uri", "context_uri"] {
            let mut fields = json!({"vault":"default","markdown":source});
            fields[context_key] = "coral://vault/default/docs/current.md".into();
            let response = request_preview(&app, fields).await;
            let blocks = response["live_blocks"].as_array().unwrap();
            assert_eq!(blocks.len(), 2);
            assert_eq!(blocks[0]["from"], prefix.encode_utf16().count());
            for (block, expected) in blocks.iter().zip([paragraph, table]) {
                assert_eq!(
                    source_range(
                        &source,
                        block["from"].as_u64().unwrap() as usize,
                        block["to"].as_u64().unwrap() as usize
                    )
                    .trim_end_matches(['\r', '\n']),
                    expected
                );
                assert!(
                    response["html"]
                        .as_str()
                        .unwrap()
                        .contains(block["html"].as_str().unwrap())
                );
            }
            let html = blocks[0]["html"].as_str().unwrap();
            assert!(
                html.contains(
                    "/asset?uri=coral%3A%2F%2Fvault%2Fdefault%2Fdocs%2Fassets%2Fpixel.png"
                ),
                "{html}"
            );
            assert!(
                html.contains("/document?uri=coral%3A%2F%2Fvault%2Fdefault%2Fdocs%2Ftarget.md"),
                "{html}"
            );
            let cells = blocks[1]["cells"]
                .as_array()
                .unwrap()
                .iter()
                .map(|cell| {
                    source_range(
                        &source,
                        cell["from"].as_u64().unwrap() as usize,
                        cell["to"].as_u64().unwrap() as usize,
                    )
                    .trim()
                    .to_string()
                })
                .collect::<Vec<_>>();
            assert_eq!(cells, ["中文", "😀", "a", "b"]);
        }
    }
    assert_eq!(
        fs::read_to_string(vault.root.join("docs/current.md")).unwrap(),
        current_bytes
    );
    assert!(!directory.path().join(".coral/write.lock").exists());
}
