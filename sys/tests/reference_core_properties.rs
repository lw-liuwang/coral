#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{
    content::{Metadata, digest, encode_uri, parse_markdown, parse_uri, resource_uri, serialize},
    document_ci, mcp,
    vault::{Registry, page_bounds},
};
use serde_json::{Value, json};
use std::fs;

fn path_segment(raw: &[u8]) -> String {
    let alphabet = "aAz09 _-中文😀!()'+%#?*".chars().collect::<Vec<_>>();
    std::iter::once('n')
        .chain(
            raw.iter()
                .map(|byte| alphabet[*byte as usize % alphabet.len()]),
        )
        .collect()
}

#[test]
fn generated_byte_segments_keep_canonical_resource_uris() {
    let mut inputs = vec![
        (
            b"spaces + percent% # fragment".to_vec(),
            "中文😀".as_bytes().to_vec(),
        ),
        (vec![], vec![]),
    ];
    for byte in 0..=u8::MAX {
        for length in [1, 24, 48] {
            inputs.push((vec![byte; length], vec![u8::MAX - byte; length]));
        }
    }
    for (directory, name) in inputs {
        let relative = format!("{}/{}.md", path_segment(&directory), path_segment(&name));
        let uri = resource_uri("default", &relative);
        let (id, parsed) = parse_uri(&uri).unwrap();
        assert_eq!(id, "default");
        assert_eq!(parsed, relative);
        assert!(!uri.contains(['?', '#']), "{uri}");
        assert_eq!(resource_uri(&id, &parsed), uri);
    }
}

#[test]
fn generated_unsafe_resource_segments_fail_document_and_download_boundaries() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let sentinel = vault.root.parent().unwrap().join("sentinel.md");
    fs::write(&sentinel, b"outside bytes must stay private").unwrap();
    let mut prefixes = vec![b"prefix".to_vec(), vec![], vec![0xff; 24]];
    prefixes.extend((0..=u8::MAX).map(|byte| vec![byte]));
    for prefix in prefixes {
        for segment in [
            "..",
            "%2e%2e",
            "%2E%2E",
            ".hidden",
            "%2ehidden",
            "a%2fb",
            "a%2Fb",
            "a%5cb",
            "C%3A",
            "%00",
            "%1f",
            "%7f",
            "",
            "%ZZ",
            "%FF",
            "%C0%80",
        ] {
            let uri = format!(
                "coral://vault/default/{}/{segment}/sentinel.md",
                encode_uri(&path_segment(&prefix))
            );
            assert_eq!(registry.document(&uri).err().unwrap().status, 400, "{uri}");
            assert_eq!(registry.download(&uri).unwrap_err().status, 400, "{uri}");
        }
    }
    assert_eq!(
        fs::read(sentinel).unwrap(),
        b"outside bytes must stay private"
    );
}

#[test]
fn generated_utf16_pages_keep_progress_source_lines_and_versions() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let uri = resource_uri("default", "page.md");
    let mut inputs = vec![
        ("中文😀\n# Heading\n𠮷e\u{301}".to_string(), 0_u8),
        ("\u{feff}---\ntitle: Example\n---\n\n😀".into(), 1),
        (String::new(), 15),
        ("😀".repeat(64), 15),
    ];
    let alphabet = ["a", "中文", "😀", "\r\n", "𠮷", "e\u{301}", "\0", "\t"];
    for seed in 0..128 {
        let raw = (0..seed % 47 + 1)
            .map(|index| alphabet[(seed * 17 + index * 13) % alphabet.len()])
            .collect::<String>();
        assert!(raw.len() <= 256);
        inputs.push((raw, seed as u8));
    }
    for (raw, size) in inputs {
        fs::write(vault.root.join("page.md"), &raw).unwrap();
        let version = registry.document(&uri).unwrap().version;
        let limit = usize::from(size) % 16 + 1;
        let total = raw.encode_utf16().count();
        let mut combined = String::new();
        let mut offset = 0;
        for page_index in 0..=total + 1 {
            assert!(page_index <= total, "pagination did not terminate: {raw:?}");
            let page = registry.read(&uri, offset, limit, None, &version).unwrap();
            let text = page["content"].as_str().unwrap();
            let units = text.encode_utf16().count();
            assert_eq!(page["total_chars"], total);
            assert_eq!(page["offset"], offset);
            assert_eq!(page["version"], version);
            assert_eq!(page["start_line"], combined.matches('\n').count() + 1);
            assert!(units <= limit || limit == 1 && units == 2);
            combined.push_str(text);
            let Some(next) = page["next_offset"].as_u64() else {
                assert!(page["next_offset"].is_null());
                assert_eq!(page["truncated"], false);
                assert_eq!(offset + units, total);
                break;
            };
            let next = usize::try_from(next).unwrap();
            assert!(next > offset && next < total);
            assert_eq!(next, offset + units);
            assert_eq!(page["truncated"], true);
            offset = next;
        }
        assert_eq!(combined, raw);
        assert_eq!(
            fs::read(vault.root.join("page.md")).unwrap(),
            raw.as_bytes()
        );
    }
}

