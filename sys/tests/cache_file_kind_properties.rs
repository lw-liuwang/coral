#![cfg(target_os = "linux")]

use coral::{config::Config, content::resource_uri, web::App};
use rustix::{
    fs::{CWD, Mode, OFlags, mkfifoat, open},
    io::Errno,
};
use std::{
    fs,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const CASE_ENV: &str = "CORAL_FIFO_CACHE_PROPERTY_CASE";
const TEST_NAME: &str = "generated_cached_documents_reject_fifo_replacements_before_open";

struct BoundedChild(Child);

impl Drop for BoundedChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn check_replacement(name: &str, cache_order: &str, operation: &str) {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let vault = app.registry.vault("default").unwrap();
    let path = vault.root.join(name);
    let uri = resource_uri("default", name);
    fs::write(&path, "Original cached body.\n").unwrap();
    app.execute(false, |registry| {
        if cache_order == "scan-first" {
            assert_eq!(registry.scan("default")?.documents.len(), 1);
        }
        assert_eq!(
            registry.document(&uri)?.raw.as_ref(),
            "Original cached body.\n"
        );
        Ok(())
    })
    .unwrap();
    fs::remove_file(&path).unwrap();
    mkfifoat(CWD, &path, Mode::RUSR | Mode::WUSR).unwrap();
    assert_eq!(
        open(&path, OFlags::WRONLY | OFlags::NONBLOCK, Mode::empty()).unwrap_err(),
        Errno::NXIO
    );
    let (finished, result) = mpsc::channel();
    let operation = operation.to_string();
    thread::spawn(move || {
        let outcome = app.execute(false, |registry| match operation.as_str() {
            "document" => registry.document(&uri).map(|_| ()),
            _ => registry.read(&uri, 0, 64000, None, "").map(|_| ()),
        });
        finished.send(outcome).unwrap();
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut opened_reader = false;
    let outcome = loop {
        match result.try_recv() {
            Ok(outcome) => break outcome,
            Err(mpsc::TryRecvError::Disconnected) => panic!("document reader disconnected"),
            Err(mpsc::TryRecvError::Empty) => {}
        }
        match open(&path, OFlags::WRONLY | OFlags::NONBLOCK, Mode::empty()) {
            Ok(writer) => {
                opened_reader = true;
                let outcome = result.recv_timeout(Duration::from_secs(5)).unwrap();
                drop(writer);
                break outcome;
            }
            Err(Errno::NXIO) => {}
            Err(error) => panic!("FIFO writer probe failed: {error}"),
        }
        assert!(Instant::now() < deadline, "document reader did not finish");
        thread::sleep(Duration::from_millis(1));
    };
    assert_eq!(outcome.unwrap_err().status, 404);
    assert!(
        !opened_reader,
        "cached document opened a FIFO reader before rejecting its file type"
    );
}

#[test]
fn generated_cached_documents_reject_fifo_replacements_before_open() {
    let mut cases = vec![];
    for name in ["plain.md", "中文 空格.md", "emoji😀 #%.md"] {
        for cache_order in ["document-first", "scan-first"] {
            for operation in ["document", "read"] {
                cases.push((name, cache_order, operation));
            }
        }
    }
    if let Ok(case) = std::env::var(CASE_ENV) {
        let (name, cache_order, operation) = cases[case.parse::<usize>().unwrap()];
        check_replacement(name, cache_order, operation);
        return;
    }
    for (index, (name, cache_order, operation)) in cases.into_iter().enumerate() {
        let mut child = BoundedChild(
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", TEST_NAME, "--nocapture"])
                .env(CASE_ENV, index.to_string())
                .stdout(Stdio::null())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let deadline = Instant::now() + Duration::from_secs(10);
        let status = loop {
            if let Some(status) = child.0.try_wait().unwrap() {
                break status;
            }
            assert!(
                Instant::now() < deadline,
                "FIFO case exceeded its limit: {name}: {cache_order}: {operation}"
            );
            thread::sleep(Duration::from_millis(5));
        };
        assert!(status.success(), "{name}: {cache_order}: {operation}");
    }
}
