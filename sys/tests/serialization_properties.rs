use coral::content::{parse_markdown, serialize};
use serde_json::json;

#[test]
fn generated_serialization_preserves_typed_metadata_and_bodies_without_a_leading_lf() {
    let mut strings = [
        "",
        "true",
        "false",
        "null",
        "~",
        "001",
        "1.0",
        "2026-12-09",
        "<&>\nquote: \"😀\"\0",
        "---\nkey: [value]\n...",
        "&anchor *alias !tag",
        "中文 😀 e\u{301}",
        "\r\nCRLF\r\n",
        "\u{feff}BOM",
    ]
    .map(String::from)
    .to_vec();
    strings.extend((0..=u8::MAX).map(|byte| format!("before{}after", char::from(byte))));
    let numbers = [
        json!(i64::MIN),
        json!(-1),
        json!(0),
        json!(1),
        json!(i64::MAX),
        json!(u64::MAX),
        json!(-0.0),
        json!(1.25),
        json!(-123.5),
        json!(f64::MIN_POSITIVE),
        json!(f64::MAX),
    ];
    let bodies = [
        "",
        "# Body\n\nText.\n",
        "中文 😀 e\u{301}\n",
        "\r\nLeading CRLF\r\n",
        "\u{feff}Body BOM\n",
        "---\nnot: [frontmatter\n---\n",
        "\0body control\n",
        "```yaml\nkey: value\n```\n",
    ];
    for (string_index, value) in strings.iter().enumerate() {
        for (number_index, number) in numbers.iter().enumerate() {
            let expected = json!({
                "title": "Existing title",
                "created": "2000-01-02",
                "custom": value,
                "number": number,
                "enabled": string_index % 2 == 0,
                "missing": null,
                "nested": {"": value, "true": true, "null": null, "number": number},
                "tags": [value, "中文", false, null, number],
            })
            .as_object()
            .unwrap()
            .clone();
            let body = bodies[(string_index + number_index) % bodies.len()];
            let raw = serialize(&expected, body).unwrap();
            let (metadata, parsed_body) =
                parse_markdown(std::str::from_utf8(&raw).unwrap()).unwrap();
            assert_eq!(
                metadata, expected,
                "string {string_index}, number {number_index}"
            );
            assert_eq!(
                parsed_body, body,
                "string {string_index}, number {number_index}"
            );
        }
    }
}