#[test]
fn download_seed_bytes_survive_malformed_metadata_and_invalid_utf8() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let uri = resource_uri("default", "bytes.md");
    for raw in [
        b"---\ninvalid: [\n---\n# Original body".to_vec(),
        b"---\nloop: &loop {self: *loop}\n---\nBody".to_vec(),
        vec![0xff, 0x00, 0xfe, 0xc0, 0x80],
        "\u{feff}---\r\ntitle: 中文\r\n---\r\n😀\r\n"
            .as_bytes()
            .to_vec(),
        (0..=u8::MAX).chain(0..=u8::MAX).collect(),
    ] {
        fs::write(vault.root.join("bytes.md"), &raw).unwrap();
        let (download, metadata) = registry.download(&uri).unwrap();
        assert_eq!(download, raw);
        assert_eq!(metadata["size_bytes"], raw.len());
        match std::str::from_utf8(&raw) {
            Ok(text) => {
                let read = registry.read(&uri, 0, 64000, None, "").unwrap();
                assert_eq!(read["content"], text);
                assert_eq!(read["version"], metadata["version"]);
            }
            Err(_) => assert_eq!(
                registry.read(&uri, 0, 64000, None, "").unwrap_err().status,
                400
            ),
        }
    }
}

fn metadata(value: &str, number: i64) -> Metadata {
    json!({
        "title":"Existing title", "created":"2000-01-02", "custom":value,
        "nested":{"enabled":true,"number":number}, "tags":[value,"中文",null]
    })
    .as_object()
    .unwrap()
    .clone()
}

#[test]
fn generated_body_updates_keep_every_typed_metadata_field_except_updated() {
    if std::env::var_os("PATH").is_none_or(|path| !path.is_empty()) {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "generated_body_updates_keep_every_typed_metadata_field_except_updated",
            ])
            .env("PATH", "")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        return;
    }
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let uri = resource_uri("default", "metadata.md");
    let mut inputs = vec![
        ("2026-12-01".to_string(), "Replacement😀".to_string(), 7),
        ("null".into(), "\n---\nnot frontmatter".into(), -2),
        ("2026-12-01".into(), String::new(), 42),
        ("<&>\nquote: \"😀\"\0".into(), String::new(), -1),
        ("x".repeat(512), String::new(), 42),
    ];
    for byte in 0..=u8::MAX {
        let value = format!("before{}after", char::from(byte));
        let body = format!("replacement {} 中文😀", char::from(u8::MAX - byte));
        inputs.push((value, body, i64::from(byte) - 128));
    }
    for number in [i64::MIN, i64::MAX] {
        inputs.push(("x".repeat(256), "y".repeat(256), number));
    }
    for (value, replacement, number) in inputs {
        assert!(value.len() + replacement.len() <= 512);
        let expected = metadata(&value, number);
        let raw = serialize(&expected, &format!("# Body\n\n{value}")).unwrap();
        let (parsed, _) = parse_markdown(std::str::from_utf8(&raw).unwrap()).unwrap();
        assert_eq!(parsed, expected);
        fs::write(vault.root.join("metadata.md"), raw).unwrap();
        let original = registry.document(&uri).unwrap();
        let body = format!("Updated body\n{replacement}");
        let mut updated = registry.update(&uri, &body, &original.version).unwrap();
        assert_eq!(updated.body.as_ref(), body);
        assert_eq!(updated.relative, original.relative);
        assert_ne!(updated.version, original.version);
        assert!(updated.metadata.remove("updated").is_some());
        assert_eq!(updated.metadata, expected);
        assert!(!vault.root.join(".git").exists());
    }
}

