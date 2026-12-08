use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    env,
    path::{Path, PathBuf},
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
}
impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".into(),
            port: 8300,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct SearchConfig {
    pub results_per_page: usize,
}
impl Default for SearchConfig {
    fn default() -> Self {
        Self {
            results_per_page: 20,
        }
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct VaultConfig {
    pub name: String,
    pub description: String,
    pub path: PathBuf,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct Config {
    pub server: ServerConfig,
    pub data_dir: PathBuf,
    pub vaults: BTreeMap<String, VaultConfig>,
    pub search: SearchConfig,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            server: ServerConfig::default(),
            data_dir: PathBuf::from("."),
            vaults: BTreeMap::new(),
            search: SearchConfig::default(),
        }
    }
}

pub fn absolute(path: &Path) -> Result<PathBuf> {
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        env::current_dir()?.join(path)
    };
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            _ => out.push(c),
        }
    }
    Ok(out)
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn valid_vault_name(id: &str) -> bool {
    id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'_')
}

impl Config {
    pub fn load(explicit: Option<PathBuf>) -> Result<Self> {
        let explicit = explicit.or_else(|| {
            env::var_os("CORAL_CONFIG")
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        });
        let source = env::current_dir()?.join("Cargo.toml").is_file();
        let filename = absolute(&explicit.clone().unwrap_or_else(|| {
            if source {
                PathBuf::from("config.yaml")
            } else {
                let exe = env::current_exe().unwrap_or_default();
                let parent = exe.parent().unwrap_or(Path::new("."));
                if parent.file_name().is_some_and(|s| s == "dist")
                    && parent
                        .parent()
                        .is_some_and(|p| p.join("Cargo.toml").is_file())
                {
                    parent.parent().unwrap().join("config.yaml")
                } else {
                    parent.join("config.yaml")
                }
            }
        }))?;
        let base = filename.parent().unwrap();
        let data_dir = if explicit.is_some() || base.join("Cargo.toml").is_file() {
            base.parent().unwrap_or(base).to_path_buf()
        } else {
            base.to_path_buf()
        };
        let mut config = Self {
            data_dir,
            ..Self::default()
        };
        match std::fs::read_to_string(&filename) {
            Ok(raw) if !raw.trim().is_empty() => {
                let mut data: serde_json::Value = serde_yaml::from_str(&raw)
                    .map_err(|e| Error::new(400, format!("invalid configuration: {e}")))?;
                if !data.is_object() {
                    return Err(Error::new(400, "invalid configuration: expected a mapping"));
                }
                for key in ["server", "search", "vaults"] {
                    if data.get(key).is_some_and(|value| !value.is_object()) {
                        return Err(Error::new(
                            400,
                            format!("invalid configuration: {key} must be a mapping"),
                        ));
                    }
                }
                if let Some(vaults) = data["vaults"].as_object()
                    && vaults.values().any(|value| !value.is_object())
                {
                    return Err(Error::new(
                        400,
                        "invalid configuration: Vault must be a mapping",
                    ));
                }
                if data.get("data_dir").is_none() {
                    data["data_dir"] = config.data_dir.to_string_lossy().to_string().into();
                }
                config = serde_json::from_value(data)
                    .map_err(|e| Error::new(400, format!("invalid configuration: {e}")))?;
            }
            Err(e) if explicit.is_some() || e.kind() != std::io::ErrorKind::NotFound => {
                return Err(e.into());
            }
            _ => {}
        }
        if config.data_dir.as_os_str().is_empty() {
            return Err(Error::new(
                400,
                "invalid data_dir: expected a nonempty path",
            ));
        }
        if config.data_dir.is_relative() {
            config.data_dir = absolute(&base.join(&config.data_dir))?;
        }
        for (id, vault) in &mut config.vaults {
            if !valid_id(id) || id == "default" || vault.path.as_os_str().is_empty() {
                return Err(Error::new(
                    400,
                    format!("invalid Vault configuration: {id}"),
                ));
            }
            if vault.path.is_relative() {
                vault.path = absolute(&base.join(&vault.path))?;
            }
        }
        if let Some(value) = env::var_os("CORAL_DATA_DIR").filter(|s| !s.is_empty()) {
            config.data_dir = absolute(Path::new(&value))?;
        }
        if let Ok(value) = env::var("CORAL_HOST") {
            config.server.host = value;
        }
        if let Ok(value) = env::var("CORAL_PORT") {
            config.server.port = value
                .parse()
                .map_err(|_| Error::new(400, "invalid CORAL_PORT"))?;
        }
        if config.server.host.is_empty()
            || config.server.port == 0
            || !(1..=100).contains(&config.search.results_per_page)
        {
            return Err(Error::new(400, "invalid server or search configuration"));
        }
        Ok(config)
    }
}
