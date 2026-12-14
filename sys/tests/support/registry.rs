use coral::{config::Config, vault::Registry};

pub fn fixture() -> (tempfile::TempDir, Registry) {
    let directory = tempfile::tempdir().unwrap();
    let registry = Registry::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    (directory, registry)
}
