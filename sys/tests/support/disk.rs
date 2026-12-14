use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

pub fn disk_state(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn walk(root: &Path, directory: &Path, state: &mut BTreeMap<PathBuf, Option<Vec<u8>>>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let relative = path.strip_prefix(root).unwrap().to_path_buf();
            if entry.file_type().unwrap().is_dir() {
                state.insert(relative, None);
                walk(root, &path, state);
            } else {
                state.insert(relative, Some(fs::read(path).unwrap()));
            }
        }
    }
    let mut state = BTreeMap::new();
    walk(root, root, &mut state);
    state
}
