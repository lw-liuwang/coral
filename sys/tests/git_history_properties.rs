use coral::{config::Config, content::resource_uri, vault::Registry};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
};

fn git_output(root: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args([
            "-c",
            "user.name=Coral test",
            "-c",
            "user.email=coral-test@local",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.autocrlf=false",
        ])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .current_dir(root)
        .output()
        .unwrap()
}

fn git(root: &Path, args: &[&str]) -> Vec<u8> {
    let output = git_output(root, args);
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

fn git_state(root: &Path) -> Option<BTreeMap<PathBuf, Vec<u8>>> {
    if !root.join(".git").exists() {
        return None;
    }
    let mut files = BTreeMap::new();
    let mut pending = vec![PathBuf::from(".git")];
    while let Some(relative) = pending.pop() {
        for entry in fs::read_dir(root.join(&relative)).unwrap() {
            let entry = entry.unwrap();
            let path = relative.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                pending.push(path);
            } else {
                files.insert(path, fs::read(entry.path()).unwrap());
            }
        }
    }
    Some(files)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RepositoryState {
    Absent,
    UnbornWithoutIndex,
    UnbornWithIndex,
    MixedChanges,
    PartialUnrelated,
}

fn exercise_operations(state: RepositoryState) {
    for vault_id in ["default", "managed"] {
        for name in ["Note", "Two words", "中文😀"] {
            let directory = tempfile::tempdir().unwrap();
            let registry = Registry::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let vault = if vault_id == "default" {
                registry.vault(vault_id).unwrap()
            } else {
                registry.create_vault(vault_id, "", "Managed").unwrap()
            };
            let root = &vault.root;
            fs::create_dir(root.join("notes")).unwrap();
            fs::create_dir(root.join("moved")).unwrap();
            let source = format!("notes/{name}.md");
            let expected_source = b"Original source.\r\n";
            fs::write(root.join(&source), expected_source).unwrap();
            for path in ["staged.md", "unstaged.md", "partial.md"] {
                fs::write(root.join(path), "Committed user bytes.\r\n").unwrap();
            }
            if state != RepositoryState::Absent {
                git(root, &["init", "-q"]);
                git(root, &["config", "--local", "commit.gpgsign", "false"]);
                git(root, &["config", "--local", "core.autocrlf", "false"]);
                let hooks = root.join(".git/empty-hooks");
                fs::create_dir(&hooks).unwrap();
                git(
                    root,
                    &[
                        "config",
                        "--local",
                        "core.hooksPath",
                        hooks.to_str().unwrap(),
                    ],
                );
                if state != RepositoryState::UnbornWithoutIndex {
                    git(
                        root,
                        &[
                            "add",
                            "--",
                            &source,
                            "staged.md",
                            "unstaged.md",
                            "partial.md",
                        ],
                    );
                }
                if matches!(
                    state,
                    RepositoryState::MixedChanges | RepositoryState::PartialUnrelated
                ) {
                    git(root, &["commit", "-q", "-m", "Initial fixture"]);
                }
            }
            match state {
                RepositoryState::MixedChanges => {
                    fs::write(root.join("staged.md"), "Staged user bytes.\r\n").unwrap();
                    git(root, &["add", "--", "staged.md"]);
                    fs::write(root.join("unstaged.md"), "Unstaged user bytes.\r\n").unwrap();
                }
                RepositoryState::PartialUnrelated => {
                    fs::write(
                        root.join("partial.md"),
                        "Staged bytes.\r\nKeep this line.\r\n",
                    )
                    .unwrap();
                    git(root, &["add", "--", "partial.md"]);
                    fs::write(
                        root.join("partial.md"),
                        "Staged bytes.\r\nUnstaged bytes on the same file.\r\n",
                    )
                    .unwrap();
                    assert_eq!(
                        git(root, &["show", ":partial.md"]),
                        b"Staged bytes.\r\nKeep this line.\r\n"
                    );
                    assert!(!git(root, &["diff", "--cached", "--", "partial.md"]).is_empty());
                    assert!(!git(root, &["diff", "--", "partial.md"]).is_empty());
                }
                RepositoryState::Absent
                | RepositoryState::UnbornWithoutIndex
                | RepositoryState::UnbornWithIndex => {}
            }
            let user_bytes = ["staged.md", "unstaged.md", "partial.md"]
                .map(|path| (path, fs::read(root.join(path)).unwrap()));
            let before = git_state(root);
            let ignore = fs::read(root.join(".gitignore")).ok();
            let assert_preserved = |operation: &str| {
                let context = format!("{state:?}, {vault_id}, {name}, {operation}");
                assert_eq!(git_state(root), before, "{context}: changed Git metadata");
                assert_eq!(fs::read(root.join(".gitignore")).ok(), ignore, "{context}");
                for (path, expected) in &user_bytes {
                    assert_eq!(&fs::read(root.join(path)).unwrap(), expected, "{context}");
                }
            };
            let uri = resource_uri(vault_id, &source);
            let renamed_name = format!("Renamed {name}.md");
            let renamed = format!("notes/{renamed_name}");
            let entry = registry.entry(&uri).unwrap();
            registry
                .rename(&uri, &renamed_name, &entry.version, "", false)
                .unwrap();
            assert!(!root.join(&source).exists());
            assert_eq!(fs::read(root.join(&renamed)).unwrap(), expected_source);
            assert_preserved("rename");

            let uri = resource_uri(vault_id, &renamed);
            let entry = registry.entry(&uri).unwrap();
            let destination = format!("moved/{renamed_name}");
            registry
                .relocate(&uri, &destination, &entry.version, "", false, false)
                .unwrap();
            assert!(!root.join(&renamed).exists());
            assert_eq!(fs::read(root.join(&destination)).unwrap(), expected_source);
            assert_preserved("move");

            let uri = resource_uri(vault_id, &destination);
            let entry = registry.entry(&uri).unwrap();
            let receipt = registry.delete(&uri, &entry.version, "", false).unwrap();
            assert!(!root.join(&destination).exists());
            assert_preserved("delete");

            registry
                .restore_trash(
                    vault_id,
                    receipt["entry_id"].as_str().unwrap(),
                    receipt["version"].as_str().unwrap(),
                    false,
                )
                .unwrap();
            assert_eq!(fs::read(root.join(&destination)).unwrap(), expected_source);
            assert_preserved("restore");
        }
    }
}

#[test]
fn generated_writes_do_not_create_git_in_fresh_vaults() {
    exercise_operations(RepositoryState::Absent);
}

#[test]
fn generated_writes_preserve_unborn_repositories_without_an_index() {
    exercise_operations(RepositoryState::UnbornWithoutIndex);
}

#[test]
fn generated_writes_preserve_unborn_repositories_with_an_index() {
    exercise_operations(RepositoryState::UnbornWithIndex);
}

#[test]
fn generated_writes_preserve_committed_staged_and_unstaged_changes() {
    exercise_operations(RepositoryState::MixedChanges);
}

#[test]
fn generated_writes_preserve_partial_staging() {
    exercise_operations(RepositoryState::PartialUnrelated);
}
