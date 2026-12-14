#[path = "../rust/desktop_profile.rs"]
mod desktop_profile;

use coral::config::Config;
use desktop_profile::{Options, configure, read_profile};
use std::fs;

#[test]
fn desktop_uses_a_separate_data_folder_and_keeps_it_when_reconfigured() {
    let root = tempfile::tempdir().unwrap();
    let profile_dir = root.path().join("profile");
    let data_dir = root.path().join("Documents/Coral");
    let profile = configure(&profile_dir, None, None, || Ok(data_dir.clone())).unwrap();
    let config = Config::load(Some(profile.config.clone())).unwrap();
    assert_eq!(config.data_dir, data_dir);
    assert_eq!(config.server.host, "127.0.0.1");
    let before = fs::read(&profile.config).unwrap();
    let another_dir = root.path().join("another-data");
    configure(&profile_dir, None, Some(&another_dir), || {
        panic!("default data folder must not be read")
    })
    .unwrap();
    assert_eq!(fs::read(&profile.config).unwrap(), before);
    assert_eq!(
        read_profile(&profile_dir).unwrap().unwrap().config,
        profile.config
    );
    assert!(!another_dir.exists());
}

#[test]
fn desktop_keeps_existing_configuration_paths_and_relative_external_vaults() {
    let root = tempfile::tempdir().unwrap();
    let config_dir = root.path().join("original");
    fs::create_dir(&config_dir).unwrap();
    let config_path = config_dir.join("config.yaml");
    let source = "data_dir: notes\nvaults:\n  project:\n    path: external\n";
    fs::write(&config_path, source).unwrap();
    let profile_dir = root.path().join("profile");
    let profile = configure(&profile_dir, Some(&config_path), None, || {
        panic!("default data folder must not be read")
    })
    .unwrap();
    let config = Config::load(Some(profile.config.clone())).unwrap();
    assert_eq!(profile.config, config_path);
    assert_eq!(config.data_dir, config_dir.join("notes"));
    assert_eq!(config.vaults["project"].path, config_dir.join("external"));
    assert_eq!(fs::read_to_string(&config_path).unwrap(), source);
    assert!(!profile_dir.join("config.yaml").exists());
}

#[test]
fn desktop_does_not_replace_an_invalid_or_partial_existing_profile() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("desktop.json");
    for source in ["{", r#"{"config":"relative.yaml"}"#] {
        fs::write(&path, source).unwrap();
        assert!(
            configure(root.path(), None, None, || panic!(
                "default data folder must not be read"
            ))
            .is_err()
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
    }
}

#[test]
fn desktop_preserves_an_existing_config_before_the_profile_was_created() {
    let root = tempfile::tempdir().unwrap();
    let config = root.path().join("config.yaml");
    let source = "data_dir: existing\nserver:\n  port: 8345\n";
    fs::write(&config, source).unwrap();
    let profile = configure(root.path(), None, None, || {
        panic!("default data folder must not be read")
    })
    .unwrap();
    assert_eq!(profile.config, config);
    assert_eq!(fs::read_to_string(&config).unwrap(), source);
    assert_eq!(Config::load(Some(config)).unwrap().server.port, 8345);
}

#[test]
fn desktop_cli_rejects_ambiguous_or_incomplete_arguments() {
    for args in [
        vec!["--data-dir"],
        vec!["--profile-dir", ""],
        vec!["--config", "original.yaml", "--data-dir", "notes"],
        vec!["--configure", "--quit"],
        vec!["--unknown"],
    ] {
        assert!(Options::parse(args.into_iter().map(str::to_owned)).is_err());
    }
    let options = Options::parse(["--configure", "--no-open"].map(str::to_owned)).unwrap();
    assert!(options.configure && options.no_open);
}

#[test]
fn desktop_rejects_a_missing_selected_configuration_file() {
    let root = tempfile::tempdir().unwrap();
    let profile_dir = root.path().join("profile");
    assert!(
        configure(
            &profile_dir,
            Some(&root.path().join("missing.yaml")),
            None,
            || { panic!("default data folder must not be read") }
        )
        .is_err()
    );
    assert!(!profile_dir.join("desktop.json").exists());
    assert!(!profile_dir.join("config.yaml").exists());
}