#[test]
fn generated_page_bounds_match_a_wider_integer_oracle() {
    let signed_max = isize::MAX as usize;
    let mut inputs = vec![
        (0, 0, 1),
        (1, signed_max, 100),
        (signed_max, signed_max, 100),
        (signed_max, signed_max - 50, 100),
    ];
    let boundaries = [0, 1, 2, 50, 100, signed_max - 50, signed_max, usize::MAX];
    for total in boundaries {
        for cursor in boundaries {
            for limit in boundaries.into_iter().filter(|limit| *limit > 0) {
                inputs.push((total, cursor, limit));
            }
        }
    }
    let mut state = 0x43_6f_72_61_6c_u64;
    for _ in 0..4096 {
        let mut values = [0; 3];
        for value in &mut values {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            *value = state as usize;
        }
        inputs.push((values[0], values[1], values[2].max(1)));
    }
    for (total, cursor, limit) in inputs {
        let (start, end, next) = page_bounds(total, cursor, limit);
        let expected_start = if cursor > total { total } else { cursor };
        let expected_end = ((cursor as u128 + limit as u128).min(total as u128)) as usize;
        assert_eq!(start, expected_start, "{total}, {cursor}, {limit}");
        assert_eq!(end, expected_end, "{total}, {cursor}, {limit}");
        assert!(start <= end && end <= total && end - start <= limit);
        if end < total {
            assert_eq!(next, Some(end));
            assert!(end > start);
        } else {
            assert_eq!(next, None);
        }
    }
}

#[test]
fn generated_finite_numeric_cursors_keep_public_pages_and_heading_errors() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let raw = "# Start\n\nNeedle\n\n## Selected\n\n😀";
    for name in ["01.md", "02.md", "03.md"] {
        fs::write(vault.root.join(name), raw).unwrap();
    }
    let mut inputs = vec![0.0, 1.0, 100.0, isize::MAX as f64, f64::MAX];
    inputs.extend((0..=255).map(|value| f64::from(value) / 8.0));
    inputs.extend((-1022..=1023).step_by(31).map(|power| 2_f64.powi(power)));
    for cursor in inputs {
        let cursor = cursor.trunc();
        for (tool, field) in [
            ("list_documents", "documents"),
            ("search_documents", "results"),
            ("browse_directory", "entries"),
        ] {
            let mut arguments = json!({"vault_id":"default","cursor":cursor,"limit":1});
            if tool == "search_documents" {
                arguments["query"] = "Needle".into();
            }
            let result = mcp::call(&registry, tool, &arguments);
            assert_ne!(result["isError"], true, "{tool}, {cursor}: {result}");
            let page = &result["structuredContent"];
            assert_eq!(page["total"], 3);
            let entries = page[field].as_array().unwrap();
            if cursor < 3.0 {
                let index = cursor as usize;
                assert_eq!(entries.len(), 1);
                assert_eq!(
                    entries[0]["uri"],
                    resource_uri("default", &format!("0{}.md", index + 1))
                );
                assert_eq!(
                    page["next_cursor"],
                    if index < 2 {
                        json!(index + 1)
                    } else {
                        Value::Null
                    }
                );
            } else {
                assert!(entries.is_empty(), "{tool}, {cursor}: {result}");
                assert!(page["next_cursor"].is_null());
            }
        }
    }
    let result = mcp::call(
        &registry,
        "read_document",
        &json!({"uri":resource_uri("default","01.md"),"heading":"Selected","offset":f64::MAX}),
    );
    assert_eq!(result["isError"], true);
    assert_eq!(result["content"][0]["text"], "offset 超出文档范围");
    for name in ["01.md", "02.md", "03.md"] {
        assert_eq!(fs::read(vault.root.join(name)).unwrap(), raw.as_bytes());
    }
}

