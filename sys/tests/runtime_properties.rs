use std::{
    env, fs,
    net::{IpAddr, TcpListener, UdpSocket},
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

struct Fixture {
    directory: tempfile::TempDir,
}

impl Fixture {
    fn new(host: &str, port: u16) -> Self {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join("data-dir-is-a-file"),
            b"Keep these bytes.",
        )
        .unwrap();
        let fixture = Self { directory };
        fixture.configure(host, port);
        fixture
    }

    fn configure(&self, host: &str, port: u16) {
        let config = serde_json::json!({
            "data_dir": "data-dir-is-a-file",
            "server": {"host": host, "port": port}
        });
        fs::write(
            self.directory.path().join("config.yaml"),
            serde_json::to_vec(&config).unwrap(),
        )
        .unwrap();
    }

    fn command(&self, args: &[&str], environment: &[(&str, &str)]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_coral"));
        command.current_dir(self.directory.path());
        if !environment.iter().any(|(key, _)| *key == "CORAL_CONFIG") {
            command.args(["--config", "config.yaml"]);
        }
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (key, _) in env::vars_os() {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("CORAL_")
            {
                command.env_remove(key);
            }
        }
        command.env("TOKIO_WORKER_THREADS", "1");
        command.envs(environment.iter().copied());
        command
    }

    fn run(&self, args: &[&str], environment: &[(&str, &str)]) -> Output {
        let mut child = self.command(args, environment).spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() >= deadline {
                child.kill().unwrap();
                let output = child.wait_with_output().unwrap();
                panic!("URL command did not exit: {args:?}, {environment:?}, {output:?}");
            }
            thread::sleep(Duration::from_millis(10));
        }
        let output = child.wait_with_output().unwrap();
        assert_eq!(
            fs::read(self.directory.path().join("data-dir-is-a-file")).unwrap(),
            b"Keep these bytes."
        );
        let mut entries = fs::read_dir(self.directory.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>();
        entries.sort();
        assert_eq!(entries, ["config.yaml", "data-dir-is-a-file"]);
        output
    }
}

fn assert_urls(output: Output, expected: &str) {
    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    assert_eq!(String::from_utf8(output.stdout).unwrap(), expected);
}

#[test]
fn generated_explicit_hosts_and_ports_keep_configuration_precedence_without_dns_or_data() {
    let fixture = Fixture::new("127.0.0.1", 8300);
    for (host, address_host) in [
        ("127.0.0.1", "127.0.0.1"),
        ("192.0.2.23", "192.0.2.23"),
        ("::1", "[::1]"),
        ("2001:db8::5", "[2001:db8::5]"),
        ("localhost", "localhost"),
        (
            "coral-host-does-not-exist.invalid",
            "coral-host-does-not-exist.invalid",
        ),
    ] {
        for port in [1, 80, 8300, 65535] {
            let port_text = port.to_string();
            let address = format!("{address_host}:{port}");
            let expected = format!("coral: http://{address}\nMCP: http://{address}/mcp\n");
            fixture.configure(host, port);
            assert_urls(fixture.run(&["--print-urls"], &[]), &expected);
            fixture.configure("config-host.invalid", 9123);
            assert_urls(
                fixture.run(
                    &["--print-urls"],
                    &[("CORAL_HOST", host), ("CORAL_PORT", &port_text)],
                ),
                &expected,
            );
            assert_urls(
                fixture.run(
                    &["--listen", &address, "--print-urls"],
                    &[("CORAL_HOST", "env-host.invalid"), ("CORAL_PORT", "9456")],
                ),
                &expected,
            );
        }
    }
}

#[test]
fn generated_url_diagnostics_do_not_bind_occupied_ports_or_create_data() {
    let fixture = Fixture::new("config-host.invalid", 9123);
    for _ in 0..4 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let listen = format!("--listen={address}");
        let expected = format!("coral: http://{address}\nMCP: http://{address}/mcp\n");
        for path in ["data-dir-is-a-file", "absent-notes"] {
            assert_urls(
                fixture.run(&[&listen, "--data-dir", path, "-print-urls"], &[]),
                &expected,
            );
        }
    }
}

