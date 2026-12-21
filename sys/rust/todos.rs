use crate::{
    Error, Result,
    content::{MAX_FILE_BYTES, digest, new_id},
    trash::internal_path,
    vault::{Registry, read_bytes, replace_file_bytes, write_exclusive},
};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TodoItem {
    pub text: String,
    pub completed: bool,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub priority: TodoPriority,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TodoPriority {
    High,
    #[default]
    Medium,
    Low,
}

impl TodoPriority {
    pub fn value(self) -> &'static str {
        match self {
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::High => "高",
            Self::Medium => "中",
            Self::Low => "低",
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TodoFile {
    pub title: String,
    pub items: Vec<TodoItem>,
}

#[derive(Serialize)]
pub struct TodoList {
    pub uri: String,
    pub version: String,
    #[serde(flatten)]
    pub data: TodoFile,
}

fn todo_filename(uri: &str) -> Result<&str> {
    let name = uri
        .strip_prefix("coral://todolists/")
        .ok_or_else(|| Error::new(400, "待办文件 URI 无效"))?;
    let id = name.strip_suffix(".todolist").unwrap_or("");
    if !crate::content::valid_uuid(id) {
        return Err(Error::new(400, "待办文件 URI 无效"));
    }
    Ok(name)
}

impl TodoFile {
    fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty() || self.title.chars().count() > 200 {
            return Err(Error::new(400, "待办标题须为 1 至 200 个字符"));
        }
        if self.items.len() > 1000
            || self
                .items
                .iter()
                .any(|item| item.text.trim().is_empty() || item.text.chars().count() > 2000)
        {
            return Err(Error::new(
                400,
                "最多保存 1000 项待办，每项须为 1 至 2000 个字符",
            ));
        }
        for item in &self.items {
            if let Some(date) = &item.due_date {
                let valid = date.len() == 10
                    && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
                        .is_ok_and(|parsed| parsed.format("%Y-%m-%d").to_string() == *date);
                if !valid {
                    return Err(Error::new(400, "截止日期须为有效的 YYYY-MM-DD 日期"));
                }
            }
        }
        Ok(())
    }

    fn bytes(&self) -> Result<Vec<u8>> {
        self.validate()?;
        let mut bytes = serde_json::to_vec_pretty(self).unwrap();
        bytes.push(b'\n');
        if bytes.len() > MAX_FILE_BYTES {
            return Err(Error::new(413, "待办文件超过大小限制"));
        }
        Ok(bytes)
    }
}

impl Registry {
    fn todos_root(&self) -> Result<PathBuf> {
        internal_path(&self.config.data_dir, "todolists")
    }

    pub fn list_todolists(&self) -> Result<Vec<TodoList>> {
        let root = self.todos_root()?;
        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(error) => return Err(error.into()),
        };
        let mut lists = vec![];
        for entry in entries {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if name.ends_with(".todolist") {
                lists.push(self.read_todolist(&format!("coral://todolists/{name}"))?);
            }
        }
        lists.sort_by(|a, b| a.data.title.cmp(&b.data.title).then(a.uri.cmp(&b.uri)));
        Ok(lists)
    }

    pub fn read_todolist(&self, uri: &str) -> Result<TodoList> {
        let name = todo_filename(uri)?;
        let bytes = read_bytes(&self.todos_root()?, name)?;
        let data: TodoFile =
            serde_json::from_slice(&bytes).map_err(|_| Error::new(400, "待办文件格式无效"))?;
        data.validate()?;
        Ok(TodoList {
            uri: uri.into(),
            version: digest(&bytes),
            data,
        })
    }

    pub fn create_todolist(&self, data: TodoFile) -> Result<TodoList> {
        let bytes = data.bytes()?;
        let root = self.todos_root()?;
        fs::create_dir_all(&root)?;
        let name = format!("{}.todolist", new_id());
        write_exclusive(&root, &name, &bytes)?;
        Ok(TodoList {
            uri: format!("coral://todolists/{name}"),
            version: digest(&bytes),
            data,
        })
    }

    pub fn update_todolist(&self, uri: &str, version: &str, data: TodoFile) -> Result<TodoList> {
        let name = todo_filename(uri)?;
        let bytes = data.bytes()?;
        replace_file_bytes(&self.todos_root()?, name, &bytes, version)?;
        Ok(TodoList {
            uri: uri.into(),
            version: digest(&bytes),
            data,
        })
    }
}
