#[path = "support/disk.rs"]
mod disk_snapshot;

use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use coral::{config::Config, web::App};
use disk_snapshot::disk_state;
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use serde_json::{Value, json};
use std::{fs, sync::Arc};

const YEAR_CASES: &[(u32, bool)] = &[
    (1, false),
    (4, true),
    (99, false),
    (100, false),
    (101, false),
    (399, false),
    (400, true),
    (401, false),
    (1599, false),
    (1600, true),
    (1601, false),
    (1699, false),
    (1700, false),
    (1701, false),
    (1799, false),
    (1800, false),
    (1801, false),
    (1899, false),
    (1900, false),
    (1901, false),
    (1999, false),
    (2000, true),
    (2001, false),
    (2028, true),
    (2099, false),
    (2100, false),
    (2101, false),
    (2399, false),
    (2400, true),
    (2401, false),
    (9996, true),
    (9999, false),
];
const MONTH_ENDS: &[(u32, u32)] = &[
    (1, 31),
    (2, 28),
    (3, 31),
    (4, 30),
    (5, 31),
    (6, 30),
    (7, 31),
    (8, 31),
    (9, 30),
    (10, 31),
    (11, 30),
    (12, 31),
];

fn fixture() -> (tempfile::TempDir, Arc<App>) {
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

fn date(year: u32, month: u32, day: u32) -> String {
    format!("{year:04}-{month:02}-{day:02}")
}

fn item(due_date: &str) -> Value {
    json!({"text":format!("Keep {due_date}."),"completed":false,"due_date":due_date,"priority":"high"})
}

async fn edit_date(app: &Arc<App>, list: &Value, due_date: &str) -> (u16, String) {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("uri", list["uri"].as_str().unwrap())
        .append_pair("version", list["version"].as_str().unwrap())
        .append_pair("operation", "edit")
        .append_pair("index", "0")
        .append_pair("text", "Keep this text.")
        .append_pair("due_date", due_date)
        .append_pair("priority", "low")
        .finish();
    let request = Request::builder()
        .method("POST")
        .uri("/todolists/item")
        .header("content-type", "application/x-www-form-urlencoded")
        .header("accept", "application/json")
        .body(Body::from(body))
        .unwrap();
    let response = TowerToHyperService::new(app.clone().router())
        .call(request)
        .await
        .unwrap();
    let status = response.status().as_u16();
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (status, String::from_utf8(body.to_vec()).unwrap())
}

#[test]
fn generated_todo_calendar_boundaries_round_trip_through_mcp_and_disk() {
    let (directory, app) = fixture();
    let mut items = Vec::new();
    for &(year, leap) in YEAR_CASES {
        for &(month, last) in MONTH_ENDS {
            items.push(item(&date(year, month, 1)));
            items.push(item(&date(year, month, last)));
        }
        if leap {
            items.push(item(&date(year, 2, 29)));
        }
    }
    let created = call(
        &app,
        "create_todolist",
        json!({"title":"Gregorian boundaries","items":items}),
    );
    assert_ne!(created["isError"], true, "{created}");
    let created = &created["structuredContent"];
    assert_eq!(created["items"], json!(items));
    let uri = created["uri"].as_str().unwrap();
    assert_eq!(
        call(&app, "read_todolist", json!({"uri":uri}))["structuredContent"],
        *created
    );
    let path = directory
        .path()
        .join("todolists")
        .join(uri.rsplit('/').next().unwrap());
    let stored: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(
        stored,
        json!({"title":"Gregorian boundaries","items":items})
    );
    drop(app);
    let reopened = App::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    assert_eq!(
        call(&reopened, "read_todolist", json!({"uri":uri}))["structuredContent"],
        *created
    );
}

#[tokio::test]
async fn generated_invalid_todo_dates_leave_web_and_mcp_owners_unchanged() {
    let (directory, app) = fixture();
    let created = call(
        &app,
        "create_todolist",
        json!({"title":"Date validation","items":[item("2000-02-29")]}),
    );
    assert_ne!(created["isError"], true, "{created}");
    let original = &created["structuredContent"];
    let before = disk_state(directory.path());
    let mut invalid = Vec::new();
    for &(year, leap) in YEAR_CASES {
        invalid.push(date(year, 0, 1));
        invalid.push(date(year, 13, 1));
        for &(month, last) in MONTH_ENDS {
            invalid.push(date(year, month, 0));
            if month != 2 || !leap {
                invalid.push(date(year, month, last + 1));
            } else {
                invalid.push(date(year, 2, 30));
            }
        }
    }
    for valid in ["0001-01-01", "0400-02-29", "2000-02-29", "9999-12-31"] {
        invalid.extend([
            format!(" {valid}"),
            format!("{valid} "),
            format!("{valid}\n"),
            format!("{valid}T00:00:00Z"),
            valid.replace('-', "/"),
        ]);
    }
    invalid.extend([
        "2000-2-29".into(),
        "2000-02-9".into(),
        "+10000-01-01".into(),
        "-0001-01-01".into(),
        "10000-01-01".into(),
        "２０００-０２-２９".into(),
    ]);

    for due_date in invalid {
        let result = call(
            &app,
            "create_todolist",
            json!({"title":"Rejected creation","items":[item(&due_date)]}),
        );
        assert_eq!(result["isError"], true, "create {due_date}: {result}");
        assert_eq!(disk_state(directory.path()), before, "create {due_date}");
        let result = call(
            &app,
            "update_todolist",
            json!({"uri":original["uri"],"version":original["version"],"title":"Rejected replacement","items":[item(&due_date)]}),
        );
        assert_eq!(result["isError"], true, "update {due_date}: {result}");
        assert_eq!(disk_state(directory.path()), before, "update {due_date}");
        let (status, body) = edit_date(&app, original, &due_date).await;
        assert_eq!(status, 400, "web {due_date}: {body}");
        assert!(
            body.contains("截止日期须为有效的 YYYY-MM-DD 日期"),
            "{body}"
        );
        assert_eq!(disk_state(directory.path()), before, "web {due_date}");
        assert_eq!(
            call(&app, "read_todolist", json!({"uri":original["uri"]}))["structuredContent"],
            *original,
            "read {due_date}"
        );
    }
}