#[test]
fn generated_invalid_print_addresses_fail_without_protocol_output_or_data() {
    let fixture = Fixture::new("127.0.0.1", 8300);
    for host in ["127.0.0.1", "localhost", "[::1]"] {
        for port in [
            "0",
            "65536",
            "18446744073709551616",
            "-1",
            "http",
            "",
            "1.5",
            " 8300",
        ] {
            let address = format!("{host}:{port}");
            let output = fixture.run(&["--listen", &address, "--print-urls"], &[]);
            assert!(!output.status.success(), "{address}: {output:?}");
            assert!(output.stdout.is_empty(), "{address}: {output:?}");
            assert!(
                String::from_utf8(output.stderr)
                    .unwrap()
                    .contains("--print-urls requires a numeric port between 1 and 65535"),
                "{address}"
            );
        }
    }
    for address in [
        "127.0.0.1",
        "localhost",
        "[::1]",
        "",
        "not-an-address",
        "[::1:8300",
    ] {
        let output = fixture.run(&["--listen", address, "--print-urls"], &[]);
        assert!(!output.status.success(), "{address}: {output:?}");
        assert!(output.stdout.is_empty(), "{address}: {output:?}");
        assert!(
            String::from_utf8(output.stderr)
                .unwrap()
                .contains("invalid listen address"),
            "{address}"
        );
    }
    for port in ["0", "65536", "18446744073709551616", "-1", "http"] {
        let output = fixture.run(&["--print-urls"], &[("CORAL_PORT", port)]);
        assert!(!output.status.success(), "{port}: {output:?}");
        assert!(output.stdout.is_empty(), "{port}: {output:?}");
        let expected = if port == "0" {
            "invalid server or search configuration"
        } else {
            "invalid CORAL_PORT"
        };
        assert!(
            String::from_utf8(output.stderr).unwrap().contains(expected),
            "{port}"
        );
    }
}

#[test]
fn generated_stdio_and_url_flags_fail_before_configuration_without_protocol_output() {
    let fixture = Fixture::new("127.0.0.1", 8300);
    for stdio in ["--stdio", "-stdio"] {
        for print in ["--print-urls", "-print-urls"] {
            for args in [[stdio, print], [print, stdio]] {
                let output = fixture.run(&args, &[("CORAL_PORT", "invalid")]);
                assert!(!output.status.success(), "{args:?}: {output:?}");
                assert!(output.stdout.is_empty(), "{args:?}: {output:?}");
                assert_eq!(
                    String::from_utf8(output.stderr).unwrap(),
                    "coral: --stdio and --print-urls cannot be used together\n"
                );
            }
        }
    }
}

#[test]
fn generated_live_wildcard_urls_are_unique_sorted_local_addresses_with_matching_mcp_urls() {
    let fixture = Fixture::new("127.0.0.1", 8300);
    for host in ["0.0.0.0", "[::]", ""] {
        for port in [1, 80, 8300, 65535] {
            let address = format!("{host}:{port}");
            let output = fixture.run(&["--listen", &address, "--print-urls"], &[]);
            assert!(output.status.success(), "{address}: {output:?}");
            assert!(output.stderr.is_empty(), "{address}: {output:?}");
            let stdout = String::from_utf8(output.stdout).unwrap();
            let lines = stdout.lines().collect::<Vec<_>>();
            assert!(!lines.is_empty(), "{address}");
            assert_eq!(lines.len() % 2, 0, "{stdout}");
            let mut previous = None;
            for pair in lines.as_chunks::<2>().0 {
                let url = pair[0].strip_prefix("coral: ").unwrap();
                assert_eq!(pair[1], format!("MCP: {url}/mcp"));
                if let Some(previous) = previous {
                    assert!(previous < url, "{stdout}");
                }
                previous = Some(url);
                let url = url::Url::parse(url).unwrap();
                assert_eq!(url.scheme(), "http");
                assert_eq!(url.port_or_known_default(), Some(port));
                assert_eq!(url.path(), "/");
                assert!(url.username().is_empty());
                assert!(url.password().is_none());
                assert!(url.query().is_none());
                assert!(url.fragment().is_none());
                let ip = match url.host().unwrap() {
                    url::Host::Ipv4(ip) => {
                        assert!(!ip.is_link_local(), "{url}");
                        IpAddr::V4(ip)
                    }
                    url::Host::Ipv6(ip) => {
                        assert_ne!(host, "0.0.0.0", "{url}");
                        assert!(!ip.is_unicast_link_local(), "{url}");
                        IpAddr::V6(ip)
                    }
                    url::Host::Domain(_) => panic!("wildcard returned a hostname: {url}"),
                };
                assert!(!ip.is_unspecified(), "{url}");
                assert!(!ip.is_multicast(), "{url}");
                if ip.is_loopback() {
                    assert_eq!(lines.len(), 2, "{stdout}");
                    let expected: IpAddr = if host == "[::]" { "::1" } else { "127.0.0.1" }
                        .parse()
                        .unwrap();
                    assert_eq!(ip, expected, "{url}");
                } else {
                    let socket = UdpSocket::bind((ip, 0)).unwrap();
                    assert_eq!(socket.local_addr().unwrap().ip(), ip);
                }
            }
        }
    }
}