fn review(content: &str) -> Value {
    let checks = document_ci::CHECK_NAMES
        .into_iter()
        .map(|name| {
            (
                name.into(),
                json!({"status":"pass","reason":"The fixture defines the expected text and source context."}),
            )
        })
        .collect::<serde_json::Map<_, _>>();
    json!({"content_sha256":digest(content.as_bytes()),"checks":checks})
}

#[test]
fn fixed_writing_rules_keep_the_original_markdown_scope_examples() {
    let cases = [
        ("word ".repeat(24) + "end.", "", ""),
        ("word ".repeat(25) + "end.", "", "STE-6.3"),
        ("word ".repeat(19) + "end.", "procedural", ""),
        ("word ".repeat(20) + "end.", "procedural", "STE-5.1"),
        ("word ".repeat(18) + "`read the source` (retain the original version) 20 ms.", "", ""),
        ("word ".repeat(20) + "end.\u{a0}Read the source.", "", ""),
        ("The file exists. ".repeat(7), "", "STE-6.6"),
        ("Do not wait. You don't need this file.".into(), "", "STE-4.2"),
        ("Read the file; retain its version.".into(), "", "STE-8.1"),
        ("保留条件、数字和术语；不要改变事实。".repeat(30), "", ""),
        ("---\ntitle: Don't; change\n---\n# Don't; change\n\n`don't; change` and \"don't; change\".\n\n```go\n// don't; change\n```\n\n![don't; change](a.png)\n\n[Read](https://example.com/don't;change).".into(), "", ""),
        ("- Don't change the source.".into(), "", "STE-4.2"),
        ("> Don't change the source.".into(), "", "STE-4.2"),
        ("| Action |\n| --- |\n| Don't change the source. |".into(), "", "STE-4.2"),
        ("<!-- ste:mode procedural -->\n\n".to_string() + &"word ".repeat(20) + "end.", "", "STE-5.1"),
        ("NOTE: ".to_string() + &"word ".repeat(20) + "end.", "procedural", ""),
        ("WARNING: ".to_string() + &"word ".repeat(19) + "end.", "", "STE-5.1"),
        ("Text.\n\n```go\nDon't hide this.".into(), "", "INPUT.MARKUP"),
        ("```".into(), "", "INPUT.MARKUP"),
        ("<!-- Don't hide this.".into(), "", "INPUT.MARKUP"),
        ("```html\n<!-- ste:mode procedural -->\n```\n\n".to_string() + &"word ".repeat(20) + "end.", "", ""),
    ];
    for (content, mode, rule) in cases {
        let report = document_ci::check(&content, mode, Some(&review(&content))).unwrap();
        if rule.is_empty() {
            assert_eq!(report["status"], "passed", "{content}: {report}");
            assert_eq!(report["findings"], json!([]));
        } else {
            assert_eq!(report["status"], "failed", "{content}: {report}");
            assert!(
                report["findings"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|finding| finding["rule"] == rule),
                "{content}: {report}"
            );
        }
    }
    let content = "\u{feff}---\r\ntitle: Source\r\n---\r\n\r\n中文。 Don't alter the source.\r\n";
    let report = document_ci::check(content, "", Some(&review(content))).unwrap();
    assert_eq!(report["findings"].as_array().unwrap().len(), 1);
    assert_eq!(report["findings"][0]["line"], 5);
    assert_eq!(report["findings"][0]["column"], 5);
}

