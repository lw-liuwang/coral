use crate::{Error, Result, content::*, string, vault::*};
use serde_json::{Value, json};

impl Registry {
    pub fn create_language(
        &self,
        uri: &str,
        language: &str,
        content: &str,
        version: &str,
        source_language: &str,
        title: &str,
    ) -> Result<Document> {
        self.create_language_with_hook(
            uri,
            language,
            content,
            version,
            (source_language, title),
            || Ok(()),
        )
    }
    pub(crate) fn create_language_with_hook(
        &self,
        uri: &str,
        language: &str,
        content: &str,
        version: &str,
        settings: (&str, &str),
        mut before_replace: impl FnMut() -> Result<()>,
    ) -> Result<Document> {
        let (source_language, title) = settings;
        if !valid_language(language)
            || !source_language.is_empty() && !valid_language(source_language)
        {
            return Err(Error::new(400, "语言必须是 zh 或 en"));
        }
        let family = self.family(uri)?;
        let source = family
            .versions
            .iter()
            .find(|d| d.uri == uri)
            .ok_or_else(|| Error::new(409, "读取期间笔记位置发生变化，请重新打开"))?;
        if version.is_empty() || version != source.version {
            return Err(Error::new(409, "原文已被修改，请重新打开后再添加语言版本"));
        }
        if !family.issue.is_empty() || !source.warning.is_empty() {
            return Err(Error::new(
                409,
                "原文的语言关联或 YAML 属性无效，请修复后再添加语言版本",
            ));
        }
        let source_language = if source_language.is_empty() {
            source.language()
        } else {
            source_language
        };
        if family.grouped && source_language != source.language() {
            return Err(Error::new(409, "原文语言与已保存的语言版本不一致"));
        }
        if language == source_language {
            return Err(Error::new(400, "新增语言必须与原文语言不同"));
        }
        if family.grouped && family.versions.iter().any(|d| d.language() == language) {
            return Err(Error::new(409, "该笔记已有此语言版本，请打开后编辑"));
        }
        let (mut meta, body) = parse_markdown(content)?;
        let title = if title.is_empty() {
            title_for(&meta, &source.title)
        } else {
            title.trim().into()
        };
        if title.is_empty() {
            return Err(Error::new(400, "标题不能为空"));
        }
        let id = if source.grouped() {
            string(&source.metadata["coral_note_id"]).to_string()
        } else {
            new_id()
        };
        let mut source_meta = source.metadata.clone();
        for (key, value) in [
            ("coral_note_id", Value::from(id.clone())),
            ("coral_language", source_language.into()),
            ("coral_primary", (source_language == "zh").into()),
        ] {
            source_meta.insert(key.into(), value);
        }
        for (key, value) in [
            ("title", title.into()),
            ("coral_note_id", id.into()),
            ("coral_language", language.into()),
            ("coral_primary", (language == "zh").into()),
            ("updated", today().into()),
        ] {
            meta.insert(key.into(), value);
        }
        if language == "en" {
            meta.entry("paragraph_indent")
                .or_insert_with(|| "2em".into());
        }
        meta.entry("created").or_insert_with(|| today().into());
        let source_bytes = serialize(&source_meta, &source.body)?;
        let target_bytes = serialize(&meta, &body)?;
        let name = format!(
            "{}.{}.md",
            stem(filename(&family.primary.relative)),
            language
        );
        valid_name(&name, true)?;
        let relative = join(parent(&family.primary.relative), &name);
        let vault = self.vault(&source.vault_id)?;
        secure_path(&vault.root, &relative, false)?;
        if collision(&vault.root, parent(&relative), &name, "")? {
            return Err(Error::new(409, "同名语言版本文件已存在，未覆盖原文件"));
        }
        let op = new_id();
        let backup = join(".coral-backups", &op);
        let root = open_root(&vault.root)?;
        if root
            .symlink_metadata(".coral-backups")
            .is_ok_and(|m| !m.is_dir() || m.is_symlink())
        {
            return Err(Error::new(400, "文档备份目录不可用"));
        }
        root.create_dir_all(&backup)?;
        write_exclusive(
            &vault.root,
            &join(&backup, "original.md"),
            source.raw.as_bytes(),
        )?;
        let mut created = false;
        let result = (|| {
            if self.document(uri)?.version != version {
                return Err(Error::new(409, "原文已被修改，请重新打开后再添加语言版本"));
            }
            write_exclusive(&vault.root, &relative, &target_bytes)?;
            created = true;
            before_replace()?;
            self.replace_bytes(&vault, &source.relative, &source_bytes, version)?;
            for (rel, bytes) in [
                (&source.relative, &source_bytes),
                (&relative, &target_bytes),
            ] {
                if digest(&read_bytes(&vault.root, rel)?) != digest(bytes) {
                    return Err(Error::new(409, "添加语言版本期间文件被其他程序修改"));
                }
            }
            Ok(())
        })();
        if let Err(mut error) = result {
            let mut conflicts = vec![];
            match read_bytes(&vault.root, &source.relative) {
                Ok(bytes) if digest(&bytes) == digest(&source_bytes) => {
                    if self
                        .replace_bytes(
                            &vault,
                            &source.relative,
                            source.raw.as_bytes(),
                            &digest(&source_bytes),
                        )
                        .is_err()
                    {
                        conflicts.push(
                            json!({"uri":uri,"reason":"原文已变化或无法自动恢复，备份已保留"}),
                        );
                    }
                }
                Ok(bytes) if digest(&bytes) == version => {}
                _ => conflicts
                    .push(json!({"uri":uri,"reason":"原文已变化或无法自动恢复，备份已保留"})),
            }
            if created {
                let withdrawn = join(&backup, "withdrawn-language.md");
                if let Err(cleanup) = crate::trash::transfer_file(
                    &vault.root,
                    &relative,
                    &withdrawn,
                    &digest(&target_bytes),
                ) {
                    if let Some(details) = cleanup.details.get("transfer_recovery") {
                        if let Some(previous) = error.details.get("transfer_recovery").cloned() {
                            error.details["source_transfer_recovery"] = previous;
                        }
                        error.details["transfer_recovery"] = details.clone();
                    }
                    conflicts.push(json!({"uri":resource_uri(&vault.id,&relative),"reason":format!("新增版本未完全撤回，请检查原路径 {relative} 和备份路径 {withdrawn}")}));
                }
            }
            return Err(recovery_error(
                error,
                &op,
                conflicts,
                vec![uri.to_string(), resource_uri(&vault.id, &relative)],
            ));
        }
        Ok(self.describe(self.document_at(&vault, &relative)?))
    }
}
pub fn recovery_error(
    mut error: Error,
    op: &str,
    conflicts: Vec<Value>,
    mut affected: Vec<String>,
) -> Error {
    for conflict in &conflicts {
        let uri = conflict["uri"].as_str().unwrap().to_owned();
        if !affected.contains(&uri) {
            affected.push(uri);
        }
    }
    let partial = !conflicts.is_empty() || error.details["transfer_recovery"]["partial"] == true;
    error.message.push_str(if partial {
        "；部分更改未撤回，备份及操作记录已保留"
    } else {
        "；本次操作已撤回"
    });
    error.details["recovery"] =
        json!({"operation_id":op,"partial":partial,"conflicts":conflicts,"affected_uris":affected});
    error
}
