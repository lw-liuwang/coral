use crate::{
    Error, Result,
    markdown::escape,
    todos::{TodoItem, TodoList, TodoPriority},
    vault::Registry,
    views::*,
};

pub fn todolist_url(uri: &str) -> String {
    format!("/todolists?{}", query(&[("uri", uri)]))
}

fn schedule_fields(due_date: &str, priority: TodoPriority) -> String {
    let mut options = String::new();
    for value in [TodoPriority::High, TodoPriority::Medium, TodoPriority::Low] {
        options += &format!(
            r#"<option value="{}"{}>{}</option>"#,
            value.value(),
            if value.value() == priority.value() {
                " selected"
            } else {
                ""
            },
            value.label()
        );
    }
    format!(
        r#"<div class="todo-schedule"><label>截止日期<input type="date" name="due_date" value="{}"></label><label>优先级<select name="priority">{options}</select></label></div>"#,
        escape(due_date)
    )
}

impl Registry {
    pub fn todolists_page(
        &self,
        uri: &str,
        nonce: &str,
        error: &str,
        draft: &Fields,
    ) -> Result<String> {
        let mut content = alert(error);
        if !field(draft, "text").is_empty() {
            content += &format!(
                r#"<div class="form"><label>未保存的待办<textarea readonly rows="3">
{}</textarea></label><p>截止日期：{} · 优先级：{}</p></div>"#,
                escape(field(draft, "text")),
                escape(if field(draft, "due_date").is_empty() {
                    "未设置"
                } else {
                    field(draft, "due_date")
                }),
                match field(draft, "priority") {
                    "high" => "高",
                    "low" => "低",
                    _ => "中",
                }
            );
        }
        let title;
        if uri.is_empty() {
            title = "待办".to_string();
            content += &format!(
                r#"<form class="form todo-create" action="/todolists/new" method="post"><label>待办文件名称<input name="title" required maxlength="200" placeholder="近期待办" value="{}"></label><div><button class="btn primary" type="submit">新建待办文件</button></div></form>"#,
                escape(field(draft, "title"))
            );
            content += r#"<ul class="todo-files">"#;
            let lists = self.list_todolists()?;
            for list in &lists {
                let completed = list.data.items.iter().filter(|item| item.completed).count();
                content += &format!(
                    r#"<li><a href="{}">{}{}</a><span class="muted">{} / {} 项已完成</span></li>"#,
                    escape(&todolist_url(&list.uri)),
                    icon("list-todo"),
                    escape(&list.data.title),
                    completed,
                    list.data.items.len()
                );
            }
            content += "</ul>";
            if lists.is_empty() {
                content += r#"<p class="empty">还没有待办文件</p>"#;
            }
        } else {
            let list = self.read_todolist(uri)?;
            title = list.data.title.clone();
            let inputs = hidden("uri", uri) + &hidden("version", &list.version);
            let completed = list.data.items.iter().filter(|item| item.completed).count();
            content += &format!(
                r#"<p class="muted">{completed} / {} 项已完成</p><form class="form todo-create" action="/todolists/item" method="post">{inputs}{}<label>新增待办<input name="text" required maxlength="2000" autocomplete="off"></label>{}<div><button class="btn primary" type="submit">添加待办</button></div></form><ul class="todo-items">"#,
                list.data.items.len(),
                hidden("operation", "add"),
                schedule_fields("", TodoPriority::Medium)
            );
            for (index, item) in list.data.items.iter().enumerate() {
                let fields = inputs.clone() + &hidden("index", &index.to_string());
                let text = escape(&item.text);
                let edit = format!(
                    r#"<form class="form" action="/todolists/item" method="post">{fields}{}<label>待办内容<textarea name="text" required maxlength="2000" rows="3">
{text}</textarea></label>{}<button class="btn" type="submit">保存修改</button></form>"#,
                    hidden("operation", "edit"),
                    schedule_fields(item.due_date.as_deref().unwrap_or(""), item.priority)
                );
                let delete = format!(
                    r#"<form action="/todolists/item" method="post" data-confirm="删除这项待办？">{fields}{}<button class="btn danger" type="submit">{}删除待办</button></form>"#,
                    hidden("operation", "delete"),
                    icon("trash-2")
                );
                content += &format!(
                    r#"<li class="todo-item" data-completed="{}"><form action="/todolists/item" method="post">{fields}{}<button class="todo-check" type="submit" role="checkbox" aria-checked="{}" aria-label="{}：{text}">{}</button></form><div class="todo-text"><span>{text}</span><div class="todo-meta"><span data-priority="{}">{}优先级</span>{}</div></div>{}</li>"#,
                    item.completed,
                    hidden("operation", "toggle"),
                    item.completed,
                    if item.completed {
                        "标记未完成"
                    } else {
                        "标记完成"
                    },
                    if item.completed { "✓" } else { "" },
                    item.priority.value(),
                    item.priority.label(),
                    item.due_date
                        .as_ref()
                        .map(|date| format!(
                            r#"<time datetime="{}">截止 {}</time>"#,
                            escape(date),
                            escape(date)
                        ))
                        .unwrap_or_default(),
                    menu(
                        &format!("待办操作：{}", item.text),
                        &(edit + &delete),
                        "",
                        ""
                    )
                );
            }
            content += "</ul>";
            if list.data.items.is_empty() {
                content += r#"<p class="empty">还没有待办事项</p>"#;
            }
        }
        let header = if uri.is_empty() {
            "<h1>待办</h1>".to_string()
        } else {
            button("/todolists", "全部待办", "arrow-left", false)
                + &format!("<h1>{}</h1>", escape(&title))
        };
        self.layout(
            &title,
            &content,
            nonce,
            PageOptions {
                header,
                ..Default::default()
            },
        )
    }

