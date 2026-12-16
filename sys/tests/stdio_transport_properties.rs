use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const RESPONSE_TIMEOUT: Duration = Duration::from_secs(5);

struct Session {
    child: Child,
    input: Option<ChildStdin>,
    lines: Receiver<io::Result<Vec<u8>>>,
    stdout: Option<JoinHandle<io::Result<Vec<u8>>>>,
    stderr: Option<JoinHandle<io::Result<Vec<u8>>>>,
    received: Vec<u8>,
    ending: &'static [u8],
    next_id: u64,
}

impl Session {
    fn spawn(command: &mut Command, ending: &'static [u8]) -> Self {
        let (sender, lines) = mpsc::channel();
        let mut session = Self {
            child: command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
            input: None,
            lines,
            stdout: None,
            stderr: None,
            received: Vec::new(),
            ending,
            next_id: 0,
        };
        session.input = session.child.stdin.take();
        let stdout = session.child.stdout.take().unwrap();
        session.stdout = Some(thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut bytes = Vec::new();
            loop {
                let mut line = Vec::new();
                match reader.read_until(b'\n', &mut line) {
                    Ok(0) => return Ok(bytes),
                    Ok(_) => {
                        bytes.extend_from_slice(&line);
                        let _ = sender.send(Ok(line));
                    }
                    Err(error) => {
                        let _ = sender.send(Err(io::Error::new(error.kind(), error.to_string())));
                        return Err(error);
                    }
                }
            }
        }));
        let mut stderr = session.child.stderr.take().unwrap();
        session.stderr = Some(thread::spawn(move || {
            let mut bytes = Vec::new();
            stderr.read_to_end(&mut bytes)?;
            Ok(bytes)
        }));
        session
    }

    fn write(&mut self, bytes: &[u8]) {
        let split = bytes
            .iter()
            .position(|byte| !byte.is_ascii())
            .map_or(bytes.len() / 2, |position| position + 1);
        let input = self.input.as_mut().unwrap();
        input.write_all(&bytes[..split]).unwrap();
        input.flush().unwrap();
        input.write_all(&bytes[split..]).unwrap();
        input.flush().unwrap();
    }

    fn send(&mut self, message: &Value) {
        let mut bytes = serde_json::to_vec(message).unwrap();
        bytes.extend_from_slice(self.ending);
        self.write(&bytes);
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        let id = if self.next_id.is_multiple_of(2) {
            json!(self.next_id)
        } else {
            json!(format!("request-{}-中文😀", self.next_id))
        };
        self.next_id += 1;
        self.send(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        let line = self
            .lines
            .recv_timeout(RESPONSE_TIMEOUT)
            .expect("The stdio process did not flush its next response")
            .unwrap();
        assert_eq!(line.last(), Some(&b'\n'), "{line:?}");
        let response: Value = serde_json::from_slice(&line).unwrap();
        assert_eq!(response["jsonrpc"], "2.0", "{response}");
        assert_eq!(response["id"], id, "{response}");
        assert!(response.get("error").is_none(), "{response}");
        let result = response.get("result").unwrap().clone();
        self.received.extend_from_slice(&line);
        result
    }

    fn tool(&mut self, name: &str, arguments: Value) -> Value {
        let response = self.request("tools/call", json!({"name":name,"arguments":arguments}));
        assert_ne!(response["isError"], true, "{name}: {response}");
        let structured = response.get("structuredContent").unwrap();
        assert!(structured.is_object(), "{response}");
        structured.clone()
    }

    fn reviewed_write(&mut self, name: &str, mut arguments: Value) -> Value {
        let content = arguments["content"].as_str().unwrap().to_string();
        let first = self.request("tools/call", json!({"name":name,"arguments":arguments}));
        assert_eq!(first["isError"], true, "{first}");
        assert_eq!(first["structuredContent"]["saved"], false, "{first}");
        let report = &first["structuredContent"]["ci"];
        assert_eq!(report["status"], "incomplete", "{first}");
        let review = review(&content);
        assert_eq!(report["content_sha256"], review["content_sha256"]);
        arguments["ci_review"] = review;
        let result = self.tool(name, arguments);
        assert_eq!(result["saved"], true, "{result}");
        assert_eq!(result["ci"]["status"], "passed", "{result}");
        result
    }

    fn finish(mut self) {
        drop(self.input.take());
        let deadline = Instant::now() + RESPONSE_TIMEOUT;
        let status = loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                break status;
            }
            assert!(
                Instant::now() < deadline,
                "The stdio process did not exit at EOF"
            );
            thread::sleep(Duration::from_millis(10));
        };
        self.child.wait().unwrap();
        let stdout = self.stdout.take().unwrap().join().unwrap().unwrap();
        let stderr = self.stderr.take().unwrap().join().unwrap().unwrap();
        assert!(
            status.success(),
            "{status:?}: {}",
            String::from_utf8_lossy(&stderr)
        );
        assert!(stderr.is_empty(), "{}", String::from_utf8_lossy(&stderr));
        assert_eq!(
            stdout, self.received,
            "The stdio process emitted extra stdout bytes"
        );
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        drop(self.input.take());
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        if let Some(stdout) = self.stdout.take() {
            let _ = stdout.join();
        }
        if let Some(stderr) = self.stderr.take() {
            let _ = stderr.join();
        }
    }
}

