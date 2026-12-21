#[path = "support/registry.rs"]
mod registry_fixture;
use registry_fixture::fixture;

use coral::{
    config::Config, content::*, document_ci, forms::writing_surface, markdown, mcp, vault::*,
    web::App,
};
use serde_json::{Value, json};
use std::fs;

#[test]
fn configuration_rejects_scalar_and_sequence_roots_without_panicking() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.yaml");
    for raw in ["42", "false", "null", "- item", "server: []"] {
        fs::write(&path, raw).unwrap();
        assert!(Config::load(Some(path.clone())).is_err(), "{raw}");
    }
}

#[test]
fn writing_surface_stays_in_one_live_mode_without_mode_switch_controls() {
    let surface = writing_surface("# Note\n", "正文");
    assert!(surface.contains("data-mode=\"live\""));
    for marker in [
        "data-editor-mode",
        "writing-modes",
        "data-mode=\"write\"",
        "data-mode=\"source\"",
        "data-mode=\"split\"",
        "data-mode=\"preview\"",
    ] {
        assert!(!surface.contains(marker), "{marker}");
    }
}

#[test]
fn directory_versions_include_large_attachments_and_detect_byte_changes() {
    let (_directory, r) = fixture();
    let vault = r.vault("default").unwrap();
    fs::create_dir(vault.root.join("assets")).unwrap();
    let path = vault.root.join("assets/large.bin");
    let mut bytes = vec![7; MAX_FILE_BYTES + 1];
    fs::write(&path, &bytes).unwrap();
    let before = snapshot(&vault.root, "assets").unwrap();
    assert_eq!(before.1, 1);
    bytes[MAX_FILE_BYTES] = 8;
    fs::write(&path, bytes).unwrap();
    assert_ne!(snapshot(&vault.root, "assets").unwrap().0, before.0);
}

#[cfg(unix)]
#[test]
fn saving_preserves_existing_file_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let (_directory, r) = fixture();
    let d = r
        .create("default", "Shared", "Before.", Metadata::new(), "", "")
        .unwrap();
    let path = r.vault("default").unwrap().root.join(&d.relative);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    r.update(&d.uri, "After.", &d.version).unwrap();
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o640
    );
}

#[test]
fn markdown_keeps_cjk_emphasis_and_math_outside_code_and_raw_html() {
    for word in ["中文", "内容（测试）", "a<b", "😀"] {
        let raw = format!(
            "文字**{word}**。\n\n\\(x_i\\)\n\n`\\(code\\) **code**`\n\n<script>unsafe</script>"
        );
        let rendered = markdown::render(&raw, &[], None, &Metadata::new());
        assert!(rendered.html.contains("<strong>"), "{}", rendered.html);
        assert!(rendered.html.contains("data-tex=\"x_i\""));
        assert!(rendered.html.contains("<code>\\(code\\) **code**</code>"));
        assert!(!rendered.html.contains("<script>"));
    }
}

#[test]
fn generated_pagination_keeps_bounds_and_always_makes_progress() {
    for total in [0, 1, 17, 1000, usize::MAX] {
        for cursor in [0, 1, 16, 999, usize::MAX] {
            for limit in [1, 20, 100, usize::MAX] {
                let (start, end, next) = page_bounds(total, cursor, limit);
                assert!(start <= end && end <= total && end - start <= limit);
                assert_eq!(next.is_some(), end < total);
                if let Some(next) = next {
                    assert!(next > start);
                }
                if cursor >= total {
                    assert_eq!((start, end, next), (total, total, None));
                }
            }
        }
    }
}

#[test]
fn generated_document_pages_reassemble_original_utf8_bytes() {
    let (_directory, r) = fixture();
    let vault = r.vault("default").unwrap();
    let cases = std::env::var("CORAL_PROPERTY_CASES")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(100);
    let alphabet = ["a", "中文", "😀", "\r\n", "é", "\t", "#", "e\u{301}"];
    let uri = resource_uri("default", "generated.md");
    for seed in 0..cases {
        let raw = (0..seed % 47 + 1)
            .map(|i| alphabet[(seed.wrapping_mul(17) + i * 13) % alphabet.len()])
            .collect::<String>();
        fs::write(vault.root.join("generated.md"), &raw).unwrap();
        let mut offset = 0;
        let mut actual = String::new();
        loop {
            let page = r.read(&uri, offset, seed % 11 + 1, None, "").unwrap();
            actual.push_str(page["content"].as_str().unwrap());
            let Some(next) = page["next_offset"].as_u64() else {
                break;
            };
            assert!(next as usize > offset, "seed {seed}");
            offset = next as usize;
        }
        assert_eq!(actual.as_bytes(), raw.as_bytes(), "seed {seed}");
    }
}