#[test]
fn generated_help_and_version_ignore_configuration_without_binding_or_writing() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    for flag in ["--help", "-help", "-h", "--version", "-version"] {
        for (config_path, malformed) in [
            ("config.yaml", false),
            ("missing.yaml", false),
            ("config.yaml", true),
        ] {
            for invalid_environment in [false, true] {
                let fixture = Fixture::new("127.0.0.1", port);
                if malformed {
                    fs::write(fixture.directory.path().join("config.yaml"), "server: [").unwrap();
                }
                let config = fixture.directory.path().join("config.yaml");
                let saved_config = fs::read(&config).unwrap();
                let environment = if invalid_environment {
                    vec![("CORAL_PORT", "invalid")]
                } else {
                    vec![]
                };
                let output = fixture.run(
                    &["--config", config_path, "--data-dir", "absent-notes", flag],
                    &environment,
                );
                assert!(output.status.success(), "{flag}: {output:?}");
                assert!(output.stderr.is_empty(), "{flag}: {output:?}");
                let stdout = String::from_utf8(output.stdout).unwrap();
                assert!(!stdout.contains("coral: http://"), "{stdout}");
                assert!(!stdout.contains("MCP: "), "{stdout}");
                if ["--version", "-version"].contains(&flag) {
                    assert_eq!(stdout, format!("coral {} (Rust)\n", coral::VERSION));
                } else {
                    assert!(stdout.starts_with(&format!("Coral {}\n", coral::VERSION)));
                    for expected in [
                        "Usage: coral",
                        "--config PATH",
                        "--data-dir PATH",
                        "--listen HOST:PORT",
                        "--stdio",
                        "--print-urls",
                    ] {
                        assert!(stdout.contains(expected), "{expected}: {stdout}");
                    }
                }
                assert_eq!(fs::read(config).unwrap(), saved_config);
                assert!(!fixture.directory.path().join("absent-notes").exists());
            }
        }
    }
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn generated_occupied_listeners_reject_startup_without_data_writes() {
    for listen_flag in ["--listen", "-listen"] {
        for data_dir in ["absent-notes", "."] {
            let fixture = Fixture::new("127.0.0.1", 8300);
            let config_path = fixture.directory.path().join("config.yaml");
            let saved_config = fs::read(&config_path).unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap().to_string();
            let output = fixture.run(&[listen_flag, &address, "--data-dir", data_dir], &[]);
            assert!(!output.status.success(), "{data_dir}: {output:?}");
            assert!(output.stdout.is_empty(), "{data_dir}: {output:?}");
            assert!(
                String::from_utf8(output.stderr)
                    .unwrap()
                    .starts_with("coral: ")
            );
            assert_eq!(fs::read(config_path).unwrap(), saved_config);
            assert!(!fixture.directory.path().join("absent-notes").exists());
            listener.set_nonblocking(true).unwrap();
            assert_eq!(
                listener.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }
    }
}

#[test]
fn omitted_server_configuration_uses_the_default_loopback_address_and_port_without_data_access() {
    let fixture = Fixture::new("127.0.0.1", 8300);
    for raw in ["{}\n", "server: {}\n", "data_dir: data-dir-is-a-file\n"] {
        fs::write(fixture.directory.path().join("config.yaml"), raw).unwrap();
        assert_urls(
            fixture.run(&["--print-urls"], &[]),
            "coral: http://127.0.0.1:8300\nMCP: http://127.0.0.1:8300/mcp\n",
        );
    }
}

#[test]
fn configuration_rejects_invalid_values_and_missing_explicit_files_before_data_access() {
    let fixture = Fixture::new("127.0.0.1", 8300);
    for raw in [
        "data_dir: ''\n",
        "server:\n  port: 0\n",
        "search:\n  results_per_page: 0\n",
        "search:\n  results_per_page: 101\n",
        "vaults:\n  default:\n    path: ../project\n",
        "vaults:\n  ../escape:\n    path: ../project\n",
        "vaults:\n  external:\n    path: ''\n",
        "vaults:\n  x:\n    path: 2\n",
    ] {
        fs::write(fixture.directory.path().join("config.yaml"), raw).unwrap();
        let output = fixture.run(&["--print-urls"], &[]);
        assert!(!output.status.success(), "{raw:?}: {output:?}");
        assert!(output.stdout.is_empty(), "{raw:?}: {output:?}");
        assert!(
            String::from_utf8(output.stderr)
                .unwrap()
                .starts_with("coral: ")
        );
        assert_eq!(
            fs::read_to_string(fixture.directory.path().join("config.yaml")).unwrap(),
            raw
        );
    }
    let output = fixture.run(&["--config", "missing.yaml", "--print-urls"], &[]);
    assert!(!output.status.success(), "{output:?}");
    assert!(output.stdout.is_empty(), "{output:?}");
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .starts_with("coral: ")
    );
}