fn review(content: &str) -> Value {
    let checks = [
        (
            "scope_and_counting",
            "The synthetic fixture defines the reader, scope, and expected source.",
        ),
        (
            "vocabulary_and_meaning",
            "The fixture uses document, source, and version as technical terms.",
        ),
        (
            "grammar_and_voice",
            "The fixture uses short prose with explicit subjects.",
        ),
        (
            "instructions_and_conditions",
            "The fixture preserves the required action and source version.",
        ),
        (
            "clarity_and_consistency",
            "The text matches the fixture facts and expected saved content.",
        ),
    ]
    .into_iter()
    .map(|(name, reason)| (name.into(), json!({"status":"pass","reason":reason})))
    .collect::<serde_json::Map<_, _>>();
    json!({"content_sha256":format!("{:x}", Sha256::digest(content.as_bytes())),"checks":checks})
}

fn stored_body(path: &Path) -> String {
    let raw = fs::read_to_string(path).unwrap();
    assert!(raw.starts_with("---\n"), "{raw:?}");
    raw.split_once("\n---\n").unwrap().1.to_string()
}

fn bilingual_lifecycles(
    session: &mut Session,
    project: &Path,
    created_body: &str,
    updated_body: &str,
) {
    for (source_language, language, initial, renamed, moved, primary) in [
        (
            "zh",
            "en",
            ["docs/bilingual-zh.md", "docs/bilingual-zh.en.md"],
            ["docs/renamed-zh.md", "docs/renamed-zh.en.md"],
            ["renamed-zh.md", "renamed-zh.en.md"],
            0,
        ),
        (
            "en",
            "zh",
            ["docs/bilingual-en.md", "docs/bilingual-en.zh.md"],
            ["docs/renamed-en.en.md", "docs/renamed-en.md"],
            ["renamed-en.en.md", "renamed-en.md"],
            1,
        ),
    ] {
        let source_uri = format!("coral://vault/project/{}", initial[0]);
        let translated_uri = format!("coral://vault/project/{}", initial[1]);
        let source = session.reviewed_write(
            "create_document",
            json!({
                "vault_id":"project","directory":"docs","title":"Bilingual source",
                "filename":format!("bilingual-{source_language}"),"content":created_body
            }),
        );
        assert_eq!(source["uri"], source_uri);
        let translated_body = format!("Translation.\n\n{created_body}");
        let translated = session.reviewed_write(
            "create_language_version",
            json!({
                "uri":source_uri,"version":source["version"],"source_language":source_language,
                "language":language,"content":translated_body,"title":"Bilingual translation"
            }),
        );
        assert_eq!(translated["uri"], translated_uri);
        assert_eq!(stored_body(&project.join(initial[0])), created_body);
        assert_eq!(stored_body(&project.join(initial[1])), translated_body);
        let translated_update = format!("Updated translation.\n\n{updated_body}");
        for (uri, body, expected_language) in [
            (&source_uri, updated_body, source_language),
            (&translated_uri, translated_update.as_str(), language),
        ] {
            let current = session.tool("read_document", json!({"uri":uri}));
            assert_eq!(current["language"], expected_language);
            assert_eq!(current["language_versions"].as_array().unwrap().len(), 2);
            session.reviewed_write(
                "update_document",
                json!({"uri":uri,"version":current["version"],"content":body}),
            );
        }
        assert_eq!(stored_body(&project.join(initial[0])), updated_body);
        assert_eq!(stored_body(&project.join(initial[1])), translated_update);
        let saved_bytes = initial.map(|path| fs::read(project.join(path)).unwrap());
        let reference_path = project.join(format!("reference-{source_language}.md"));
        let reference_body =
            |paths: [&str; 2]| format!("[Source]({}) [Translation]({})", paths[0], paths[1]);
        session.reviewed_write(
            "create_document",
            json!({
                "vault_id":"project","title":"Bilingual reference",
                "filename":format!("reference-{source_language}"),"content":reference_body(initial)
            }),
        );
        let current = session.tool(
            "read_document",
            json!({"uri":format!("coral://vault/project/{}",initial[primary])}),
        );
        let renamed_document = session.tool(
            "rename_document",
            json!({
                "uri":current["uri"],"version":current["version"],"note_version":current["note_version"],
                "name":format!("renamed-{source_language}.md"),"update_links":true
            }),
        );
        assert_eq!(
            renamed_document["uri"],
            format!("coral://vault/project/{}", renamed[primary])
        );
        for index in 0..2 {
            assert!(!project.join(initial[index]).exists());
            assert_eq!(
                fs::read(project.join(renamed[index])).unwrap(),
                saved_bytes[index]
            );
        }
        assert_eq!(stored_body(&reference_path), reference_body(renamed));
        let moved_document = session.tool(
            "move_document",
            json!({
                "uri":renamed_document["uri"],"version":renamed_document["version"],
                "note_version":renamed_document["note_version"],"directory":"","update_links":true
            }),
        );
        assert_eq!(
            moved_document["uri"],
            format!("coral://vault/project/{}", moved[primary])
        );
        for index in 0..2 {
            assert!(!project.join(renamed[index]).exists());
            assert_eq!(
                fs::read(project.join(moved[index])).unwrap(),
                saved_bytes[index]
            );
        }
        assert_eq!(stored_body(&reference_path), reference_body(moved));
        let reference_bytes = fs::read(&reference_path).unwrap();
        let deleted = session.tool(
            "delete_document",
            json!({
                "uri":moved_document["uri"],"version":moved_document["version"],
                "note_version":moved_document["note_version"]
            }),
        );
        assert_eq!(deleted["trashed"], true);
        for path in moved {
            assert!(!project.join(path).exists());
        }
        assert_eq!(fs::read(&reference_path).unwrap(), reference_bytes);
        let trash = session.tool("list_trash", json!({"vault_id":"project"}));
        let items = trash["items"].as_array().unwrap();
        assert_eq!(items.len(), 1, "{trash}");
        assert_eq!(items[0]["uri"], moved_document["uri"]);
        let restored = session.tool(
            "restore_trash",
            json!({
                "vault_id":"project","entry_id":items[0]["id"],"version":items[0]["version"]
            }),
        );
        assert_eq!(restored["restored"], true);
        for index in 0..2 {
            assert_eq!(
                fs::read(project.join(moved[index])).unwrap(),
                saved_bytes[index]
            );
        }
        assert_eq!(fs::read(&reference_path).unwrap(), reference_bytes);
        assert_eq!(
            session.tool("list_trash", json!({"vault_id":"project"}))["items"],
            json!([])
        );
    }
}

