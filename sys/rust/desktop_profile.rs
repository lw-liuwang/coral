use coral::config::{Config, absolute};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Default)]
pub struct Options {
    pub profile_dir: Option<PathBuf>,
    pub config: Option<PathBuf>,
    pub data_dir: Option<PathBuf>,
    pub configure: bool,
    pub quit: bool,
    pub no_open: bool,
    pub version: bool,
}

impl Options {
    pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let mut options = Self::default();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--configure" => options.configure = true,
                "--quit" => options.quit = true,
                "--no-open" => options.no_open = true,
                "--version" => options.version = true,
                "--profile-dir" | "--config" | "--data-dir" => {
                    let value = args
                        .next()
                        .filter(|value| !value.is_empty())
                        .ok_or_else(|| format!("{arg} requires a path"))?;
                    let path = absolute(Path::new(&value)).map_err(|error| error.to_string())?;
                    match arg.as_str() {
                        "--profile-dir" => options.profile_dir = Some(path),
                        "--config" => options.config = Some(path),
                        _ => options.data_dir = Some(path),
                    }
                }
                _ => return Err(format!("Unknown argument: {arg}")),
            }
        }
        if options.config.is_some() && options.data_dir.is_some() {
            return Err("Choose a configuration file or a data folder, not both.".into());
        }
        if options.configure && options.quit {
            return Err("--configure and --quit cannot be used together.".into());
        }
        Ok(options)
    }
}

#[derive(Deserialize, Serialize)]
pub struct Profile {
    pub config: PathBuf,
}

pub fn read_profile(directory: &Path) -> Result<Option<Profile>, String> {
    let bytes = match fs::read(directory.join("desktop.json")) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let profile: Profile = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if !profile.config.is_absolute() {
        return Err("The desktop configuration path must be absolute.".into());
    }
    Ok(Some(profile))
}

fn write_new(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())
        .map_err(|error| error.to_string())?;
    serde_json::to_writer_pretty(&mut file, value).map_err(|error| error.to_string())?;
    file.write_all(b"\n").map_err(|error| error.to_string())?;
    file.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    match file.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub fn configure(
    directory: &Path,
    config_path: Option<&Path>,
    data_dir: Option<&Path>,
    default_data_dir: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<Profile, String> {
    if let Some(profile) = read_profile(directory)? {
        Config::load(Some(profile.config.clone())).map_err(|error| error.to_string())?;
        return Ok(profile);
    }
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let config = if let Some(path) = config_path {
        if !path.is_file() {
            return Err("Select an existing configuration file.".into());
        }
        absolute(path).map_err(|error| error.to_string())?
    } else {
        let path = directory.join("config.yaml");
        if !path.exists() {
            let data_dir = match data_dir {
                Some(path) => path.to_path_buf(),
                None => default_data_dir()?,
            };
            let config = Config {
                data_dir: absolute(&data_dir).map_err(|error| error.to_string())?,
                ..Config::default()
            };
            write_new(&path, &config)?;
        }
        path
    };
    Config::load(Some(config.clone())).map_err(|error| error.to_string())?;
    write_new(&directory.join("desktop.json"), &Profile { config })?;
    read_profile(directory)?.ok_or_else(|| "Cannot read the desktop profile.".into())
}