#[test]
fn configuration_relative_paths_and_data_overrides_select_the_expected_real_note_bytes() {
    use std::io::Write;

    for (choice, environment_selects_config) in [
        ("default", true),
        ("config", false),
        ("config", true),
        ("environment", false),
        ("environment", true),
        ("argument", false),
        ("argument", true),
    ] {
        let fixture = Fixture::new("127.0.0.1", 8300);
        let root = fixture.directory.path();
        fs::create_dir(root.join("sys")).unwrap();
        fs::create_dir(root.join("working")).unwrap();
        let config = if choice == "default" {
            "{}"
        } else {
            "data_dir: ../notes\nvaults:\n  project:\n    path: ../project\n"
        };
        let config_path = root.join("sys/config.yaml");
        fs::write(&config_path, config).unwrap();
        for (directory, content) in [
            ("obsdian/default", "Default note.\r\n"),
            ("notes/obsdian/default", "Configuration note.\r\n"),
            ("override/obsdian/default", "Environment note.\r\n"),
            ("argument/obsdian/default", "Argument note.\r\n"),
            ("project", "External project note.\r\n"),
        ] {
            fs::create_dir_all(root.join(directory)).unwrap();
            fs::write(root.join(directory).join("note.md"), content).unwrap();
        }
        let override_path = root.join("override");
        let override_text = override_path.to_str().unwrap();
        let mut environment = vec![];
        let mut args = vec!["--stdio"];
        if environment_selects_config {
            environment.push(("CORAL_CONFIG", config_path.to_str().unwrap()));
        } else {
            args.extend(["--config", "../sys/config.yaml"]);
        }
        if matches!(choice, "environment" | "argument") {
            environment.push(("CORAL_DATA_DIR", override_text));
        }
        if choice == "argument" {
            args.extend(["--data-dir", "../argument"]);
        }
        let mut child = fixture
            .command(&args, &environment)
            .current_dir(root.join("working"))
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let read_count = if choice == "default" { 1 } else { 2 };
        for (id, uri) in [
            (1, "coral://vault/default/note.md"),
            (2, "coral://vault/project/note.md"),
        ]
        .into_iter()
        .take(read_count)
        {
            writeln!(
                input,
                "{}",
                serde_json::json!({
                    "jsonrpc": "2.0", "id": id, "method": "tools/call",
                    "params": {"name": "read_document", "arguments": {"uri": uri}}
                })
            )
            .unwrap();
        }
        drop(input);
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() >= deadline {
                child.kill().unwrap();
                panic!(
                    "Configuration probe did not exit: {:?}",
                    child.wait_with_output().unwrap()
                );
            }
            thread::sleep(Duration::from_millis(10));
        }
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success(), "{choice}: {output:?}");
        assert!(output.stderr.is_empty(), "{choice}: {output:?}");
        let stdout = String::from_utf8(output.stdout).unwrap();
        let responses = stdout
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(responses.len(), read_count, "{choice}: {stdout}");
        let expected = match choice {
            "default" => "Default note.\r\n",
            "config" => "Configuration note.\r\n",
            "environment" => "Environment note.\r\n",
            _ => "Argument note.\r\n",
        };
        for (response, (id, uri, content)) in responses.iter().zip([
            (1, "coral://vault/default/note.md", expected),
            (
                2,
                "coral://vault/project/note.md",
                "External project note.\r\n",
            ),
        ]) {
            assert_eq!(response["id"], id, "{choice}: {response}");
            assert!(
                response["result"].get("isError").is_none(),
                "{choice}: {response}"
            );
            assert_eq!(response["result"]["structuredContent"]["uri"], uri);
            assert_eq!(response["result"]["structuredContent"]["content"], content);
        }
        for (directory, content) in [
            ("obsdian/default", "Default note.\r\n"),
            ("notes/obsdian/default", "Configuration note.\r\n"),
            ("override/obsdian/default", "Environment note.\r\n"),
            ("argument/obsdian/default", "Argument note.\r\n"),
            ("project", "External project note.\r\n"),
        ] {
            assert_eq!(
                fs::read(root.join(directory).join("note.md")).unwrap(),
                content.as_bytes()
            );
        }
        assert_eq!(fs::read(config_path).unwrap(), config.as_bytes());
        assert_eq!(
            fs::read(root.join("data-dir-is-a-file")).unwrap(),
            b"Keep these bytes."
        );
    }
}