#[test]
fn generated_stdio_frames_preserve_external_vault_lifecycles_and_guide_access() {
    for environment_config in [true, false] {
        for ending in [b"\n".as_slice(), b"\r\n".as_slice()] {
            for (created_body, updated_body) in [
                ("Written through stdio", "Updated through stdio"),
                (
                    "中文 😀 \"原文\" \\\n第二行。",
                    "中文 😀 \"更新\" \\\n新正文。",
                ),
            ] {
                let directory = tempfile::tempdir().unwrap();
                let config_root = directory.path().join("configuration");
                let agent_root = directory.path().join("agent");
                let project = config_root.join("project");
                fs::create_dir_all(project.join("docs")).unwrap();
                fs::create_dir(&agent_root).unwrap();
                let original =
                    "\u{feff}---\r\ntitle: Design\r\n---\r\n# Overview\r\n数据库索引设计\r\n";
                let original_path = project.join("docs/design.md");
                fs::write(&original_path, original).unwrap();
                let config_path = config_root.join("config.yaml");
                let configuration = serde_json::to_vec(&json!({
                    "data_dir":"./data",
                    "vaults":{"project":{"path":"./project"}}
                }))
                .unwrap();
                fs::write(&config_path, &configuration).unwrap();
                let mut command = Command::new(env!("CARGO_BIN_EXE_coral"));
                for (key, _) in env::vars_os() {
                    if key
                        .to_string_lossy()
                        .to_ascii_uppercase()
                        .starts_with("CORAL_")
                    {
                        command.env_remove(key);
                    }
                }
                command.arg("--stdio").env("TOKIO_WORKER_THREADS", "1");
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let bin = directory.path().join("bin");
                    fs::create_dir(&bin).unwrap();
                    let spy = bin.join("git");
                    let log = directory.path().join("git-invocations");
                    fs::write(
                        &spy,
                        "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CORAL_GIT_SPY_LOG\"\nexit 1\n",
                    )
                    .unwrap();
                    fs::set_permissions(&spy, fs::Permissions::from_mode(0o755)).unwrap();
                    let status = Command::new(&spy)
                        .arg("probe")
                        .env("CORAL_GIT_SPY_LOG", &log)
                        .status()
                        .unwrap();
                    assert_eq!(status.code(), Some(1));
                    assert_eq!(fs::read_to_string(&log).unwrap(), "probe\n");
                    fs::remove_file(&log).unwrap();
                    command.env("PATH", &bin).env("CORAL_GIT_SPY_LOG", &log);
                }
                if environment_config {
                    command
                        .current_dir(&config_root)
                        .env("CORAL_CONFIG", &config_path);
                } else {
                    command
                        .current_dir(&agent_root)
                        .args(["--config", "../configuration/config.yaml"]);
                }
                let mut session = Session::spawn(&mut command, ending);
                let initialized = session.request(
                    "initialize",
                    json!({
                        "protocolVersion":"2025-11-25",
                        "capabilities":{},
                        "clientInfo":{"name":"generated-stdio-agent","version":"1"}
                    }),
                );
                assert_eq!(initialized["protocolVersion"], "2025-11-25");
                assert_eq!(initialized["serverInfo"]["name"], "coral");
                assert!(
                    initialized["instructions"]
                        .as_str()
                        .unwrap()
                        .contains("get_writing_guide")
                );
                let mut blank_lines = ending.to_vec();
                blank_lines.extend_from_slice(b" \t");
                blank_lines.extend_from_slice(ending);
                session.write(&blank_lines);
                session.send(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
                assert_eq!(session.request("ping", json!({})), json!({}));
                let html = session.tool("get_writing_guide", json!({"topic":"html"}));
                assert!(html["markdown"].as_str().unwrap().contains("HTML 交互图"));
                let guide =
                    session.request("resources/read", json!({"uri":"coral://guide/authoring"}));
                assert_eq!(guide["contents"][0]["uri"], "coral://guide/authoring");
                assert_eq!(guide["contents"][0]["mimeType"], "text/markdown");
                assert!(
                    guide["contents"][0]["text"]
                        .as_str()
                        .unwrap()
                        .contains("可复制示例")
                );
                let vaults = session.tool("list_vaults", json!({}));
                assert!(
                    vaults["vaults"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|vault| vault["id"] == "project")
                );
                let found = session.tool(
                    "search_documents",
                    json!({"query":"索引","vault_id":"project"}),
                );
                assert!(
                    found["results"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|document| document["uri"] == "coral://vault/project/docs/design.md")
                );
                let uri = "coral://vault/project/stdio-note.md";
                let note_path = project.join("stdio-note.md");
                let created = session.reviewed_write("create_document", json!({
                    "vault_id":"project","title":"Stdio note","filename":"stdio-note","content":created_body
                }));
                assert_eq!(created["uri"], uri);
                for root in [
                    directory.path().to_string_lossy().into_owned(),
                    directory.path().to_string_lossy().replace('\\', "/"),
                ] {
                    let escaped = serde_json::to_string(&root).unwrap();
                    assert!(!created.to_string().contains(&escaped[1..escaped.len() - 1]));
                }
                assert_eq!(stored_body(&note_path), created_body);
                let updated = session.reviewed_write(
                    "update_document",
                    json!({
                        "uri":uri,"version":created["version"],"content":updated_body
                    }),
                );
                assert_eq!(updated["uri"], uri);
                assert_ne!(updated["version"], created["version"]);
                assert_eq!(stored_body(&note_path), updated_body);
                let saved_bytes = fs::read(&note_path).unwrap();
                let renamed = session.tool(
                    "rename_document",
                    json!({"uri":uri,"version":updated["version"],"name":"Renamed note.md"}),
                );
                assert!(!note_path.exists());
                assert_eq!(
                    fs::read(project.join("Renamed note.md")).unwrap(),
                    saved_bytes
                );
                let moved = session.tool(
                    "move_document",
                    json!({"uri":renamed["uri"],"version":renamed["version"],"directory":"docs"}),
                );
                assert!(!project.join("Renamed note.md").exists());
                let note_path = project.join("docs/Renamed note.md");
                let uri = moved["uri"].as_str().unwrap();
                assert_eq!(fs::read(&note_path).unwrap(), saved_bytes);
                let deleted = session.tool(
                    "delete_document",
                    json!({"uri":uri,"version":moved["version"]}),
                );
                assert_eq!(deleted["trashed"], true);
                assert!(!note_path.exists());
                let trash = session.tool("list_trash", json!({"vault_id":"project"}));
                let items = trash["items"].as_array().unwrap();
                assert_eq!(items.len(), 1, "{trash}");
                let entry = &items[0];
                assert_eq!(entry["uri"], uri);
                assert!(!entry["id"].as_str().unwrap().is_empty());
                assert!(!entry["version"].as_str().unwrap().is_empty());
                let restored = session.tool(
                    "restore_trash",
                    json!({
                        "vault_id":"project","entry_id":entry["id"],"version":entry["version"]
                    }),
                );
                assert_eq!(restored["restored"], true);
                assert_eq!(fs::read(&note_path).unwrap(), saved_bytes);
                assert_eq!(stored_body(&note_path), updated_body);
                let remaining = session.tool("list_trash", json!({"vault_id":"project"}));
                assert_eq!(remaining["items"], json!([]));
                bilingual_lifecycles(&mut session, &project, created_body, updated_body);
                session.finish();
                #[cfg(unix)]
                assert!(
                    !directory.path().join("git-invocations").exists(),
                    "MCP writes launched Git"
                );
                assert!(!project.join(".git").exists());
                assert!(!project.join(".gitignore").exists());
                assert_eq!(fs::read(&config_path).unwrap(), configuration);
                assert_eq!(fs::read(&original_path).unwrap(), original.as_bytes());
            }
        }
    }
}

