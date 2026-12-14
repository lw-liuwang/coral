#![cfg(all(windows, feature = "windows-desktop"))]

use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[link(name = "user32")]
unsafe extern "system" {
    fn EnumWindows(callback: extern "system" fn(isize, isize) -> i32, data: isize) -> i32;
    fn EnumChildWindows(
        window: isize,
        callback: extern "system" fn(isize, isize) -> i32,
        data: isize,
    ) -> i32;
    fn GetWindowThreadProcessId(window: isize, process: *mut u32) -> u32;
    fn IsWindowVisible(window: isize) -> i32;
    fn GetClassNameW(window: isize, text: *mut u16, length: i32) -> i32;
    fn GetWindowTextW(window: isize, text: *mut u16, length: i32) -> i32;
    fn PostMessageW(window: isize, message: u32, word: usize, long: isize) -> i32;
}

struct OwnedChild(Child);

impl Drop for OwnedChild {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}

#[derive(serde::Serialize)]
struct Window {
    handle: isize,
    class: String,
    title: String,
}

extern "system" fn collect_window(window: isize, data: isize) -> i32 {
    let (expected_pid, windows) = unsafe { &mut *(data as *mut (u32, Vec<Window>)) };
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    if pid == *expected_pid && unsafe { IsWindowVisible(window) } != 0 {
        let mut class = [0u16; 256];
        let mut title = [0u16; 1024];
        let class_length = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
        let title_length =
            unsafe { GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32) };
        windows.push(Window {
            handle: window,
            class: String::from_utf16_lossy(&class[..class_length as usize]),
            title: String::from_utf16_lossy(&title[..title_length as usize]),
        });
    }
    1
}

fn owned_windows(pid: u32, parent: Option<isize>) -> Vec<Window> {
    let mut context = (pid, Vec::new());
    let data = &mut context as *mut _ as isize;
    unsafe {
        match parent {
            Some(window) => EnumChildWindows(window, collect_window, data),
            None => EnumWindows(collect_window, data),
        };
    }
    context.1
}

fn snapshot(root: &Path) -> BTreeMap<String, Option<String>> {
    fn visit(root: &Path, directory: &Path, files: &mut BTreeMap<String, Option<String>>) {
        for entry in fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .into_owned();
            if path.is_dir() {
                files.insert(name, None);
                visit(root, &path, files);
            } else {
                files.insert(
                    name,
                    Some(format!("{:x}", Sha256::digest(fs::read(path).unwrap()))),
                );
            }
        }
    }
    let mut files = BTreeMap::new();
    visit(root, root, &mut files);
    files
}

struct Case {
    name: String,
    profile: &'static str,
    args: Vec<String>,
    dialog: bool,
    domain: &'static str,
}

