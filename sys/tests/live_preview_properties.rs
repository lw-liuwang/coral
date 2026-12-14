use coral::{content::Metadata, markdown};
use std::ops::Range;

struct TableSource {
    source: String,
    table: Range<usize>,
    cells: Vec<(Range<usize>, String)>,
}

fn append_row(
    source: &mut String,
    values: &[String],
    padding: (&str, &str),
    cells: &mut Vec<(Range<usize>, String)>,
) {
    source.push('|');
    for value in values {
        source.push_str(padding.0);
        let start = source.len();
        source.push_str(value);
        let end = source.len();
        source.push_str(padding.1);
        let range = if value.is_empty() {
            source.len()..source.len()
        } else {
            start..end
        };
        cells.push((range, value.clone()));
        source.push('|');
    }
}

fn table_source(seed: usize, newline: &str, final_newline: bool, split_alias: bool) -> TableSource {
    let columns = 2 + seed % 3;
    let rows = 1 + seed / 3 % 3;
    let padding = [(" ", " "), ("\t", "  "), (" \t", "\t "), ("", "")][seed % 4];
    let mut source = format!(
        "😀 {} [[Before|先前]] \\(p_{seed}\\) 字**（前）**文{newline}{newline}",
        "字".repeat(seed % 7)
    );
    let start = source.len();
    let mut cells = vec![];
    let headings = (0..columns)
        .map(|column| format!("Header {column} 😀"))
        .collect::<Vec<_>>();
    append_row(&mut source, &headings, padding, &mut cells);
    source.push_str(newline);
    source.push('|');
    for _ in 0..columns {
        source.push_str(" --- |");
    }
    source.push_str(newline);
    let atoms = [
        "中文😀 e\u{301}".to_string(),
        "a\\|b".to_string(),
        "字**（强调）**文".to_string(),
        format!("\\(x_{seed}\\)"),
        "[[Target|中文😀]]".to_string(),
        "![[pixel.png|200]]".to_string(),
        "<b>中文</b>".to_string(),
        "[ref][later]".to_string(),
        "` spaced `".to_string(),
        String::new(),
        "\u{a0}留\u{a0}".to_string(),
    ];
    for row in 0..rows {
        let mut values = (0..columns)
            .map(|column| atoms[(seed + row * 7 + column * 5) % atoms.len()].clone())
            .collect::<Vec<_>>();
        if split_alias && row == seed % rows {
            let segments = (0..2 + seed % 3)
                .map(|index| ["a", "中文", "😀", "e\u{301}"][(seed + index) % 4])
                .collect::<Vec<_>>()
                .join("|");
            values[seed / rows % columns] = format!("[[Target-{seed}|{segments}]]");
        }
        append_row(&mut source, &values, padding, &mut cells);
        if row + 1 < rows || final_newline {
            source.push_str(newline);
        }
    }
    let end = source.len();
    if final_newline {
        source.push_str(&format!(
            "{newline}Tail 😀 [[After|后文]] \\(q_{seed}\\){newline}{newline}[later]: https://example.com/{seed}{newline}"
        ));
    }
    TableSource {
        source,
        table: start..end,
        cells,
    }
}

fn utf16_range(source: &str, range: Range<usize>) -> Range<usize> {
    source[..range.start].encode_utf16().count()..source[..range.end].encode_utf16().count()
}

#[test]
fn generated_exact_table_cells_replace_only_the_original_source_token() {
    for seed in 0..96 {
        for newline in ["\n", "\r\n"] {
            for final_newline in [false, true] {
                let case = table_source(seed, newline, final_newline, false);
                let (preview, blocks) = std::panic::catch_unwind(|| {
                    markdown::render_preview(&case.source, &[], None, &Metadata::new())
                })
                .unwrap_or_else(|_| panic!("seed={seed}, source={:?}", case.source));
                let tables = blocks
                    .iter()
                    .filter(|block| block.kind == "table")
                    .collect::<Vec<_>>();
                assert_eq!(tables.len(), 1, "seed={seed}, source={:?}", case.source);
                let table = tables[0];
                let range = utf16_range(&case.source, case.table.clone());
                assert_eq!((table.from, table.to), (range.start, range.end));
                assert!(preview.html.contains(&table.html));
                assert_eq!(table.cells.len(), case.cells.len(), "seed={seed}");
                for (index, (actual, (bytes, value))) in
                    table.cells.iter().zip(&case.cells).enumerate()
                {
                    let expected = utf16_range(&case.source, bytes.clone());
                    assert_eq!(
                        (actual.from, actual.to),
                        (expected.start, expected.end),
                        "seed={seed}, cell={index}, value={value:?}, source={:?}",
                        case.source
                    );
                    let mut units = case.source.encode_utf16().collect::<Vec<_>>();
                    assert_eq!(
                        String::from_utf16(&units[actual.from..actual.to]).unwrap(),
                        *value
                    );
                    let replacement = format!("替换😀{seed}-{index}");
                    units.splice(actual.from..actual.to, replacement.encode_utf16());
                    assert_eq!(
                        String::from_utf16(&units).unwrap(),
                        format!(
                            "{}{replacement}{}",
                            &case.source[..bytes.start],
                            &case.source[bytes.end..]
                        )
                    );
                }
            }
        }
    }
}

#[test]
fn generated_wiki_aliases_split_by_table_cells_keep_the_whole_source_edit_path() {
    for seed in 0..96 {
        for newline in ["\n", "\r\n"] {
            for final_newline in [false, true] {
                let case = table_source(seed, newline, final_newline, true);
                let (preview, blocks) = std::panic::catch_unwind(|| {
                    markdown::render_preview(&case.source, &[], None, &Metadata::new())
                })
                .unwrap_or_else(|_| panic!("seed={seed}, source={:?}", case.source));
                let tables = blocks
                    .iter()
                    .filter(|block| block.kind == "table")
                    .collect::<Vec<_>>();
                assert_eq!(tables.len(), 1, "seed={seed}, source={:?}", case.source);
                let table = tables[0];
                let range = utf16_range(&case.source, case.table.clone());
                assert_eq!((table.from, table.to), (range.start, range.end));
                assert!(
                    table.cells.is_empty(),
                    "seed={seed}, table={table:?}, source={:?}",
                    case.source
                );
                assert!(!table.html.is_empty());
                assert!(preview.html.contains(&table.html));
                let units = case.source.encode_utf16().collect::<Vec<_>>();
                assert_eq!(
                    String::from_utf16(&units[table.from..table.to]).unwrap(),
                    case.source[case.table.clone()]
                );
            }
        }
    }
}
