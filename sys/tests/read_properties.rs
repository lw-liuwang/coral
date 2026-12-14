#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::content::resource_uri;
use std::fs;

#[test]
fn generated_downloads_keep_every_byte_and_text_reads_reject_invalid_utf8() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let relative = "中文 # 100%.md";
    let uri = resource_uri("default", relative);
    let mut inputs = vec![
        Vec::new(),
        b"---\ninvalid: [\n---\nOriginal body".to_vec(),
        b"---\nloop: &loop {self: *loop}\n---\nOriginal body".to_vec(),
        "\u{feff}---\r\ntitle: 中文\r\n---\r\n😀\r\n"
            .as_bytes()
            .to_vec(),
        vec![0xc0, 0x80],
        vec![0xed, 0xa0, 0x80],
        vec![0xf4, 0x90, 0x80, 0x80],
        vec![0xf0, 0x9f, 0x98],
    ];
    for byte in 0..=u8::MAX {
        inputs.push(vec![byte]);
        let mut raw = b"\xef\xbb\xbf---\r\ntitle: Keep\r\n---\r\nPrefix ".to_vec();
        raw.push(byte);
        raw.extend_from_slice(b" suffix\r\n");
        inputs.push(raw);
    }
    for (index, raw) in inputs.into_iter().enumerate() {
        fs::write(vault.root.join(relative), &raw).unwrap();
        let (bytes, metadata) = registry.download(&uri).unwrap();
        assert_eq!(bytes, raw, "case {index}");
        assert_eq!(metadata["size_bytes"], raw.len(), "case {index}");
        assert_eq!(metadata["uri"], uri, "case {index}");
        assert_eq!(metadata["filename"], relative, "case {index}");
        let read = registry.read(&uri, 0, 64000, None, "");
        match std::str::from_utf8(&raw) {
            Ok(expected) => {
                let read = read.unwrap();
                assert_eq!(read["content"], expected, "case {index}");
                assert_eq!(read["version"], metadata["version"], "case {index}");
            }
            Err(_) => {
                assert_eq!(read.unwrap_err().status, 400, "case {index}");
                assert_eq!(
                    registry.document(&uri).err().unwrap().status,
                    400,
                    "case {index}"
                );
            }
        }
        assert_eq!(
            fs::read(vault.root.join(relative)).unwrap(),
            raw,
            "case {index}"
        );
    }
}

#[test]
fn generated_sequential_utf16_pages_keep_fixed_content_and_read_metadata() {
    let (_directory, registry) = fixture();
    let vault = registry.vault("default").unwrap();
    let uri = resource_uri("default", "pages.md");
    let cases = [
        ("", 0, 1, 1, vec![(0, "", None, 1)]),
        (
            "A\n😀中\r\nB",
            8,
            1,
            3,
            vec![
                (0, "A", Some(1), 1),
                (1, "\n", Some(2), 1),
                (2, "😀", Some(4), 2),
                (4, "中", Some(5), 2),
                (5, "\r", Some(6), 2),
                (6, "\n", Some(7), 2),
                (7, "B", None, 3),
            ],
        ),
        (
            "A\n😀中\r\nB",
            8,
            2,
            3,
            vec![
                (0, "A\n", Some(2), 1),
                (2, "😀", Some(4), 2),
                (4, "中\r", Some(6), 2),
                (6, "\nB", None, 2),
            ],
        ),
        (
            "A\n😀中\r\nB",
            8,
            3,
            3,
            vec![
                (0, "A\n", Some(2), 1),
                (2, "😀中", Some(5), 2),
                (5, "\r\nB", None, 2),
            ],
        ),
        (
            "𠮷e\u{301}\n中",
            6,
            1,
            2,
            vec![
                (0, "𠮷", Some(2), 1),
                (2, "e", Some(3), 1),
                (3, "\u{301}", Some(4), 1),
                (4, "\n", Some(5), 1),
                (5, "中", None, 2),
            ],
        ),
        ("😀", 2, 1, 1, vec![(0, "😀", None, 1)]),
    ];
    for (index, (raw, total, limit, final_line, pages)) in cases.into_iter().enumerate() {
        fs::write(vault.root.join("pages.md"), raw).unwrap();
        let version = registry.document(&uri).unwrap().version;
        let mut next = Some(0);
        let mut combined = String::new();
        for (offset, content, expected_next, line) in pages {
            assert_eq!(next, Some(offset), "case {index}");
            let page = registry.read(&uri, offset, limit, None, &version).unwrap();
            assert_eq!(page["content"], content, "case {index}");
            assert_eq!(page["offset"], offset, "case {index}");
            assert_eq!(
                page["next_offset"],
                serde_json::json!(expected_next),
                "case {index}"
            );
            assert_eq!(page["total_chars"], total, "case {index}");
            assert_eq!(page["start_line"], line, "case {index}");
            assert_eq!(page["version"], version, "case {index}");
            assert_eq!(page["truncated"], expected_next.is_some(), "case {index}");
            combined.push_str(page["content"].as_str().unwrap());
            next = page["next_offset"].as_u64().map(|offset| offset as usize);
        }
        assert_eq!(next, None, "case {index}");
        assert_eq!(combined, raw, "case {index}");
        let exhausted = registry.read(&uri, total, limit, None, &version).unwrap();
        assert_eq!(exhausted["content"], "", "case {index}");
        assert_eq!(exhausted["offset"], total, "case {index}");
        assert_eq!(
            exhausted["next_offset"],
            serde_json::Value::Null,
            "case {index}"
        );
        assert_eq!(exhausted["total_chars"], total, "case {index}");
        assert_eq!(exhausted["start_line"], final_line, "case {index}");
        assert_eq!(exhausted["version"], version, "case {index}");
        assert_eq!(exhausted["truncated"], false, "case {index}");
        assert_eq!(
            registry
                .read(&uri, total + 1, limit, None, "")
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(
            registry
                .read(&uri, 0, limit, None, "stale")
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(
            fs::read(vault.root.join("pages.md")).unwrap(),
            raw.as_bytes()
        );
    }
}