#[test]
fn generated_desktop_error_display_keeps_action_meaning_and_fixture_bytes() {
    let mut cases = Vec::new();
    for action in ["--configure", "--quit"] {
        for profile in ["{", r#"{"config":"relative.yaml"}"#] {
            for first in [true, false] {
                let args = if first {
                    vec![action, "--profile-dir", "PROFILE"]
                } else {
                    vec!["--profile-dir", "PROFILE", action]
                };
                cases.push(Case {
                    name: format!("action-{action}-{profile}-{first}"),
                    profile,
                    args: args.into_iter().map(str::to_owned).collect(),
                    dialog: false,
                    domain: "historical-contract",
                });
            }
        }
    }
    for profile in ["{", r#"{"config":"relative.yaml"}"#] {
        cases.push(Case {
            name: format!("ordinary-{profile}"),
            profile,
            args: vec!["--profile-dir".into(), "PROFILE".into()],
            dialog: true,
            domain: "historical-contract",
        });
    }
    for flag in ["--configure=false", "--quit=false"] {
        cases.push(Case {
            name: flag.into(),
            profile: "{",
            args: vec![flag.into(), "--profile-dir".into(), "PROFILE".into()],
            dialog: true,
            domain: "historical-contract",
        });
    }
    for value in ["--configure", "--quit"] {
        cases.push(Case {
            name: format!("config-value-{value}"),
            profile: "",
            args: vec![
                "--config".into(),
                value.into(),
                "--profile-dir".into(),
                "PROFILE".into(),
            ],
            dialog: true,
            domain: "historical-contract",
        });
    }
    for action in ["--configure", "--quit"] {
        for args in [
            vec![action, "--unknown"],
            vec!["--unknown", action],
            vec![action, "--config"],
        ] {
            cases.push(Case {
                name: format!("parse-error-{}", args.join(" ")),
                profile: "{",
                args: args.into_iter().map(str::to_owned).collect(),
                dialog: true,
                domain: "parse-error-contract",
            });
        }
    }
    for args in [vec!["--configure", "--quit"], vec!["--quit", "--configure"]] {
        cases.push(Case {
            name: format!("conflicting-{}", args.join(" ")),
            profile: "{",
            args: args.into_iter().map(str::to_owned).collect(),
            dialog: true,
            domain: "parse-error-contract",
        });
    }
    for flag in ["--configure=true", "--quit=true"] {
        cases.push(Case {
            name: flag.into(),
            profile: "{",
            args: vec![flag.into()],
            dialog: true,
            domain: "parse-error-contract",
        });
    }
    let binary = env!("CARGO_BIN_EXE_coral-desktop");
    let mut failures = Vec::new();
    for case in cases {
        let fixture = tempfile::tempdir().unwrap();
        for name in ["cwd", "profile", "local", "roaming", "user", "data", "temp"] {
            fs::create_dir(fixture.path().join(name)).unwrap();
        }
        fs::write(
            fixture.path().join("profile/keep.txt"),
            "Profile sentinel.\n",
        )
        .unwrap();
        fs::write(fixture.path().join("data/keep.md"), "Data sentinel.\n").unwrap();
        fs::write(fixture.path().join("cwd/keep.yaml"), "data_dir: unused\n").unwrap();
        if !case.profile.is_empty() {
            fs::write(fixture.path().join("profile/desktop.json"), case.profile).unwrap();
        }
        let profile = fixture
            .path()
            .join("profile")
            .to_string_lossy()
            .into_owned();
        let args: Vec<_> = case
            .args
            .iter()
            .map(|arg| {
                if arg == "PROFILE" {
                    profile.clone()
                } else {
                    arg.clone()
                }
            })
            .collect();
        let before = snapshot(fixture.path());
        let mut command = Command::new(binary);
        command
            .args(&args)
            .current_dir(fixture.path().join("cwd"))
            .env("LOCALAPPDATA", fixture.path().join("local"))
            .env("APPDATA", fixture.path().join("roaming"))
            .env("USERPROFILE", fixture.path().join("user"))
            .env("TEMP", fixture.path().join("temp"))
            .env("TMP", fixture.path().join("temp"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for key in ["CORAL_CONFIG", "CORAL_DATA_DIR", "CORAL_HOST", "CORAL_PORT"] {
            command.env_remove(key);
        }
        let mut child = OwnedChild(command.spawn().unwrap());
        let pid = child.0.id();
        let started = Instant::now();
        let mut dialogs = Vec::new();
        let mut closed_handle = None;
        let mut error = None;
        let status = loop {
            for window in owned_windows(pid, None) {
                if closed_handle == Some(window.handle) {
                    continue;
                }
                if window.class != "#32770" || window.title != "Coral" || !dialogs.is_empty() {
                    error = Some("Unexpected owned window");
                    break;
                }
                let controls = owned_windows(pid, Some(window.handle));
                let button = controls.iter().find(|control| control.class == "Button");
                let posted = button
                    .is_some_and(|button| unsafe { PostMessageW(button.handle, 0xf5, 0, 0) != 0 });
                closed_handle = Some(window.handle);
                dialogs
                    .push(json!({"window": window, "controls": controls, "close_posted": posted}));
                if !posted {
                    error = Some("Cannot close owned error dialog");
                }
            }
            if error.is_some() || started.elapsed() > Duration::from_secs(10) {
                error.get_or_insert("Owned desktop child timed out");
                child.0.kill().unwrap();
                break child.0.wait().unwrap();
            }
            if let Some(status) = child.0.try_wait().unwrap() {
                break status;
            }
            thread::sleep(Duration::from_millis(20));
        };
        let mut stderr = String::new();
        child
            .0
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        let after = snapshot(fixture.path());
        let passed = error.is_none()
            && status.code() == Some(1)
            && (dialogs.len() == 1) == case.dialog
            && before == after;
        let fixture_path = fixture.path().to_path_buf();
        fixture.close().unwrap();
        println!(
            "DESKTOP_CASE {}",
            json!({"name":case.name,"domain":case.domain,"binary":binary,"argv":args,"pid":pid,"expected_dialog":case.dialog,"expected_exit":1,"exit":status.code(),"dialogs":dialogs,"stderr":stderr,"before":before,"after":after,"error":error,"passed":passed,"fixture":fixture_path,"fixture_removed":!fixture_path.exists(),"elapsed_ms":started.elapsed().as_millis()})
        );
        if !passed {
            failures.push(case.name);
        }
    }
    assert!(
        failures.is_empty(),
        "Desktop contract failures: {failures:?}"
    );
}
