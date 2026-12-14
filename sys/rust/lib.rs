pub mod config;
pub mod content;
pub mod document_ci;
pub mod forms;
pub mod languages;
pub mod markdown;
pub mod mcp;
pub mod relocation;
pub mod runtime;
pub mod search;
pub mod todo_views;
pub mod todos;
pub mod trash;
pub mod vault;
pub mod views;
pub mod web;
pub mod web_operations;
#[cfg(windows)]
mod windows_stamp;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone)]
pub struct Error {
    pub status: u16,
    pub message: String,
    pub details: serde_json::Value,
}

impl Error {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            details: serde_json::json!({}),
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self::new(
            if error.kind() == std::io::ErrorKind::NotFound {
                404
            } else {
                500
            },
            "暂时无法完成操作",
        )
    }
}

pub fn string(value: &serde_json::Value) -> &str {
    value.as_str().unwrap_or("")
}

#[cfg(test)]
mod recovery_tests;