#[test]
fn search_and_scan_refresh_after_same_size_external_replacement() {
    let (_directory, r) = fixture();
    let d = r
        .create(
            "default",
            "Cached",
            "Alpha source.",
            Metadata::new(),
            "",
            "",
        )
        .unwrap();
    assert_eq!(r.search("Alpha", "default", 20, 0).unwrap()["total"], 1);
    let vault = r.vault("default").unwrap();
    let path = vault.root.join(&d.relative);
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let replacement = vault.root.join("replacement.tmp");
    fs::write(&replacement, d.raw.replace("Alpha", "Bravo")).unwrap();
    fs::File::options()
        .write(true)
        .open(&replacement)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
    fs::remove_file(&path).unwrap();
    fs::rename(replacement, &path).unwrap();
    assert_eq!(r.search("Alpha", "default", 20, 0).unwrap()["total"], 0);
    assert_eq!(r.search("Bravo", "default", 20, 0).unwrap()["total"], 1);
    assert_ne!(r.document(&d.uri).unwrap().version, d.version);
}
fn review(content: &str) -> Value {
    let checks=document_ci::CHECK_NAMES.into_iter().map(|name|(name.into(),json!({"status":"pass","reason":"The synthetic fixture defines the source, action, and expected text."}))).collect::<serde_json::Map<_,_>>();
    json!({"content_sha256":digest(content.as_bytes()),"checks":checks})
}
#[test]
fn document_reads_preserve_bytes_and_utf16_pagination() {
    let (_directory, r) = fixture();
    let vault = r.vault("default").unwrap();
    let raw = "\u{feff}---\r\ntitle: 容量 # 100%\r\n---\r\n# Note\r\n\r\n😀中文内容\r\n";
    fs::write(vault.root.join("中文 # 100%.md"), raw).unwrap();
    let uri = resource_uri("default", "中文 # 100%.md");
    let mut content = String::new();
    let mut offset = 0;
    loop {
        let value = r.read(&uri, offset, 1, None, "").unwrap();
        content.push_str(value["content"].as_str().unwrap());
        if value["next_offset"].is_null() {
            break;
        }
        offset = value["next_offset"].as_u64().unwrap() as usize;
    }
    assert_eq!(content, raw);
    assert_eq!(r.download(&uri).unwrap().0, raw.as_bytes());
    for uri in [
        "coral://vault/default/../secret.md",
        "coral://vault/default/%2e%2e/secret.md",
        "coral://vault/default/a%2fb.md",
        "coral://vault/default/C%3A/file.md",
    ] {
        assert!(r.document(uri).is_err());
    }
}
#[test]
fn updates_keep_metadata_backups_and_reject_stale_versions() {
    let (_directory, r) = fixture();
    let mut meta = Metadata::new();
    meta.insert("owner".into(), "writer".into());
    let d = r
        .create("default", "Original", "Old text.", meta, "", "")
        .unwrap();
    let updated = r.update(&d.uri, "New text.", &d.version).unwrap();
    assert_eq!(updated.metadata["owner"], "writer");
    assert_eq!(updated.body.as_ref(), "New text.");
    assert!(r.update(&d.uri, "Stale.", &d.version).is_err());
    let vault = r.vault("default").unwrap();
    assert!(
        fs::read_dir(vault.root.join(".coral-backups"))
            .unwrap()
            .any(
                |entry| fs::read_to_string(entry.unwrap().path().join("Original.md"))
                    .ok()
                    .is_some_and(|raw| raw == d.raw.as_ref())
            )
    );
}
#[test]
fn saving_notes_does_not_create_or_change_git_history() {
    for existing_repository in [false, true] {
        let (_directory, r) = fixture();
        let vault = r.vault("default").unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .args([
                    "-c",
                    "user.name=Coral test",
                    "-c",
                    "user.email=coral-test@local",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .current_dir(&vault.root)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "git {args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        };
        let before = existing_repository.then(|| {
            fs::write(vault.root.join("user.md"), "Committed user text.").unwrap();
            git(&["init", "-q"]);
            git(&["add", "--", "user.md"]);
            git(&["commit", "-q", "-m", "Initial fixture"]);
            fs::write(vault.root.join("user.md"), "User staged text.").unwrap();
            git(&["add", "--", "user.md"]);
            (
                git(&["rev-parse", "HEAD"]),
                fs::read(vault.root.join(".git/index")).unwrap(),
            )
        });
        let assert_git_unchanged = |operation: &str| {
            if let Some((head, index)) = &before {
                assert_eq!(
                    &git(&["rev-parse", "HEAD"]),
                    head,
                    "{operation} changed HEAD"
                );
                assert_eq!(
                    &fs::read(vault.root.join(".git/index")).unwrap(),
                    index,
                    "{operation} changed the Git index"
                );
            } else {
                assert!(
                    !vault.root.join(".git").exists(),
                    "{operation} created a Git repository"
                );
            }
        };
        let source = r
            .create("default", "Saved", "Created text.", Metadata::new(), "", "")
            .unwrap();
        let source_path = vault.root.join(&source.relative);
        assert!(
            fs::read_to_string(&source_path)
                .unwrap()
                .ends_with("Created text.")
        );
        assert_git_unchanged("create");
        let updated = r
            .update(&source.uri, "Edited text.", &source.version)
            .unwrap();
        assert!(
            fs::read_to_string(&source_path)
                .unwrap()
                .ends_with("Edited text.")
        );
        assert_git_unchanged("update");
        let translated = r
            .create_language(
                &source.uri,
                "en",
                "English text.",
                &updated.version,
                "zh",
                "English",
            )
            .unwrap();
        assert!(
            fs::read_to_string(vault.root.join(&translated.relative))
                .unwrap()
                .ends_with("English text.")
        );
        assert!(
            fs::read_to_string(&source_path)
                .unwrap()
                .ends_with("Edited text.")
        );
        assert_git_unchanged("create language");
    }
}
#[test]
fn ci_requires_contextual_review_and_rescans_changed_drafts() {
    let (_directory, r) = fixture();
    let bad = "Don't change the source; retain its version.";
    let rejected = mcp::call(
        &r,
        "create_document",
        &json!({"vault_id":"default","title":"Draft","directory":"pending","content":bad,"ci_review":review(bad)}),
    );
    assert_eq!(rejected["isError"], true);
    assert_eq!(rejected["structuredContent"]["saved"], false);
    assert!(!r.vault("default").unwrap().root.join("pending").exists());
    let good = "Read the source. Retain its version.";
    let mut args = json!({"vault_id":"default","title":"Draft","content":good});
    assert_eq!(
        mcp::call(&r, "create_document", &args)["structuredContent"]["ci"]["status"],
        "incomplete"
    );
    args["ci_review"] = review(bad);
    assert_eq!(mcp::call(&r, "create_document", &args)["isError"], true);
    args["ci_review"] = review(good);
    let created = mcp::call(&r, "create_document", &args);
    assert_eq!(created["structuredContent"]["saved"], true, "{created}");
    let stored = r
        .document(created["structuredContent"]["uri"].as_str().unwrap())
        .unwrap();
    assert!(!stored.raw.contains("ci_review"));
    let mut blocked = review(good);
    blocked["checks"]["clarity_and_consistency"]["status"] = "blocked".into();
    assert_ne!(
        document_ci::check(good, "", Some(&blocked)).unwrap()["status"],
        "passed"
    );
}
#[test]
fn ci_covers_english_limits_locations_and_markdown_boundaries() {
    let cases = [
        ("word ".repeat(25) + "end.", "", Some("STE-6.3")),
        ("word ".repeat(20) + "end.", "procedural", Some("STE-5.1")),
        ("The source exists. ".repeat(7), "", Some("STE-6.6")),
        (
            "| Action |\n| --- |\n| Don't change this. |".into(),
            "",
            Some("STE-4.2"),
        ),
        ("```".into(), "", Some("INPUT.MARKUP")),
        ("保留事实、条件和数字；不要改变原意。".repeat(30), "", None),
        (
            "`don't; change` and \"don't; change\".\n\n```go\n// Don't; change\n```".into(),
            "",
            None,
        ),
    ];
    for (content, mode, rule) in cases {
        let value = document_ci::check(&content, mode, Some(&review(&content))).unwrap();
        if let Some(rule) = rule {
            assert!(
                value["findings"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|finding| finding["rule"] == rule),
                "{value}"
            );
        } else {
            assert_eq!(value["status"], "passed", "{value}");
        }
    }
    let content = "\u{feff}---\r\ntitle: Source\r\n---\r\n\r\n中文。 Don't alter the source.\r\n";
    let value = document_ci::check(content, "", None).unwrap();
    assert_eq!(value["findings"][0]["line"], 5);
    assert_eq!(value["findings"][0]["column"], 5);
}
#[test]
fn languages_create_one_logical_note_without_implicit_translation() {
    let (_directory, r) = fixture();
    let source = r
        .create("default", "中文", "中文内容。", Metadata::new(), "", "")
        .unwrap();
    let translated = r
        .create_language(
            &source.uri,
            "en",
            "# English\n\nRead the source.",
            &source.version,
            "zh",
            "English",
        )
        .unwrap();
    let family = r.family(&source.uri).unwrap();
    assert_eq!(family.versions.len(), 2);
    assert_eq!(family.primary.uri, source.uri);
    assert_eq!(translated.metadata["paragraph_indent"], "2em");
    assert_eq!(r.list_documents("default", "", 0, 50).unwrap()["total"], 1);
    let zh = r.document(&source.uri).unwrap();
    let _ = r
        .update(
            &translated.uri,
            "Different English text.",
            &translated.version,
        )
        .unwrap();
    assert_eq!(r.document(&source.uri).unwrap().raw, zh.raw);
    assert!(
        r.create_language(&source.uri, "en", "Duplicate.", &zh.version, "zh", "")
            .is_err()
    );
}
#[test]
fn moves_rewrite_links_and_keep_code_yaml_and_quoted_html() {
    let (_directory, r) = fixture();
    let vault = r.vault("default").unwrap();
    r.create_directory("default", "", "docs").unwrap();
    r.create_directory("default", "", "archive").unwrap();
    let source = "# Note\n\n![pixel](assets/pixel.png)\n";
    fs::create_dir(vault.root.join("docs/assets")).unwrap();
    fs::write(vault.root.join("docs/assets/pixel.png"), b"pixel").unwrap();
    fs::write(vault.root.join("docs/note.md"), source).unwrap();
    let reference = "---\nvalue: docs/note.md\n---\n[note](docs/note.md#part)\n\n[[docs/note|Shown]]\n\n[n]: docs/note.md\n\n[note][n]\n\n`[code](docs/note.md)`\n\n<span>[note](docs/note.md)</span>\n";
    fs::write(vault.root.join("reference.md"), reference).unwrap();
    let d = r
        .document(&resource_uri("default", "docs/note.md"))
        .unwrap();
    let value = r
        .relocate(&d.uri, "archive/note.md", &d.version, "", true, false)
        .unwrap();
    assert_eq!(value["uri"], resource_uri("default", "archive/note.md"));
    assert_eq!(
        fs::read_to_string(vault.root.join("archive/note.md")).unwrap(),
        source.replace("assets/pixel.png", "../docs/assets/pixel.png")
    );
    let actual = fs::read_to_string(vault.root.join("reference.md")).unwrap();
    for target in [
        "[note](archive/note.md#part)",
        "[[archive/note|Shown]]",
        "[n]: archive/note.md",
        "value: docs/note.md",
        "`[code](docs/note.md)`",
        "<span>[note](docs/note.md)</span>",
    ] {
        assert!(actual.contains(target), "missing {target}: {actual}");
    }
}
#[test]
fn trash_restore_refuses_collisions_and_restores_language_files_together() {
    let (_directory, r) = fixture();
    let source = r
        .create("default", "中文", "中文内容。", Metadata::new(), "", "")
        .unwrap();
    r.create_language(&source.uri, "en", "English.", &source.version, "zh", "")
        .unwrap();
    let family = r.family(&source.uri).unwrap();
    let current = r.document(&source.uri).unwrap();
    let receipt = r
        .delete(&source.uri, &current.version, &family.signature(), false)
        .unwrap();
    assert!(r.document(&source.uri).is_err());
    let listing = r.list_trash("").unwrap();
    assert_eq!(listing["items"].as_array().unwrap().len(), 1);
    let id = receipt["entry_id"].as_str().unwrap();
    let version = receipt["version"].as_str().unwrap();
    r.restore_trash("default", id, version, false).unwrap();
    assert_eq!(r.family(&source.uri).unwrap().versions.len(), 2);
    let current = r.document(&source.uri).unwrap();
    let receipt = r.delete(&source.uri, &current.version, "", false).unwrap();
    let vault = r.vault("default").unwrap();
    fs::write(vault.root.join(&current.relative), "External writer.").unwrap();
    assert!(
        r.restore_trash(
            "default",
            receipt["entry_id"].as_str().unwrap(),
            receipt["version"].as_str().unwrap(),
            false
        )
        .is_err()
    );
    assert_eq!(
        fs::read_to_string(vault.root.join(current.relative)).unwrap(),
        "External writer."
    );
}
#[test]
fn markdown_runs_only_fenced_diagrams_and_keeps_reading_outline() {
    let body = "# Title\n\n## Same\n\n## Same\n\nText $x_i$.\n\n```html\n<button>Run</button>\n```\n\n<script>alert('x')</script>\n";
    let mut meta = Metadata::new();
    meta.insert("paragraph_indent".into(), "2em".into());
    let rendered = markdown::render(body, &[], None, &meta);
    assert!(rendered.html.contains("data-html"));
    assert!(rendered.html.contains("data-tex"));
    assert!(rendered.html.contains("&lt;script&gt;"));
    assert!(!rendered.html.contains("<script>"));
    assert!(rendered.html.contains("class=\"paragraph-indent\""));
    assert_eq!(rendered.headings[2].id, "same-1");
}
#[test]
fn search_preserves_chinese_contiguous_matching_and_english_accents() {
    let (_directory, r) = fixture();
    r.create(
        "default",
        "KV Cache 容量",
        "KV 带宽\n\nCafé reference.",
        Metadata::new(),
        "",
        "",
    )
    .unwrap();
    assert_eq!(r.search("KV 带宽", "default", 20, 0).unwrap()["total"], 1);
    assert_eq!(r.search("Cafe", "default", 20, 0).unwrap()["total"], 1);
    assert_eq!(r.search("带间宽", "default", 20, 0).unwrap()["total"], 0);
}
#[test]
fn managed_vault_lifecycle_preserves_notes_and_stable_id() {
    let (_directory, r) = fixture();
    let vault = r.create_named_vault("团队知识库", "Description").unwrap();
    let d = r
        .create(&vault.id, "Note", "Original.", Metadata::new(), "", "")
        .unwrap();
    let listing = r.list_vaults().unwrap();
    let version = listing["vaults"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == vault.id)
        .unwrap()["version"]
        .as_str()
        .unwrap();
    let receipt = r.delete_vault(&vault.id, version).unwrap();
    assert!(r.vault(&vault.id).is_err());
    r.restore_vault(&vault.id, receipt["version"].as_str().unwrap(), false)
        .unwrap();
    assert_eq!(r.document(&d.uri).unwrap().raw, d.raw);
}
#[cfg(unix)]
#[test]
fn symlinked_documents_and_parent_directories_cannot_escape_vault() {
    let (_directory, r) = fixture();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.md"), "secret").unwrap();
    let vault = r.vault("default").unwrap();
    std::os::unix::fs::symlink(outside.path(), vault.root.join("escape")).unwrap();
    std::os::unix::fs::symlink(
        outside.path().join("secret.md"),
        vault.root.join("secret.md"),
    )
    .unwrap();
    assert!(
        r.document(&resource_uri("default", "escape/secret.md"))
            .is_err()
    );
    assert!(r.document(&resource_uri("default", "secret.md")).is_err());
    assert!(
        r.create("default", "New", "data", Metadata::new(), "", "escape")
            .is_err()
    );
    assert!(!outside.path().join("New.md").exists());
}
#[test]
fn read_only_cli_helpers_do_not_need_vault_skill() {
    let guide = mcp::writing_guide("ci").unwrap();
    assert!(guide["markdown"].as_str().unwrap().contains("ci_review"));
    assert!(
        !guide["markdown"]
            .as_str()
            .unwrap()
            .contains("coral://vault/agent/")
    );
    let directory = tempfile::tempdir().unwrap();
    let _ = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
}
