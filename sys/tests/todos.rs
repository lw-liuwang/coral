use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use coral::{config::Config, mcp, web::App};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use serde_json::{Value, json};
use std::{fs, sync::Arc, time::Duration};

fn fixture() -> (tempfile::TempDir, std::sync::Arc<App>) {
    let directory = tempfile::tempdir().unwrap();
    let app = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    (directory, app)
}

fn call(app: &App, name: &str, arguments: Value) -> Value {
    app.mcp(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}})).unwrap()["result"].clone()
}

async fn post(app: &Arc<App>, path: &str, fields: &Value, accept: &str) -> (u16, String) {
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut body = url::form_urlencoded::Serializer::new(String::new());
        for (name, value) in fields.as_object().unwrap() {
            body.append_pair(name, value.as_str().unwrap());
        }
        let request = Request::builder()
            .method("POST")
            .uri(path)
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", accept)
            .body(Body::from(body.finish()))
            .unwrap();
        let response = TowerToHyperService::new(app.clone().router())
            .call(request)
            .await
            .unwrap();
        let status = response.status().as_u16();
        let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        (status, String::from_utf8(body.to_vec()).unwrap())
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn generated_todo_edits_keep_text_fields_and_reject_stale_owners() {
    for (submitted, web_text, escaped_draft) in [
        ("  计划😀  ", "  计划😀  ", "  计划😀  "),
        (
            "\n  首行\n尾行  \n",
            "\n  首行\n尾行  \n",
            "\n  首行\n尾行  \n",
        ),
        (
            "\r\n  First\r\nLast  \r\n",
            "\n  First\nLast  \n",
            "\r\n  First\r\nLast  \r\n",
        ),
        (
            "\n<&> </textarea>\r\n\t尾\n",
            "\n<&> </textarea>\n\t尾\n",
            "\n&lt;&amp;&gt; &lt;/textarea&gt;\r\n\t尾\n",
        ),
    ] {
        for completed in [false, true] {
            for priority in ["high", "low"] {
                let (directory, app) = fixture();
                let title = " \t安排😀\r\n ";
                let initial_items = json!([
                    {"text":submitted,"completed":completed,"due_date":"2028-02-29","priority":priority},
                    {"text":"Keep this task\r\n  unchanged ","completed":true,"due_date":null,"priority":"low"}
                ]);
                let created = call(
                    &app,
                    "create_todolist",
                    json!({"title":title,"items":initial_items}),
                );
                assert_ne!(created["isError"], true, "{created}");
                let initial = &created["structuredContent"];
                assert_eq!(initial["title"], title);
                assert_eq!(initial["items"], initial_items);
                let uri = initial["uri"].as_str().unwrap();
                let path = directory
                    .path()
                    .join("todolists")
                    .join(uri.rsplit('/').next().unwrap());
                let fields = json!({"uri":uri,"version":initial["version"],"operation":"edit","index":"0","text":submitted,"due_date":"2026-12-23","priority":""});
                let (status, body) =
                    post(&app, "/todolists/item", &fields, "application/json").await;
                assert_eq!(status, 200, "{body}");
                let edited: Value = serde_json::from_str(&body).unwrap();
                let mut expected_items = initial_items.clone();
                expected_items[0] = json!({"text":web_text,"completed":completed,"due_date":"2026-12-23","priority":"medium"});
                assert_eq!(edited["title"], title);
                assert_eq!(edited["items"], expected_items);
                let edited_bytes = fs::read(&path).unwrap();
                let mut current = edited.clone();
                for expected_completed in [!completed, completed] {
                    let (status, body) = post(&app, "/todolists/item", &json!({"uri":uri,"version":current["version"],"operation":"toggle","index":"0"}), "application/json").await;
                    assert_eq!(status, 200, "{body}");
                    current = serde_json::from_str(&body).unwrap();
                    expected_items[0]["completed"] = expected_completed.into();
                    assert_eq!(current["items"], expected_items);
                    assert_eq!(current["title"], title);
                }
                assert_eq!(current, edited);
                assert_eq!(fs::read(&path).unwrap(), edited_bytes);
                let updated = call(
                    &app,
                    "update_todolist",
                    json!({"uri":uri,"version":current["version"],"title":title,"items":initial_items}),
                );
                assert_ne!(updated["isError"], true, "{updated}");
                let latest = &updated["structuredContent"];
                assert_eq!(latest["items"], initial_items);
                assert_eq!(latest["title"], title);
                assert_ne!(latest["version"], edited["version"]);
                let latest_bytes = fs::read(&path).unwrap();
                assert_eq!(
                    serde_json::from_slice::<Value>(&latest_bytes).unwrap(),
                    json!({"title":title,"items":initial_items})
                );
                for operation in ["add", "edit", "toggle", "delete"] {
                    let mut stale = fields.clone();
                    stale["version"] = edited["version"].clone();
                    stale["operation"] = operation.into();
                    stale["confirmed"] = "1".into();
                    let (status, body) =
                        post(&app, "/todolists/item", &stale, "application/json").await;
                    assert_eq!(status, 409, "{operation}: {body}");
                    assert_eq!(fs::read(&path).unwrap(), latest_bytes);
                }
                let mut stale = fields.clone();
                stale["version"] = edited["version"].clone();
                let (status, html) = post(&app, "/todolists/item", &stale, "text/html").await;
                assert_eq!(status, 409, "{html}");
                assert!(html.contains("待办已被修改"));
                assert!(html.contains(&format!(
                    "<textarea readonly rows=\"3\">\n{escaped_draft}</textarea>"
                )));
                let rejected = call(
                    &app,
                    "update_todolist",
                    json!({"uri":uri,"version":edited["version"],"title":"Rejected title","items":[]}),
                );
                assert_eq!(rejected["isError"], true, "{rejected}");
                assert_eq!(fs::read(&path).unwrap(), latest_bytes);
                assert_eq!(
                    call(&app, "read_todolist", json!({"uri":uri}))["structuredContent"],
                    *latest
                );
                drop(app);
                let reopened = App::new(Config {
                    data_dir: directory.path().into(),
                    ..Config::default()
                })
                .unwrap();
                assert_eq!(
                    call(&reopened, "read_todolist", json!({"uri":uri}))["structuredContent"],
                    *latest
                );
            }
        }
    }
}

#[tokio::test]
async fn generated_web_todo_titles_trim_only_outer_whitespace() {
    for (submitted, expected) in [
        (" Tasks ", "Tasks"),
        ("\t\r\n安排😀\r\n ", "安排😀"),
        ("\u{3000}One  Two\u{3000}", "One  Two"),
        ("\n<&> </textarea>\n", "<&> </textarea>"),
    ] {
        let (_directory, app) = fixture();
        let (status, body) = post(
            &app,
            "/todolists/new",
            &json!({"title":submitted}),
            "application/json",
        )
        .await;
        assert_eq!(status, 200, "{body}");
        let created: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(created["title"], expected);
        assert_eq!(created["items"], json!([]));
        assert_eq!(
            call(&app, "read_todolist", json!({"uri":created["uri"]}))["structuredContent"],
            created
        );
    }
}

#[test]
fn todo_files_persist_dates_and_priorities_outside_knowledge_bases() {
    let (directory, app) = fixture();
    assert!(mcp::tool_is_read_only("list_todolists"));
    assert!(mcp::tool_is_read_only("read_todolist"));
    assert!(!mcp::tool_is_read_only("update_todolist"));
    let result = call(
        &app,
        "create_todolist",
        json!({"title":"近期待办","items":[
            {"text":"提交项目材料","completed":false,"due_date":"2026-12-20","priority":"high"},
            {"text":"整理书桌","completed":true}
        ]}),
    );
    assert_ne!(result["isError"], true, "{result}");
    let list = &result["structuredContent"];
    let uri = list["uri"].as_str().unwrap();
    let file = directory
        .path()
        .join("todolists")
        .join(uri.strip_prefix("coral://todolists/").unwrap());
    let stored: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    assert_eq!(stored["title"], "近期待办");
    assert_eq!(stored["items"][0]["due_date"], "2026-12-20");
    assert_eq!(stored["items"][0]["priority"], "high");
    assert_eq!(stored["items"][1]["priority"], "medium");
    assert_eq!(stored["items"][1]["due_date"], Value::Null);
    assert_eq!(
        call(&app, "read_todolist", json!({"uri":uri}))["structuredContent"],
        *list
    );
    assert_eq!(
        call(&app, "list_todolists", json!({}))["structuredContent"]["todolists"][0],
        *list
    );
    assert_eq!(
        app.registry.list_documents("default", "", 0, 50).unwrap()["documents"],
        json!([])
    );
    assert_eq!(
        app.registry.search("提交项目材料", "", 20, 0).unwrap()["results"],
        json!([])
    );
    drop(app);
    let reopened = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    assert_eq!(
        call(&reopened, "read_todolist", json!({"uri":uri}))["structuredContent"],
        *list
    );
}

#[test]
fn todo_updates_reject_stale_versions_and_invalid_input_without_changing_files() {
    let (_directory, app) = fixture();
    let initial =
        call(&app, "create_todolist", json!({"title":"Tasks"}))["structuredContent"].clone();
    let args = json!({"uri":initial["uri"],"version":initial["version"],"title":"Tasks","items":[
        {"text":"Finish report","completed":true,"due_date":"2028-02-29","priority":"low"}
    ]});
    let updated = call(&app, "update_todolist", args.clone());
    assert_ne!(updated["isError"], true, "{updated}");
    assert_eq!(call(&app, "update_todolist", args)["isError"], true);
    for item in [
        json!({"text":"Bad date","completed":false,"due_date":"2026-02-29"}),
        json!({"text":"Bad date","completed":false,"due_date":"2026-2-3"}),
        json!({"text":"Bad priority","completed":false,"priority":"urgent"}),
        json!({"text":" ","completed":false}),
        json!({"text":"Bad type","completed":"false"}),
    ] {
        let result = call(
            &app,
            "update_todolist",
            json!({"uri":initial["uri"],"version":updated["structuredContent"]["version"],"title":"Tasks","items":[item]}),
        );
        assert_eq!(result["isError"], true, "{result}");
    }
    assert_eq!(
        call(&app, "read_todolist", json!({"uri":initial["uri"]}))["structuredContent"],
        updated["structuredContent"]
    );
    for uri in [
        "coral://todolists/../config.yaml",
        "coral://vault/default/note.md",
        "coral://todolists/%2e%2e/config.yaml",
    ] {
        assert_eq!(
            call(&app, "read_todolist", json!({"uri":uri}))["isError"],
            true
        );
    }
}

#[cfg(unix)]
#[test]
fn todo_files_reject_symlinks_to_other_data() {
    use std::os::unix::fs::symlink;
    let (directory, app) = fixture();
    let result = call(&app, "create_todolist", json!({"title":"Tasks"}));
    let uri = result["structuredContent"]["uri"].as_str().unwrap();
    let path = directory
        .path()
        .join("todolists")
        .join(uri.strip_prefix("coral://todolists/").unwrap());
    let external = directory.path().join("external.json");
    fs::write(&external, fs::read(&path).unwrap()).unwrap();
    fs::remove_file(&path).unwrap();
    symlink(&external, &path).unwrap();
    assert_eq!(
        call(&app, "read_todolist", json!({"uri":uri}))["isError"],
        true
    );
    fs::remove_file(&path).unwrap();
    fs::remove_dir(directory.path().join("todolists")).unwrap();
    symlink(
        directory.path().join("obsdian/default"),
        directory.path().join("todolists"),
    )
    .unwrap();
    assert_eq!(
        call(&app, "create_todolist", json!({"title":"Tasks"}))["isError"],
        true
    );
}
