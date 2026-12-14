use super::*;

#[tokio::test]
async fn generated_partial_recovery_errors_hide_retry_forms_and_keep_json_details() {
    for name in ["source.md", "中文 😀 #%.md"] {
        let directory = tempfile::tempdir().unwrap();
        let app = App::new(Config {
            data_dir: directory.path().into(),
            ..Config::default()
        })
        .unwrap();
        let root = directory.path().join("obsdian/default");
        let original = "# Source\n\nOriginal body.\n";
        fs::write(root.join(name), original).unwrap();
        let uri = resource_uri("default", name);
        let document = app.registry.document(&uri).unwrap();
        let mut fields = Fields::new();
        for (key, value) in [
            ("uri", uri.as_str()),
            ("version", document.version.as_str()),
            ("directory", ""),
            ("name", "renamed.md"),
            ("from", "document"),
        ] {
            fields.insert(key.into(), value.into());
        }
        for path in ["/move", "/rename"] {
            for status in [409, 500] {
                for accept in ["application/json", "text/html"] {
                    for partial in [false, true] {
                        let recovery = json!({
                            "operation_id": "016c96ab-7484-4129-b4f4-f88879adba97",
                            "partial": partial,
                            "conflicts": [{"uri":uri,"reason":"内容已被外部修改"}],
                            "affected_uris": [uri]
                        });
                        let details = json!({
                            "recovery": recovery,
                            "retained_detail": {"source": "original 中文😀", "items": [42, null]}
                        });
                        let error = Error {
                            status,
                            message: "移动期间内容已变化".into(),
                            details: details.clone(),
                        };
                        assert!(app.registry.document(&uri).is_ok());
                        let response = app.form_error(
                            &app.registry.scoped(true),
                            path,
                            accept,
                            &fields,
                            error,
                        );
                        assert_eq!(response.status(), status, "{path}: {accept}: {partial}");
                        let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
                        if accept == "application/json" {
                            let value: Value = serde_json::from_slice(&bytes).unwrap();
                            assert_eq!(
                                value,
                                json!({
                                    "error": "移动期间内容已变化",
                                    "recovery": recovery,
                                    "retained_detail": {"source": "original 中文😀", "items": [42, null]}
                                })
                            );
                        } else {
                            let html = String::from_utf8(bytes.to_vec()).unwrap();
                            assert!(html.contains("移动期间内容已变化"));
                            assert!(html.contains("016c96ab-7484-4129-b4f4-f88879adba97"));
                            assert!(html.contains("内容已被外部修改"));
                            assert_eq!(
                                html.contains(&format!("action=\"{path}\"")),
                                !partial,
                                "{path}: partial={partial}: {html}"
                            );
                            if partial {
                                assert!(html.contains("返回知识库"));
                                assert!(html.contains("href=\"/\""));
                            } else {
                                assert!(html.contains(&format!(
                                    "name=\"version\" value=\"{}\"",
                                    document.version
                                )));
                            }
                            assert!(
                                !html.contains(&directory.path().to_string_lossy().into_owned())
                            );
                        }
                        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), original);
                        assert_eq!(
                            app.registry.document(&uri).unwrap().version,
                            document.version
                        );
                    }
                }
            }
        }
    }
}