#[cfg(unix)]
#[test]
fn generated_http_signals_exit_successfully_release_the_port_and_preserve_note_bytes() {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::{SocketAddr, TcpStream},
        process::Child,
        sync::mpsc,
    };

    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    struct RunningCli(Child);
    impl Drop for RunningCli {
        fn drop(&mut self) {
            if self.0.try_wait().ok().flatten().is_none() {
                let _ = self.0.kill();
            }
            let _ = self.0.wait();
        }
    }

    for (signal_name, signal) in [("SIGINT", 2), ("SIGTERM", 15)] {
        let fixture = Fixture::new("127.0.0.1", 8300);
        let config = fixture.directory.path().join("config.yaml");
        let saved_config = fs::read(&config).unwrap();
        let vault = fixture.directory.path().join("notes/obsdian/default");
        fs::create_dir_all(&vault).unwrap();
        let note = vault.join("中文 saved.md");
        let saved = "# Keep\r\n\r\n中文 😀 saved bytes.\r\n".as_bytes();
        fs::write(&note, saved).unwrap();
        let mut process = RunningCli(
            fixture
                .command(&["--listen", "127.0.0.1:0", "--data-dir", "notes"], &[])
                .spawn()
                .unwrap(),
        );
        let stdout = process.0.stdout.take().unwrap();
        let (ready, received) = mpsc::sync_channel(1);
        let output = thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut first_line = String::new();
            let result = reader.read_line(&mut first_line).map(|_| first_line);
            let _ = ready.send(result);
            let mut remaining = Vec::new();
            reader.read_to_end(&mut remaining).unwrap();
            remaining
        });
        let first_line = received
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        let address: SocketAddr = first_line
            .strip_prefix("coral: http://")
            .unwrap()
            .trim_end()
            .parse()
            .unwrap();
        let mut connection = TcpStream::connect_timeout(&address, Duration::from_secs(2)).unwrap();
        connection
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        connection
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        connection
            .write_all(
                b"GET /static/client.js HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
            )
            .unwrap();
        let mut response = Vec::new();
        connection.read_to_end(&mut response).unwrap();
        assert!(response.starts_with(b"HTTP/1.1 200 "));
        let body = response
            .windows(4)
            .position(|part| part == b"\r\n\r\n")
            .unwrap()
            + 4;
        assert!(response.len() > body);
        drop(connection);

        let pid = i32::try_from(process.0.id()).unwrap();
        let signal_result = unsafe { kill(pid, signal) };
        assert_eq!(signal_result, 0, "{}", std::io::Error::last_os_error());
        let deadline = Instant::now() + Duration::from_secs(7);
        let status = loop {
            if let Some(status) = process.0.try_wait().unwrap() {
                break status;
            }
            assert!(
                Instant::now() < deadline,
                "HTTP CLI did not exit after {signal_name}"
            );
            thread::sleep(Duration::from_millis(10));
        };
        let mut stderr = Vec::new();
        process
            .0
            .stderr
            .take()
            .unwrap()
            .read_to_end(&mut stderr)
            .unwrap();
        assert!(
            status.success(),
            "{status:?}: {}",
            String::from_utf8_lossy(&stderr)
        );
        assert_eq!(
            output.join().unwrap(),
            format!("MCP: http://{address}/mcp\n").as_bytes()
        );
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .build()
            .unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind(address))
            .unwrap();
        drop(listener);
        assert_eq!(fs::read(note).unwrap(), saved);
        assert_eq!(fs::read(config).unwrap(), saved_config);
        assert_eq!(
            fs::read(fixture.directory.path().join("data-dir-is-a-file")).unwrap(),
            b"Keep these bytes."
        );
    }
}