#[cfg(unix)]
#[path = "support/registry.rs"]
mod umask_fixture;

#[cfg(unix)]
fn assert_generated_creation_umask(mask: &str, file_mode: u32, directory_mode: u32) {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let (fixture, _) = umask_fixture::fixture();
    let root = fixture.path().join("obsdian/default");
    let config = fixture.path().join("config.yaml");
    fs::write(
        &config,
        serde_json::to_vec(&json!({"data_dir":fixture.path()})).unwrap(),
    )
    .unwrap();
    let mut command = Command::new("/bin/sh");
    command
        .args([
            "-c",
            "umask \"$1\" && shift && exec \"$@\"",
            "coral-umask",
            mask,
        ])
        .arg(env!("CARGO_BIN_EXE_coral"))
        .args(["--stdio", "--config"])
        .arg(config)
        .env("TOKIO_WORKER_THREADS", "1");
    for (key, _) in env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("CORAL_")
        {
            command.env_remove(key);
        }
    }
    let mut session = Session::spawn(&mut command, b"\n");
    session.request(
        "initialize",
        json!({
            "protocolVersion":"2025-11-25","capabilities":{},
            "clientInfo":{"name":"umask-property","version":"1"}
        }),
    );
    session.send(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    let cases = ["plain", "中文", "emoji-😀"].into_iter().flat_map(|name| {
        [0, 1, 3].into_iter().flat_map(move |depth| {
            ["ASCII body.\n", "中文正文 🪸。\n"]
                .into_iter()
                .map(move |body| (name, depth, body))
        })
    });
    let mut files = Vec::new();
    let mut directories = Vec::new();
    for (index, (name, depth, body)) in cases.enumerate() {
        let mut directory = format!("case-{index}");
        session.tool(
            "create_directory",
            json!({"vault_id":"default","name":directory}),
        );
        directories.push(root.join(&directory));
        for level in 0..depth {
            directory.push_str(&format!("/level-{level}"));
            directories.push(root.join(&directory));
        }
        for copy in [1, 2] {
            let body = format!("{body}Case {index}, copy {copy}.\n");
            let result = session.reviewed_write(
                "create_document",
                json!({
                    "vault_id":"default","directory":directory,"title":"Generated note",
                    "filename":name,"content":body
                }),
            );
            let filename = if copy == 1 {
                format!("{name}.md")
            } else {
                format!("{name}-2.md")
            };
            let resource = session.request("resources/read", json!({"uri":result["uri"]}));
            let bytes = resource["contents"][0]["text"]
                .as_str()
                .unwrap()
                .as_bytes()
                .to_vec();
            files.push((root.join(&directory).join(filename), bytes, body));
        }
    }
    session.finish();
    let owner = fs::metadata(&root).unwrap();
    for (path, bytes, body) in &files {
        assert_eq!(fs::read(path).unwrap(), *bytes, "{path:?}");
        assert_eq!(stored_body(path), *body, "{path:?}");
    }
    for (path, mode) in files
        .iter()
        .map(|(path, _, _)| (path, file_mode))
        .chain(directories.iter().map(|path| (path, directory_mode)))
    {
        let metadata = fs::metadata(path).unwrap();
        assert_eq!(metadata.uid(), owner.uid(), "{path:?}");
        assert_eq!(metadata.gid(), owner.gid(), "{path:?}");
        assert_eq!(metadata.permissions().mode() & 0o7777, mode, "{path:?}");
    }
}

#[cfg(unix)]
#[test]
fn generated_new_notes_under_shared_umask_keep_bytes_and_shared_modes() {
    let masks = include_str!("../packaging/linux/coral.service")
        .lines()
        .filter_map(|line| line.strip_prefix("UMask="))
        .collect::<Vec<_>>();
    assert_eq!(masks, ["0022"]);
    assert_generated_creation_umask(masks[0], 0o644, 0o755);
}

#[cfg(unix)]
#[test]
fn historical_private_umask_is_a_counterexample_for_shared_new_notes() {
    assert_generated_creation_umask("0077", 0o600, 0o700);
}
