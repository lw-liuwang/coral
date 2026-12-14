use crate::{Error, Result, VERSION, content::*, document_ci, string, vault::*};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{collections::HashMap, sync::LazyLock};

#[cfg(test)]
#[path = "mcp_error_tests.rs"]
mod error_tests;

pub const GUIDE_URI: &str = "coral://guide/authoring";
pub const GUIDE: &str = include_str!("../docs/agent-writing-guide.md");
pub const INSTRUCTIONS: &str = include_str!("../internal/coral/data/mcp-instructions.txt");
static TOOLS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../internal/coral/data/mcp-tools.json")).unwrap()
});
static SCHEMAS: LazyLock<HashMap<String, jsonschema::Validator>> = LazyLock::new(|| {
    TOOLS
        .iter()
        .map(|t| {
            (
                string(&t["name"]).to_string(),
                jsonschema::validator_for(&t["inputSchema"]).expect("valid bundled MCP schema"),
            )
        })
        .collect()
});

pub fn writing_guide(topic: &str) -> Result<Value> {
    let topic = if topic.is_empty() { "all" } else { topic };
    let mut guide = GUIDE.to_string();
    if topic != "all" {
        let title = match topic {
            "workflow" => "读写工作流",
            "languages" => "中英文版本",
            "writing" => "文档书写规范",
            "ci" => "写入前 CI：说人话",
            "links" => "链接与附件",
            "math" => "数学公式",
            "mermaid" => "Mermaid 图表",
            "html" => "HTML 交互图",
            "examples" => "可复制示例",
            _ => return Err(Error::new(400, "写作指南主题无效")),
        };
        let outline = headings(GUIDE);
        let position = outline
            .iter()
            .position(|h| h.level == 2 && h.title == title)
            .ok_or_else(|| Error::new(500, "写作指南主题缺失"))?;
        let lines: Vec<_> = GUIDE.split_inclusive('\n').collect();
        let start = outline[position].line - 1;
        let end = outline[position + 1..]
            .iter()
            .find(|h| h.level == 2)
            .map_or(lines.len(), |h| h.line - 1);
        guide = lines[start..end]
            .concat()
            .trim_end_matches(['\r', '\n'])
            .to_string()
            + "\n";
    }
    Ok(json!({"uri":GUIDE_URI,"topic":topic,"markdown":guide}))
}
pub fn tool_is_read_only(name: &str) -> bool {
    TOOLS
        .iter()
        .find(|t| t["name"] == name)
        .is_some_and(|t| t["annotations"]["readOnlyHint"] == true)
}
pub fn tools() -> &'static [Value] {
    &TOOLS
}
pub fn initialize(params: &Value) -> Value {
    let requested = string(&params["protocolVersion"]);
    let version = if ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].contains(&requested) {
        requested
    } else {
        "2025-11-25"
    };
    json!({"protocolVersion":version,"capabilities":{"tools":{"listChanged":true},"resources":{"subscribe":false,"listChanged":false}},"serverInfo":{"name":"coral","version":VERSION},"instructions":INSTRUCTIONS})
}
pub fn rpc(registry: &Registry, request: &Value) -> Option<Value> {
    let id = request.get("id")?;
    let method = string(&request["method"]);
    let params = &request["params"];
    let result = match method {
        "initialize" => Ok(initialize(params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools":tools()})),
        "tools/call" => Ok(call(
            registry,
            string(&params["name"]),
            params.get("arguments").unwrap_or(&json!({})),
        )),
        "resources/list" => Ok(
            json!({"resources":[{"uri":GUIDE_URI,"name":"authoring-guide","mimeType":"text/markdown","description":"Coral authoring guide: workflows, editorial review, Markdown, math, diagrams and bilingual notes."}]}),
        ),
        "resources/templates/list" => Ok(
            json!({"resourceTemplates":[{"uriTemplate":"coral://vault/{vault_id}/{+path}","name":"document","mimeType":"text/markdown","description":"Raw Markdown; use read_document pagination or download_document for large files."}]}),
        ),
        "resources/read" => read_resource(registry, string(&params["uri"])),
        _ => Err(Error::new(404, "Method not found")),
    };
    Some(match result {
        Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
        Err(error) => {
            json!({"jsonrpc":"2.0","id":id,"error":{"code":if error.status==404{-32601}else{-32602},"message":error.message}})
        }
    })
}
fn read_resource(registry: &Registry, uri: &str) -> Result<Value> {
    let content = if uri == GUIDE_URI {
        GUIDE.to_string()
    } else {
        let d = registry.document(uri)?;
        if d.size_bytes > 1024 * 1024 {
            return Err(Error::new(
                413,
                "Resource exceeds 1 MiB; use read_document or download_document",
            ));
        }
        d.raw.to_string()
    };
    Ok(json!({"contents":[{"uri":uri,"mimeType":"text/markdown","text":content}]}))
}
pub fn call(registry: &Registry, name: &str, args: &Value) -> Value {
    let Some(schema) = SCHEMAS.get(name) else {
        return json!({"isError":true,"content":[{"type":"text","text":"未知的 MCP 工具"}]});
    };
    if let Err(error) = schema.validate(args) {
        return json!({"isError":true,"content":[{"type":"text","text":format!("请求参数无效：{error}")}]});
    }
    if name == "download_document" {
        return match registry.download(string(&args["uri"])) {
            Ok((bytes, meta)) => {
                let mut structured = meta.clone();
                structured["encoding"] = "base64".into();
                json!({"structuredContent":structured,"content":[{"type":"text","text":meta.to_string()},{"type":"resource","resource":{"uri":meta["uri"],"mimeType":"text/markdown","blob":STANDARD.encode(bytes)}}]})
            }
            Err(error) => tool_error(error),
        };
    }
    match registry.call_tool(name, args) {
        Ok(value) => {
            let text = if name == "get_writing_guide" {
                string(&value["markdown"]).to_string()
            } else {
                value.to_string()
            };
            json!({"structuredContent":value,"content":[{"type":"text","text":text}]})
        }
        Err(error) => tool_error(error),
    }
}
fn tool_error(error: Error) -> Value {
    let mut result = json!({"isError":true,"content":[{"type":"text","text":error.message}]});
    if error.details.as_object().is_some_and(|m| !m.is_empty()) {
        let mut details = error.details;
        details["error"] = error.message.into();
        result["structuredContent"] = details;
    }
    result
}
impl Registry {
    pub fn call_tool(&self, name: &str, args: &Value) -> Result<Value> {
        let s = |key: &str| string(&args[key]);
        let n = |key: &str, default: usize| {
            args[key]
                .as_u64()
                .map(|n| n.min(usize::MAX as u64) as usize)
                .or_else(|| {
                    args[key]
                        .as_f64()
                        .filter(|n| n.is_finite() && *n >= 0.0 && n.fract() == 0.0)
                        .map(|n| n as usize)
                })
                .unwrap_or(default)
        };
        let (uri, id, version) = (s("uri"), s("vault_id"), s("version"));
        let ci = if [
            "create_document",
            "create_language_version",
            "update_document",
        ]
        .contains(&name)
        {
            let report = document_ci::check(s("content"), s("ci_mode"), args.get("ci_review"))?;
            if report["status"] != "passed" {
                return Err(Error {
                    status: 422,
                    message: "正文尚未保存，请按 CI 结果完成审查后重新提交".into(),
                    details: json!({"saved":false,"ci":report}),
                });
            }
            Some(report)
        } else {
            None
        };
        let mut value = match name {
            "list_todolists" => json!({"todolists": self.list_todolists()?}),
            "read_todolist" => serde_json::to_value(self.read_todolist(uri)?).unwrap(),
            "create_todolist" | "update_todolist" => {
                let data = serde_json::from_value(json!({
                    "title": s("title"),
                    "items": args.get("items").cloned().unwrap_or(json!([]))
                }))
                .map_err(|_| Error::new(400, "待办内容无效"))?;
                let list = if name == "create_todolist" {
                    self.create_todolist(data)?
                } else {
                    self.update_todolist(uri, version, data)?
                };
                serde_json::to_value(list).unwrap()
            }
            "get_writing_guide" => writing_guide(s("topic"))?,
            "list_vaults" => self.list_vaults()?,
            "refresh_vaults" => self.list_vaults()?,
            "list_documents" => {
                self.list_documents(id, s("directory"), n("cursor", 0), n("limit", 50))?
            }
            "search_documents" => self.search(s("query"), id, n("limit", 20), n("cursor", 0))?,
            "read_document" => self.read(
                uri,
                n("offset", 0),
                n("max_chars", 16000),
                args.get("heading").and_then(Value::as_str),
                version,
            )?,
            "browse_directory" => {
                let browse = self.browse(id, s("directory"))?;
                let mut entries = vec![];
                let document = |d: &Document| {
                    let mut value = d.public();
                    value["kind"] = "document".into();
                    value
                };
                entries.extend(
                    browse
                        .documents
                        .iter()
                        .filter(|d| is_index(&d.relative))
                        .map(document),
                );
                entries.extend(browse.directories.iter().map(|d| {
                    let mut v = serde_json::to_value(d).unwrap();
                    v["kind"] = "directory".into();
                    v
                }));
                entries.extend(
                    browse
                        .documents
                        .iter()
                        .filter(|d| !is_index(&d.relative))
                        .map(document),
                );
                let limit = n("limit", 50);
                page_limit(limit)?;
                let (start, end, next) = page_bounds(entries.len(), n("cursor", 0), limit);
                json!({"vault_uri":resource_uri(id,""),"directory":s("directory"),"entries":entries[start..end],"total":entries.len(),"next_cursor":next,"skipped_documents":browse.skipped})
            }
            "create_vault" => {
                let v = self.create_vault(s("name"), s("description"), s("display_name"))?;
                json!({"vault_id":v.id,"name":v.name,"description":v.description,"uri":resource_uri(&v.id,"")})
            }
            "delete_vault" => {
                self.delete_vault(id, version)?;
                json!({"uri":resource_uri(id,""),"trashed":true})
            }
            "create_directory" => {
                self.create_directory(id, s("directory"), s("name"))?;
                let rel = join(s("directory"), s("name"));
                json!({"vault_id":id,"path":rel,"uri":resource_uri(id,&rel),"created":true})
            }
            "create_document" => {
                let (meta, body) = parse_markdown(s("content"))?;
                self.create(id, s("title"), &body, meta, s("filename"), s("directory"))?
                    .public()
            }
            "create_language_version" => self
                .create_language(
                    uri,
                    s("language"),
                    s("content"),
                    version,
                    s("source_language"),
                    s("title"),
                )?
                .public(),
            "update_document" => self.update(uri, s("content"), version)?.public(),
            "rename_document" | "rename_directory" | "move_document" => {
                let entry = self.entry(uri)?;
                if (name == "rename_directory") != (entry.kind == "directory") {
                    return Err(Error::new(400, "资源类型不匹配"));
                }
                let update = args["update_links"].as_bool().unwrap_or(false);
                if name == "move_document" {
                    safe_parts(s("directory"), true)?;
                    self.relocate(
                        uri,
                        &join(s("directory"), &entry.name),
                        version,
                        s("note_version"),
                        update,
                        false,
                    )?
                } else {
                    self.rename(uri, s("name"), version, s("note_version"), update)?
                }
            }
            "delete_document" | "delete_directory" => {
                self.delete(uri, version, s("note_version"), name == "delete_directory")?;
                json!({"uri":uri,"trashed":true})
            }
            "list_trash" => self.list_trash(id)?,
            "restore_trash" => {
                self.restore_trash(id, s("entry_id"), version, false)?;
                json!({"vault_id":id,"entry_id":s("entry_id"),"restored":true})
            }
            "restore_vault" => {
                self.restore_vault(id, version, false)?;
                json!({"uri":resource_uri(id,""),"restored":true})
            }
            _ => return Err(Error::new(400, "未知的 MCP 工具")),
        };
        if let Some(ci) = ci {
            value["saved"] = true.into();
            value["ci"] = ci;
        }
        Ok(value)
    }
}