#[test]
fn generated_unreviewed_drafts_never_pass_or_point_outside_the_source() {
    let mut contents = [
        "中文。 Don't change the source.",
        "| Action |\n| --- |\n| `code` and **text**. |",
        "- > `code\n  text` and a [link](note.md).",
        "---\ntitle: test\n---\n\n```html\n<!-- literal -->\n```",
        "Read this file.\u{a0}Retain its version.",
        "",
    ]
    .map(String::from)
    .to_vec();
    for byte in 0..=u8::MAX {
        for wrapper in ["", "- ", "> ", "`", "<!-- "] {
            contents.push(format!(
                "{wrapper}中文。 {} Don't;\r\nNext line.\n",
                char::from(byte)
            ));
        }
    }
    contents.push("x".repeat(65536));
    for content in contents {
        assert!(content.len() <= 65536);
        let Ok(report) = document_ci::check(&content, "", None) else {
            continue;
        };
        assert_ne!(report["status"], "passed", "{content:?}");
        let lines = content.split('\n').collect::<Vec<_>>();
        for finding in report["findings"].as_array().unwrap() {
            let line = usize::try_from(finding["line"].as_u64().unwrap()).unwrap();
            let column = usize::try_from(finding["column"].as_u64().unwrap()).unwrap();
            assert!((1..=lines.len()).contains(&line), "{finding}: {content:?}");
            assert!(
                (1..=lines[line - 1].chars().count() + 1).contains(&column),
                "{finding}: {content:?}"
            );
        }
    }
}

fn submit(registry: &Registry, tool: &str, arguments: &Value, saved: bool) -> Value {
    let response = mcp::rpc(registry, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":arguments}})).unwrap();
    let result = &response["result"];
    assert_eq!(result["isError"] == true, !saved, "{response}");
    assert_eq!(result["structuredContent"]["saved"], saved, "{response}");
    result["structuredContent"].clone()
}

#[test]
fn mcp_submissions_recheck_changed_content_versions_and_language_reviews() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let bad = "Don't change the source; retain its version.";
    let content = "Read the source. Retain its version.";
    let mut arguments =
        json!({"vault_id":"default","title":"CI draft","content":bad,"directory":"drafts"});
    assert_eq!(
        submit(&registry, "create_document", &arguments, false)["ci"]["status"],
        "failed"
    );
    assert!(!vault.root.join("drafts").exists());
    arguments["ci_review"] = review(bad);
    submit(&registry, "create_document", &arguments, false);
    arguments["content"] = content.into();
    submit(&registry, "create_document", &arguments, false);
    arguments["ci_review"] = review(content);
    let created = submit(&registry, "create_document", &arguments, true);
    let uri = created["uri"].as_str().unwrap();
    let original = registry.document(uri).unwrap();
    assert!(original.raw.contains(content));
    let mut update =
        json!({"uri":uri,"version":created["version"],"content":"保留原文中的条件和数字。"});
    submit(&registry, "update_document", &update, false);
    assert_eq!(registry.document(uri).unwrap().raw, original.raw);
    update["ci_review"] = review(update["content"].as_str().unwrap());
    submit(&registry, "update_document", &update, true);
    let stale = mcp::call(&registry, "update_document", &update);
    assert_eq!(stale["isError"], true);
    assert!(stale.to_string().contains("已被修改"));
    let current = registry.document(uri).unwrap();
    let mut language =
        json!({"uri":uri,"version":current.version,"language":"en","content":"Read the source."});
    submit(&registry, "create_language_version", &language, false);
    assert_eq!(registry.document(uri).unwrap().raw, current.raw);
    language["ci_review"] = review("Read the source.");
    let translated = submit(&registry, "create_language_version", &language, true);
    let stored = registry
        .document(translated["uri"].as_str().unwrap())
        .unwrap();
    assert!(stored.raw.contains("Read the source."));
    assert!(!stored.raw.contains("ci_review"));
    let guide = mcp::call(&registry, "get_writing_guide", &json!({"topic":"ci"}));
    assert_ne!(guide["isError"], true);
    assert!(!guide.to_string().contains("coral://vault/agent/"));
    assert!(guide.to_string().contains("ci_review"));
}
