use super::*;

#[test]
fn generated_tool_errors_preserve_recovery_details_without_file_paths() {
    for uri in [
        "coral://vault/default/source.md",
        "coral://vault/project/%E4%B8%AD%E6%96%87%20%F0%9F%98%80.md",
    ] {
        for status in [400, 409, 500] {
            for partial in [false, true] {
                let recovery = json!({
                    "operation_id": "016c96ab-7484-4129-b4f4-f88879adba97",
                    "partial": partial,
                    "conflicts": [{"uri":uri,"reason":"内容已被外部修改"}],
                    "affected_uris": [uri]
                });
                let response = tool_error(Error {
                    status,
                    message: "移动期间内容已变化".into(),
                    details: json!({
                        "recovery": recovery,
                        "retained_detail": {"items": ["中文😀", null, 42]}
                    }),
                });
                assert_eq!(
                    response,
                    json!({
                        "isError": true,
                        "content": [{"type":"text","text":"移动期间内容已变化"}],
                        "structuredContent": {
                            "error": "移动期间内容已变化",
                            "recovery": recovery,
                            "retained_detail": {"items": ["中文😀", null, 42]}
                        }
                    })
                );
            }
        }
    }
    assert_eq!(
        tool_error(Error::new(409, "内容已变化")),
        json!({
            "isError":true,
            "content":[{"type":"text","text":"内容已变化"}]
        })
    );
}
