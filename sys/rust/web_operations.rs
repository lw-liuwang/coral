use crate::{
    Error, Result,
    content::*,
    markdown::escape,
    string,
    trash::{internal_path, read_json, save_json},
    vault::Registry,
    views::*,
};
use serde_json::Value;
impl Registry {
    pub fn save_web_result(&self, mut result: Value) -> Result<String> {
        let id = new_id();
        result["id"] = id.clone().into();
        let relative = format!(".coral/web-results/{id}.json");
        save_json(&self.config.data_dir, &relative, &result)?;
        Ok(id)
    }
    pub fn web_result_notice(&self, id: &str) -> String {
        if id.is_empty() {
            return String::new();
        }
        let result = (|| {
            if !valid_uuid(id) {
                return Err(Error::new(400, "操作结果编号无效"));
            }
            let path = internal_path(
                &self.config.data_dir,
                &format!(".coral/web-results/{id}.json"),
            )?;
            let value = read_json(&path)?;
            if value["id"] != id {
                return Err(Error::new(404, "操作结果不存在"));
            }
            Ok(value)
        })();
        match result {
            Ok(value) => render_web_result(&value),
            Err(e) => alert(&e.message),
        }
    }
    pub fn confirmation_page(&self, action: &str, nonce: &str, fields: &Fields) -> Result<String> {
        let (mut heading, mut label, mut back) = ("移入回收站", "移入回收站", "/".to_string());
        let message = match action {
            "/delete" | "/delete-directory" => {
                let e = self.entry(field(fields, "uri"))?;
                back = directory_url(&e.vault_id, parent(&e.relative));
                format!(
                    "将「{}」移入回收站？{}",
                    e.relative,
                    if action == "/delete-directory" {
                        "其中全部文档、附件和子文件夹会一起回收。"
                    } else {
                        "这篇笔记的全部语言版本会一起回收。"
                    }
                )
            }
            "/vaults/delete" => {
                let list = self.list_vaults()?;
                let v = list["vaults"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|v| v["id"] == field(fields, "vault"))
                    .ok_or_else(|| Error::new(404, "知识库不存在"))?;
                let name = string(&v["name"]);
                if v["external"] == true {
                    format!("移除外部知识库「{name}」的注册？原文件保留。")
                } else {
                    format!("将知识库「{name}」及全部内容移入回收站？")
                }
            }
            "/trash/purge" | "/trash/empty" => {
                heading = "彻底删除";
                label = "彻底删除";
                back = format!("/trash?{}", query(&[("vault", field(fields, "filter"))]));
                if action == "/trash/empty" {
                    "清空当前回收站中的全部内容？此操作无法恢复。".into()
                } else {
                    let listing = self.list_trash(field(fields, "vault"))?;
                    if field(fields, "scope") == "vault" {
                        let v = listing["vaults"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|v| v["id"] == field(fields, "vault"))
                            .ok_or_else(|| Error::new(404, "回收内容不存在"))?;
                        format!("彻底删除知识库「{}」？此操作无法恢复。", string(&v["name"]))
                    } else {
                        let v = listing["items"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|v| v["id"] == field(fields, "entry"))
                            .ok_or_else(|| Error::new(404, "回收内容不存在"))?;
                        format!("彻底删除「{}」？此操作无法恢复。", string(&v["path"]))
                    }
                }
            }
            _ => return Err(Error::new(400, "操作无效")),
        };
        let inputs = [
            "uri",
            "version",
            "note_version",
            "vault",
            "scope",
            "entry",
            "filter",
        ]
        .iter()
        .map(|key| hidden(key, field(fields, key)))
        .collect::<String>();
        let content = format!(
            r#"<p>{}</p><div class="btns">{}<form action="{}" method="post">{inputs}{}<button class="btn danger" type="submit">{label}</button></form></div>"#,
            escape(&message),
            button(&back, "取消", "arrow-left", false),
            escape(action),
            hidden("confirmed", "1")
        );
        self.layout(
            heading,
            &content,
            nonce,
            PageOptions {
                header: format!(r#"<div class="page-head"><h1>{heading}</h1></div>"#),
                ..Default::default()
            },
        )
    }
}
pub fn render_web_result(result: &Value) -> String {
    if let Some(receipt) = result.get("trash") {
        return format!(
            r#"<div class="alert ok operation-feedback" role="status"><span>已移入回收站。</span><form action="/trash/restore" method="post">{}{}{}{}{}<button class="btn" type="submit">{}恢复</button></form></div>"#,
            hidden("scope", string(&receipt["scope"])),
            hidden("vault", string(&receipt["vault_id"])),
            hidden("entry", string(&receipt["entry_id"])),
            hidden("version", string(&receipt["version"])),
            hidden("filter", string(&result["vault_id"])),
            icon("rotate-ccw")
        );
    }
    let mut saved = 0;
    let mut rows = String::new();
    let items = result["imports"].as_array().cloned().unwrap_or_default();
    for item in &items {
        let outcome = if !string(&item["uri"]).is_empty() {
            saved += 1;
            format!(
                r#"<a href="{}">{}</a>"#,
                escape(&crate::markdown::view_url(string(&item["uri"]))),
                escape(string(&item["path"]))
            )
        } else {
            escape(string(&item["reason"]))
        };
        rows += &format!(
            "<li><span>{}</span>：{outcome}</li>",
            escape(string(&item["name"]))
        );
    }
    format!(
        r#"<section class="operation-result" aria-label="导入结果"><p role="status">已导入 {saved} 个文档，{} 个文件未导入。</p><details><summary>查看逐文件结果</summary><ul>{rows}</ul></details></section>"#,
        items.len() - saved
    )
}
pub fn result_url(target: &str, id: &str) -> String {
    let mut url = url::Url::parse(&format!("http://coral.invalid{target}")).unwrap();
    let mut fields: Fields = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    fields.insert("result".into(), id.into());
    let encoded = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields)
        .finish();
    url.set_query(Some(&encoded));
    format!(
        "{}{}{}",
        url.path(),
        url.query().map(|q| format!("?{q}")).unwrap_or_default(),
        url.fragment().map(|f| format!("#{f}")).unwrap_or_default()
    )
}
