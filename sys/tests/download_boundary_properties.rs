use coral::{config::Config, vault::Registry};
use std::fs;

#[test]
fn generated_downloads_reject_unsafe_uri_segments_and_keep_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let registry = Registry::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let vault = registry.vault("default").unwrap();
    let outside = vault.root.parent().unwrap().join("sentinel.md");
    let outside_bytes: &[u8] = b"Outside bytes must stay private.\x00\xff";
    let root_bytes: &[u8] = b"Root bytes must not bypass a path segment.\x00\xfe";
    let note_bytes: &[u8] = b"Download these unparsed bytes.\x00\xff\r\n";
    fs::write(&outside, outside_bytes).unwrap();
    fs::write(vault.root.join("sentinel.md"), root_bytes).unwrap();
    for (prefix, encoded) in [
        ("plain", "plain"),
        ("space name", "space%20name"),
        ("中文", "%E4%B8%AD%E6%96%87"),
        ("😀", "%F0%9F%98%80"),
        ("100% # name", "100%25%20%23%20name"),
        ("é", "%C3%A9"),
        ("e\u{301}", "e%CC%81"),
        ("%2e%2e", "%252e%252e"),
    ] {
        let parent = vault.root.join(prefix);
        fs::create_dir(&parent).unwrap();
        let path = parent.join("sentinel.md");
        fs::write(&path, note_bytes).unwrap();
        let valid_uri = format!("coral://vault/default/{encoded}/sentinel.md");
        let (bytes, metadata) = registry.download(&valid_uri).unwrap();
        assert_eq!(bytes, note_bytes);
        assert_eq!(metadata["uri"], valid_uri);
        assert_eq!(metadata["vault_id"], "default");
        assert_eq!(metadata["filename"], "sentinel.md");
        assert_eq!(metadata["mime_type"], "text/markdown");
        assert_eq!(metadata["size_bytes"], note_bytes.len());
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
        ] {
            let uri = format!("coral://vault/default/{encoded}/{segment}/sentinel.md");
            let error = registry.download(&uri).unwrap_err();
            assert_eq!(error.status, 400, "{uri}: {error}");
            assert_eq!(fs::read(&path).unwrap(), note_bytes, "{uri}");
            assert_eq!(
                fs::read(vault.root.join("sentinel.md")).unwrap(),
                root_bytes,
                "{uri}"
            );
            assert_eq!(fs::read(&outside).unwrap(), outside_bytes, "{uri}");
        }
        assert_eq!(registry.download(&valid_uri).unwrap().0, note_bytes);
    }
}
