use crate::{
    Error, Result,
    config::{valid_id, valid_vault_name},
    content::*,
    languages::recovery_error,
    string,
    vault::*,
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

pub fn internal_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':']) {
            return Err(Error::new(400, "无效的内部路径"));
        }
        path.push(part);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(Error::new(400, "不允许访问符号链接"));
        }
    }
    Ok(path)
}
pub fn internal_bytes(root: &Path, relative: &str) -> Result<Vec<u8>> {
    internal_path(root, relative)?;
    let file = open_root(root)?.open(relative)?;
    if !file.metadata()?.is_file() {
        return Err(Error::new(400, "记录无效"));
    }
    let mut bytes = vec![];
    file.take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(Error::new(413, "文档超过 16 MiB 大小限制"));
    }
    Ok(bytes)
}
pub fn read_json(path: &Path) -> Result<Value> {
    let info = fs::symlink_metadata(path)?;
    if !info.is_file() || info.len() > MAX_FILE_BYTES as u64 {
        return Err(Error::new(400, "记录无效"));
    }
    serde_json::from_slice(&fs::read(path)?).map_err(|_| Error::new(400, "记录无效"))
}
pub fn save_json(root: &Path, relative: &str, value: &Value) -> Result<()> {
    internal_path(root, relative)?;
    let directory = parent(relative);
    let cap = open_root(root)?;
    if !directory.is_empty() {
        cap.create_dir_all(directory)?;
    }
    let permissions = match cap.metadata(relative) {
        Ok(metadata) => Some(metadata.permissions()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let temporary = join(directory, &format!("{}.tmp", new_id()));
    let mut bytes = serde_json::to_vec(value).unwrap();
    bytes.push(b'\n');
    write_exclusive(root, &temporary, &bytes)?;
    let result = (|| {
        if let Some(permissions) = permissions {
            cap.set_permissions(&temporary, permissions)?;
        }
        cap.rename(&temporary, &cap, relative)
    })();
    let _ = cap.remove_file(&temporary);
    result?;
    Ok(())
}
pub fn transfer_file(root_path: &Path, from: &str, to: &str, version: &str) -> Result<()> {
    transfer_captured(root_path, from, to, version, |_phase| {
        #[cfg(test)]
        crate::recovery_tests::apply_failure(root_path, _phase)?;
        Ok(())
    })
}
pub(crate) fn transfer_captured(
    root_path: &Path,
    from: &str,
    to: &str,
    version: &str,
    mut phase: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    internal_path(root_path, from)?;
    internal_path(root_path, to)?;
    if digest(&internal_bytes(root_path, from)?) != version {
        return Err(Error::new(409, "文档已被修改，请刷新后重试"));
    }
    let root = open_root(root_path)?;
    if root
        .symlink_metadata(".coral-backups")
        .is_ok_and(|m| !m.is_dir() || m.is_symlink())
    {
        return Err(Error::new(400, "文档备份目录不可用"));
    }
    let holding = join(".coral-backups", &format!("transfer-{}", new_id()));
    root.create_dir_all(&holding)?;
    let held_source = join(&holding, "source");
    let held_target = join(&holding, "target");
    let manifest = join(&holding, "state.json");
    save_json(
        root_path,
        &manifest,
        &json!({"from":from,"to":to,"version":version}),
    )?;
    let matches = |relative: &str| {
        internal_bytes(root_path, relative).is_ok_and(|bytes| digest(&bytes) == version)
    };
    let (mut linked, mut captured) = (false, false);
    let result = (|| {
        root.hard_link(from, &root, to)?;
        linked = true;
        phase("after-link")?;
        root.rename(from, &root, &held_source)?;
        captured = true;
        phase("after-source-capture")?;
        if !matches(&held_source) || !matches(to) || root.symlink_metadata(from).is_ok() {
            return Err(Error::new(409, "移动期间文件被其他程序修改，内容已保留"));
        }
        root.remove_file(&held_source)?;
        Ok(())
    })();
    if result.is_err() {
        if captured && root.hard_link(&held_source, &root, from).is_ok() && matches(&held_source) {
            let _ = root.remove_file(&held_source);
        }
        if linked {
            let _ = phase("before-target-rollback");
        }
        if linked && root.rename(to, &root, &held_target).is_ok() {
            let _ = phase("after-target-capture");
            if matches(&held_target) {
                if !matches(from) {
                    let _ = root.hard_link(&held_target, &root, from);
                }
                if matches(from) {
                    let _ = root.remove_file(&held_target);
                } else {
                    let _ = root.hard_link(&held_target, &root, to);
                }
            } else {
                let _ = root.hard_link(&held_target, &root, to);
            }
        }
    }
    phase("before-holding-cleanup")?;
    let mut retained = vec![];
    for e in root.open_dir(&holding)?.entries()? {
        let name = e?.file_name().to_string_lossy().into_owned();
        if name != "state.json" {
            retained.push(join(&holding, &name));
        }
    }
    if retained.is_empty() {
        root.remove_file(&manifest)?;
        root.remove_dir(&holding)?;
        return result;
    }
    retained.push(manifest);
    let mut error = result
        .err()
        .unwrap_or_else(|| Error::new(500, "文件已移动，但操作记录无法清理"));
    error
        .message
        .push_str(&format!("；保留的恢复路径：{}", retained.join("、")));
    error.details["transfer_recovery"] = json!({"partial":true,"completed":matches(to)&&root.symlink_metadata(from).is_err(),"from":from,"to":to,"retained_paths":retained});
    Err(error)
}
impl Registry {
    pub fn create_named_vault(&self, name: &str, description: &str) -> Result<Vault> {
        let display = name.trim();
        if !valid_display_name(display) {
            return Err(Error::new(
                400,
                "请输入知识库名称，最多 200 字，不能包含控制字符",
            ));
        }
        let candidate = display.to_lowercase();
        let id = if valid_vault_name(&candidate) && candidate != "default" {
            candidate
        } else {
            format!("vault-{}", new_id())
        };
        self.create_vault(&id, description, display)
    }
    pub fn create_vault(&self, name: &str, description: &str, display_name: &str) -> Result<Vault> {
        let name = name.trim().to_lowercase();
        let description = description.trim();
        let display_name = display_name.trim();
        if !valid_vault_name(&name) || name == "default" {
            return Err(Error::new(
                400,
                "仓库名称须以英文字母开头，仅包含英文字母、数字、连字符或下划线，最多 64 字符",
            ));
        }
        if description.encode_utf16().count() > 2000 {
            return Err(Error::new(400, "简介最多 2000 字"));
        }
        if !display_name.is_empty() && !valid_display_name(display_name) {
            return Err(Error::new(400, "知识库名称最多 200 字，不能包含控制字符"));
        }
        if self.vaults()?.iter().any(|v| v.id == name) || self.config.vaults.contains_key(&name) {
            return Err(Error::new(
                409,
                "同名知识库或标识已存在或位于回收站，请使用其他名称",
            ));
        }
        let state_path = self.state_dir(&name)?.join("state.json");
        if state_path.exists() && read_json(&state_path)?["state"] == "trash" {
            return Err(Error::new(409, "同名知识库位于回收站"));
        }
        let base = self.config.data_dir.join("obsdian");
        if let Ok(entries) = fs::read_dir(self.config.data_dir.join(".coral/vault-trash")) {
            for entry in entries {
                let id = entry?.file_name().to_string_lossy().into_owned();
                if let Ok(state) = self.vault_state(&id)
                    && state["state"] == "trash"
                    && state["source"] == "managed"
                    && Path::new(string(&state["root"])) == base.join(&name)
                {
                    return Err(Error::new(409, "同名知识库位于回收站"));
                }
            }
        }
        fs::create_dir_all(&base)?;
        let root = base.join(&name);
        fs::create_dir(&root).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                Error::new(409, "同名仓库目录已存在，请使用其他名称")
            } else {
                e.into()
            }
        })?;
        open_root(&root)?.create_dir(".obsidian")?;
        let mut manifest = json!({"id":name,"description":description});
        if !display_name.is_empty() {
            manifest["name"] = display_name.into();
        }
        save_json(&root, ".coral-vault.json", &manifest)?;
        let _ = fs::remove_file(state_path);
        Ok(Vault {
            id: name.clone(),
            name: if display_name.is_empty() {
                name
            } else {
                display_name.into()
            },
            description: description.into(),
            root,
        })
    }
    pub fn state_dir(&self, id: &str) -> Result<PathBuf> {
        if !valid_id(id) {
            return Err(Error::new(400, "知识库标识无效"));
        }
        internal_path(&self.config.data_dir, &format!(".coral/vault-trash/{id}"))
    }
    pub fn vault_state(&self, id: &str) -> Result<Value> {
        let mut state = read_json(&self.state_dir(id)?.join("state.json"))?;
        if state["id"] != id
            || !["managed", "external"].contains(&string(&state["source"]))
            || !["trash", "removed"].contains(&string(&state["state"]))
        {
            return Err(Error::new(400, "知识库回收记录无效"));
        }
        if state["source"] == "managed" {
            let directory = string(&state["directory"]);
            let directory = if directory.is_empty() {
                Path::new(string(&state["root"]))
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(id)
            } else {
                directory
            };
            if !valid_vault_name(directory) {
                return Err(Error::new(400, "知识库回收目录无效"));
            }
            state["root"] = self
                .config
                .data_dir
                .join("obsdian")
                .join(directory)
                .to_string_lossy()
                .to_string()
                .into();
        }
        Ok(state)
    }
    pub fn delete_vault(&self, id: &str, version: &str) -> Result<Value> {
        let vault = self
            .vaults()?
            .into_iter()
            .find(|v| v.id == id)
            .ok_or_else(|| Error::new(404, "知识库不存在"))?;
        if version.is_empty() || json_digest(&vault) != version {
            return Err(Error::new(409, "知识库信息已变化，请刷新后重试"));
        }
        let external = self.config.vaults.contains_key(id);
        if !external {
            let info = fs::symlink_metadata(&vault.root)?;
            if !info.is_dir() || info.file_type().is_symlink() {
                return Err(Error::new(400, "不能移动符号链接形式的知识库"));
            }
            let target = vault.root.canonicalize()?;
            for other in self.vaults()? {
                if other.id != id
                    && other
                        .root
                        .canonicalize()
                        .is_ok_and(|p| p.starts_with(&target))
                {
                    return Err(Error::new(
                        400,
                        "该知识库包含其他已注册知识库，请先移除其注册",
                    ));
                }
            }
        }
        let mut state = json!({"id":id,"name":vault.name,"description":vault.description,"root":vault.root,"source":if external{"external"}else{"managed"},"state":"trash","deleted_at":chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Nanos,true)});
        if !external {
            state["directory"] = vault
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_string()
                .into();
        }
        let dir = self.state_dir(id)?;
        fs::create_dir_all(&dir)?;
        save_json(&dir, "state.json", &state)?;
        if !external && let Err(e) = fs::rename(&vault.root, dir.join("content")) {
            let _ = fs::remove_file(dir.join("state.json"));
            return Err(e.into());
        }
        Ok(json!({"scope":"vault","vault_id":id,"version":json_digest(&state)}))
    }
    pub fn restore_vault(&self, id: &str, version: &str, purge: bool) -> Result<()> {
        let mut state = self
            .vault_state(id)
            .map_err(|_| Error::new(404, "知识库回收记录不存在"))?;
        if state["state"] != "trash" {
            return Err(Error::new(404, "知识库回收记录不存在"));
        }
        if version.is_empty() || json_digest(&state) != version {
            return Err(Error::new(409, "回收记录已变化，请刷新后重试"));
        }
        let dir = self.state_dir(id)?;
        if purge {
            if state["source"] == "managed" {
                if fs::symlink_metadata(dir.join("content"))
                    .is_ok_and(|m| m.file_type().is_symlink())
                {
                    return Err(Error::new(400, "知识库回收内容无效"));
                }
                if dir.join("content").exists() {
                    open_root(&dir)?.remove_dir_all("content")?;
                }
            }
            state["state"] = "removed".into();
            return save_json(&dir, "state.json", &state);
        }
        let original = PathBuf::from(string(&state["root"]));
        if state["source"] == "external" {
            if self
                .config
                .vaults
                .get(id)
                .is_none_or(|v| v.path != original)
            {
                return Err(Error::new(409, "知识库配置已变化，请先恢复原配置"));
            }
        } else if dir.join("content").exists() {
            let info = fs::symlink_metadata(dir.join("content"))?;
            if !info.is_dir() || info.file_type().is_symlink() {
                return Err(Error::new(400, "知识库回收内容无效"));
            }
            if fs::symlink_metadata(&original).is_ok() {
                return Err(Error::new(409, "原知识库目录已存在，请先移走后再恢复"));
            }
            fs::create_dir_all(original.parent().unwrap())?;
            fs::rename(dir.join("content"), original)?;
        } else if !original.exists() {
            return Err(Error::new(404, "知识库文件不存在，无法恢复"));
        }
        fs::remove_file(dir.join("state.json"))?;
        Ok(())
    }
    pub fn transfer_batch(
        &self,
        vault: &Vault,
        moves: &[(String, String, String)],
        op: &str,
    ) -> Result<()> {
        self.transfer_batch_with(vault, moves, op, |from, to, version| {
            transfer_file(&vault.root, from, to, version)
        })
    }
    pub(crate) fn transfer_batch_with(
        &self,
        vault: &Vault,
        moves: &[(String, String, String)],
        op: &str,
        mut transfer: impl FnMut(&str, &str, &str) -> Result<()>,
    ) -> Result<()> {
        let root = open_root(&vault.root)?;
        for (_, to, _) in moves {
            internal_path(&vault.root, to)?;
            if root.symlink_metadata(to).is_ok() {
                return Err(Error::new(409, "目标位置已有同名内容，操作未完成"));
            }
            let p = parent(to);
            if !p.is_empty() {
                root.create_dir_all(p)?;
            }
            if collision(&vault.root, p, filename(to), "")? {
                return Err(Error::new(409, "目标位置已有同名内容，操作未完成"));
            }
        }
        let mut completed = vec![];
        let result = (|| {
            for (from, to, version) in moves {
                #[cfg(test)]
                crate::recovery_tests::apply_failure(&vault.root, "before-transfer")?;
                transfer(from, to, version)?;
                completed.push((from.as_str(), to.as_str(), version.as_str()));
            }
            #[cfg(test)]
            crate::recovery_tests::apply_failure(&vault.root, "after-transfers")?;
            for (_, to, version) in moves {
                if digest(&internal_bytes(&vault.root, to)?) != *version {
                    return Err(Error::new(409, "操作期间文件被其他程序修改，内容已保留"));
                }
            }
            Ok(())
        })();
        let Err(error) = result else {
            return Ok(());
        };
        let mut conflicts = vec![];
        let mut transfers = vec![];
        let mut retain = |error: &Error| {
            if let Some(details) = error.details.get("transfer_recovery") {
                transfers.push(details.clone());
                if let Some(paths) = details["retained_paths"].as_array() {
                    for path in paths {
                        let path = string(path);
                        conflicts.push(json!({"uri":resource_uri(&vault.id,path),"reason":format!("并发内容或操作记录已保留，请检查恢复路径：{path}")}));
                    }
                }
            }
        };
        retain(&error);
        let mut rollback_conflicts = vec![];
        for (from, to, version) in completed.into_iter().rev() {
            if let Err(error) = transfer(to, from, version) {
                retain(&error);
                rollback_conflicts.push(json!({"uri":resource_uri(&vault.id,to),"reason":format!("文件已变化或原位置被占用，未自动恢复：{}",error.message)}));
            }
        }
        conflicts.extend(rollback_conflicts);
        let mut error = recovery_error(
            error,
            op,
            conflicts,
            moves
                .iter()
                .map(|m| resource_uri(&vault.id, &m.0))
                .collect(),
        );
        if !transfers.is_empty() {
            error.details["recovery"]["transfers"] = json!(transfers);
        }
        Err(error)
    }

    pub fn delete(
        &self,
        uri: &str,
        version: &str,
        note_version: &str,
        directory: bool,
    ) -> Result<Value> {
        let mut entry = self.entry(uri)?;
        if directory != (entry.kind == "directory") {
            return Err(Error::new(400, "资源类型不匹配"));
        }
        if version.is_empty() || version != entry.version {
            return Err(Error::new(409, "内容已修改，请刷新后重试"));
        }
        let vault = self.vault(&entry.vault_id)?;
        let mut members = vec![];
        if directory {
            let target = secure_path(&vault.root, &entry.relative, true)?;
            for other in self.vaults()? {
                if other
                    .root
                    .canonicalize()
                    .is_ok_and(|p| p.starts_with(&target))
                {
                    return Err(Error::new(
                        400,
                        "不能删除知识库根目录或包含其他知识库的目录",
                    ));
                }
            }
        } else {
            let family = self.family(uri)?;
            if !note_version.is_empty() && note_version != family.signature() {
                return Err(Error::new(409, "笔记的语言版本已变化，请刷新后重试"));
            }
            if !family.issue.is_empty() {
                return Err(Error::new(409, family.issue));
            }
            entry.relative = family.primary.relative;
            members = family.versions;
        }
        let root = open_root(&vault.root)?;
        if root
            .symlink_metadata(".trash")
            .is_ok_and(|m| !m.is_dir() || m.is_symlink())
        {
            return Err(Error::new(400, "知识库回收站不可用"));
        }
        let id = new_id();
        let batch = format!(".trash/{id}");
        root.create_dir_all(&batch)?;
        let mut record = json!({"path":entry.relative,"kind":if directory{"directory"}else{"file"},"deleted_at":chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Nanos,true)});
        if members.len() > 1 {
            record["members"] = json!(members.iter().map(|d| &d.relative).collect::<Vec<_>>());
        }
        save_json(&vault.root, &join(&batch, ".coral-trash.json"), &record)?;
        if directory {
            if self.entry(uri)?.version != version {
                return Err(Error::new(409, "文件夹内容已修改，请刷新后重试"));
            }
            let to = join(&batch, &entry.relative);
            root.create_dir_all(parent(&to))?;
            root.rename(&entry.relative, &root, &to)?;
        } else {
            let moves = members
                .iter()
                .map(|d| {
                    (
                        d.relative.clone(),
                        join(&batch, &d.relative),
                        d.version.clone(),
                    )
                })
                .collect::<Vec<_>>();
            if let Err(e) = self.transfer_batch(&vault, &moves, &id) {
                self.sync_trash_record(&vault, &id, &record)?;
                return Err(e);
            }
        }
        let (_, _, version, _) = self.trash_batch(&vault.id, &id)?;
        Ok(json!({"scope":"item","vault_id":vault.id,"entry_id":id,"version":version}))
    }
    pub fn trash_batch(
        &self,
        id: &str,
        batch_id: &str,
    ) -> Result<(Vault, Value, String, Vec<String>)> {
        if !valid_uuid(batch_id) {
            return Err(Error::new(400, "回收记录无效"));
        }
        let vault = self.vault(id)?;
        let batch = format!(".trash/{batch_id}");
        let path = internal_path(&vault.root, &batch)?;
        if !path.is_dir() {
            return Err(Error::new(404, "回收记录不存在或无效"));
        }
        let record = read_json(&path.join(".coral-trash.json"))?;
        let kind = string(&record["kind"]);
        if kind != "file" && kind != "directory" {
            return Err(Error::new(400, "回收记录类型无效"));
        }
        let paths: Vec<String> = if let Some(members) = record["members"].as_array() {
            if members.len() > 2 || kind != "file" {
                return Err(Error::new(400, "语言版本回收记录无效"));
            }
            members.iter().map(|v| string(v).into()).collect()
        } else {
            vec![string(&record["path"]).into()]
        };
        let mut seen = HashSet::new();
        for relative in &paths {
            if !seen.insert(relative.to_lowercase()) {
                return Err(Error::new(400, "语言版本回收记录无效"));
            }
            let item = secure_path(&path, relative, true)?;
            let info = fs::symlink_metadata(item)?;
            if kind == "file" && !info.is_file() || kind == "directory" && !info.is_dir() {
                return Err(Error::new(400, "回收记录类型无效"));
            }
        }
        if !paths.iter().any(|s| s == string(&record["path"])) {
            return Err(Error::new(400, "语言版本回收记录无效"));
        }
        let version = snapshot(&path, "")?.0;
        Ok((vault, record, version, paths))
    }
    pub fn list_trash(&self, filter: &str) -> Result<Value> {
        let (mut items, mut vaults, mut skipped) = (vec![], vec![], 0);
        for vault in self.vaults()? {
            if !filter.is_empty() && filter != vault.id {
                continue;
            }
            let trash = vault.root.join(".trash");
            if fs::symlink_metadata(&trash).is_err() {
                continue;
            }
            if internal_path(&vault.root, ".trash").is_err() {
                skipped += 1;
                continue;
            }
            let entries = match fs::read_dir(trash) {
                Ok(e) => e,
                Err(_) => {
                    skipped += 1;
                    continue;
                }
            };
            for e in entries {
                let e = e?;
                let id = e.file_name().to_string_lossy().into_owned();
                match self.trash_batch(&vault.id,&id){
                    Ok((_,record,version,_))=>items.push(json!({"id":id,"vault_id":vault.id,"vault_name":vault.name,"path":record["path"],"uri":resource_uri(&vault.id,string(&record["path"])),"kind":record["kind"],"deleted_at":record["deleted_at"],"version":version})),
                    Err(_)=>skipped+=1
                }
            }
        }
        if let Ok(entries) = fs::read_dir(self.config.data_dir.join(".coral/vault-trash")) {
            for e in entries {
                let id = e?.file_name().to_string_lossy().into_owned();
                if !filter.is_empty() && filter != id {
                    continue;
                }
                match self.vault_state(&id){
                    Ok(state) if state["state"]=="trash"=>vaults.push(json!({"id":state["id"],"name":state["name"],"uri":resource_uri(&id,""),"external":state["source"]=="external","deleted_at":state["deleted_at"],"version":json_digest(&state)})),
                    Ok(_)=>{},Err(_)=>skipped+=1
                }
            }
        }
        items.sort_by(|a, b| {
            string(&b["deleted_at"])
                .cmp(string(&a["deleted_at"]))
                .then_with(|| string(&a["id"]).cmp(string(&b["id"])))
        });
        vaults.sort_by(|a, b| {
            format!("{}{}", string(&b["deleted_at"]), string(&b["id"])).cmp(&format!(
                "{}{}",
                string(&a["deleted_at"]),
                string(&a["id"])
            ))
        });
        let version = json_digest(&json!({"items":items,"vaults":vaults}));
        Ok(json!({"items":items,"vaults":vaults,"skipped":skipped,"version":version}))
    }
    fn sync_trash_record(&self, vault: &Vault, id: &str, record: &Value) -> Result<()> {
        let batch = format!(".trash/{id}");
        let mut remaining = vec![];
        let paths: Vec<_> = record["members"]
            .as_array()
            .map(|m| m.iter().map(|v| string(v).to_string()).collect())
            .unwrap_or_else(|| vec![string(&record["path"]).into()]);
        for relative in &paths {
            if internal_path(&vault.root, &join(&batch, relative))?.exists() {
                remaining.push(relative.clone());
            }
        }
        let mut record = record.clone();
        if !remaining.is_empty() {
            record["path"] = remaining[0].clone().into();
            if record.get("members").is_some() {
                record["members"] = json!(remaining);
            }
            save_json(&vault.root, &join(&batch, ".coral-trash.json"), &record)?;
        } else {
            let cap = open_root(&vault.root)?;
            cap.remove_file(join(&batch, ".coral-trash.json"))?;
            for relative in &paths {
                remove_empty_parents(&cap, parent(&join(&batch, relative)), &batch);
            }
        }
        Ok(())
    }
    pub fn restore_trash(
        &self,
        id: &str,
        batch_id: &str,
        version: &str,
        purge: bool,
    ) -> Result<()> {
        let (vault, record, current, paths) = self.trash_batch(id, batch_id)?;
        if version.is_empty() || version != current {
            return Err(Error::new(409, "回收内容已变化，请刷新后重试"));
        }
        let batch = format!(".trash/{batch_id}");
        let root = open_root(&vault.root)?;
        if purge {
            root.remove_dir_all(&batch)?;
            return Ok(());
        }
        for relative in &paths {
            let target = secure_path(&vault.root, relative, false)?;
            if fs::symlink_metadata(target).is_ok()
                || vault.root.join(parent(relative)).is_dir()
                    && collision(&vault.root, parent(relative), filename(relative), "")?
            {
                return Err(Error::new(
                    409,
                    "原位置已有同名内容，请先重命名或移走后再恢复",
                ));
            }
        }
        if record["kind"] == "directory" {
            let target = string(&record["path"]);
            if !parent(target).is_empty() {
                root.create_dir_all(parent(target))?;
            }
            root.rename(join(&batch, target), &root, target)?;
        } else {
            let moves = paths
                .iter()
                .map(|relative| {
                    let from = join(&batch, relative);
                    let hash = digest(&internal_bytes(&vault.root, &from)?);
                    Ok((from, relative.clone(), hash))
                })
                .collect::<Result<Vec<_>>>()?;
            if let Err(e) = self.transfer_batch(&vault, &moves, batch_id) {
                self.sync_trash_record(&vault, batch_id, &record)?;
                return Err(e);
            }
        }
        root.remove_file(join(&batch, ".coral-trash.json"))?;
        for relative in &paths {
            remove_empty_parents(&root, parent(&join(&batch, relative)), &batch);
        }
        let _ = root.remove_dir(&batch);
        Ok(())
    }
    pub fn empty_trash(&self, filter: &str, version: &str) -> Result<()> {
        let listing = self.list_trash(filter)?;
        if version.is_empty() || listing["version"] != version {
            return Err(Error::new(409, "回收站已变化，请刷新后重试"));
        }
        for item in listing["items"].as_array().unwrap() {
            self.restore_trash(
                string(&item["vault_id"]),
                string(&item["id"]),
                string(&item["version"]),
                true,
            )?;
        }
        for vault in listing["vaults"].as_array().unwrap() {
            self.restore_vault(string(&vault["id"]), string(&vault["version"]), true)?;
        }
        Ok(())
    }
}
fn remove_empty_parents(root: &cap_std::fs::Dir, directory: &str, batch: &str) {
    let mut current = directory;
    while current == batch || current.starts_with(&format!("{batch}/")) {
        if root.remove_dir(current).is_err() {
            break;
        }
        current = parent(current);
    }
}
fn valid_display_name(name: &str) -> bool {
    !name.is_empty() && name.encode_utf16().count() <= 200 && !name.chars().any(char::is_control)
}