    pub fn todo_item_action(&self, fields: &Fields) -> Result<TodoList> {
        let uri = field(fields, "uri");
        let mut list = self.read_todolist(uri)?;
        let version = field(fields, "version");
        if version != list.version {
            return Err(Error::new(409, "待办已被修改，请核对最新内容后重试"));
        }
        let operation = field(fields, "operation");
        let submitted_item = || -> Result<TodoItem> {
            let priority = match field(fields, "priority") {
                "high" => TodoPriority::High,
                "medium" | "" => TodoPriority::Medium,
                "low" => TodoPriority::Low,
                _ => return Err(Error::new(400, "优先级无效")),
            };
            let date = field(fields, "due_date");
            Ok(TodoItem {
                text: field(fields, "text").replace("\r\n", "\n"),
                completed: false,
                due_date: if date.is_empty() {
                    None
                } else {
                    Some(date.into())
                },
                priority,
            })
        };
        if operation == "add" {
            list.data.items.push(submitted_item()?);
        } else {
            let index: usize = field(fields, "index")
                .parse()
                .map_err(|_| Error::new(400, "待办事项无效"))?;
            let item = list
                .data
                .items
                .get_mut(index)
                .ok_or_else(|| Error::new(404, "待办事项不存在"))?;
            match operation {
                "toggle" => item.completed = !item.completed,
                "edit" => {
                    let completed = item.completed;
                    *item = submitted_item()?;
                    item.completed = completed;
                }
                "delete" => {
                    list.data.items.remove(index);
                }
                _ => return Err(Error::new(400, "待办操作无效")),
            }
        }
        self.update_todolist(uri, version, list.data)
    }

    pub fn todo_delete_confirmation(&self, fields: &Fields, nonce: &str) -> Result<String> {
        let uri = field(fields, "uri");
        self.read_todolist(uri)?;
        let mut inputs = hidden("confirmed", "1");
        for (key, value) in fields {
            if key != "confirmed" {
                inputs += &hidden(key, value);
            }
        }
        let content = format!(
            r#"<p>删除这项待办？</p><form action="/todolists/item" method="post">{inputs}<div class="btns">{}<button class="btn danger" type="submit">删除待办</button></div></form>"#,
            button(&todolist_url(uri), "取消", "", false)
        );
        self.layout(
            "删除待办",
            &content,
            nonce,
            PageOptions {
                header: "<h1>删除待办</h1>".into(),
                ..Default::default()
            },
        )
    }
}
