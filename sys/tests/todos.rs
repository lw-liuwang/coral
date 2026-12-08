use coral::{config::Config, mcp, web::App};
use serde_json::{Value, json};
use std::fs;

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
