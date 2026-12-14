use coral::{
    config::Config,
    content::{Metadata, digest},
    markdown,
    vault::Registry,
};
use std::{hint::black_box, time::Instant};

#[test]
#[ignore]
fn benchmark_markdown_rendering() {
    let directory = tempfile::tempdir().unwrap();
    let registry = Registry::new(Config {
        data_dir: directory.path().into(),
        ..Config::default()
    })
    .unwrap();
    let vault = registry.vault("default").unwrap();
    std::fs::write(
        vault.root.join("Large.md"),
        "A large target.\n".repeat(32768),
    )
    .unwrap();
    let scan = registry.scan("default").unwrap();
    let documents = &scan.documents;
    let metadata = Metadata::new();
    let cases = [
        (
            "plain",
            "A normal paragraph with **strong** text.\n\n".repeat(5000),
        ),
        (
            "inline_html",
            "Text <span>[[protected]]</span> [[missing]].\n\n".repeat(5000),
        ),
        ("duplicate_headings", "## Same\n\n".repeat(5000)),
        ("wiki_links", "[[Missing]]\n\n".repeat(10000)),
        ("large_link_targets", "[[Large]]\n\n".repeat(2000)),
        (
            "highlighted_code",
            "```rust\nfn example(x: u64) -> u64 { x + 1 }\n```\n\n".repeat(200),
        ),
    ];
    for (name, body) in cases {
        let rendered = markdown::render(&body, documents, None, &metadata);
        let expected = digest(rendered.html.as_bytes());
        let mut samples = Vec::new();
        for _ in 0..5 {
            let start = Instant::now();
            let rendered = markdown::render(black_box(&body), documents, None, &metadata);
            samples.push(start.elapsed().as_micros());
            assert_eq!(digest(rendered.html.as_bytes()), expected);
            black_box(rendered);
        }
        samples.sort_unstable();
        println!(
            "{name}: median_us={} bytes={} sha256={expected}",
            samples[2],
            body.len()
        );
    }
}
