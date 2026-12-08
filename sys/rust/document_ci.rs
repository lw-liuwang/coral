use crate::{
    Error, Result,
    content::{MAX_FILE_BYTES, digest, fence_marker, parse_markdown},
};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

pub const CHECK_NAMES: [&str; 5] = [
    "scope_and_counting",
    "vocabulary_and_meaning",
    "grammar_and_voice",
    "instructions_and_conditions",
    "clarity_and_consistency",
];
static CONTRACTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:(?:don|doesn|didn|isn|aren|wasn|weren|hasn|haven|hadn|can|couldn|mustn|needn|shouldn|wouldn|won|shan)['’]t|(?:I|you|we|they|he|she|it)['’](?:m|re|ve|ll|d))\b").unwrap()
});
static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+(?:[-_'’./][\p{L}\p{N}]+)*").unwrap());
static LITERAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("\"[^\"\n]*\"|“[^”]*”|‘[^’]*’|\\$[^$\\n]+\\$").unwrap());
static COUNT_ATOM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:[A-Za-z]\.){2,}|\b[0-9]+(?:[.,][0-9]+)*\s+(?:degrees Celsius|degrees Fahrenheit|kilograms|kilometers|millimeters|centimeters|milliliters|milligrams|seconds|minutes|hours|meters|metres|volts|watts|kg|mg|km|cm|mm|ms|Hz|MHz|kHz|kPa|MPa|mL|ml|rpm|psi|ft|lb|°C|°F|m|s|g|A|V|W|L)\b").unwrap()
});
static NON_LATIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{Letter}&&[^\p{Latin}]]").unwrap());
static DIRECTIVE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^<!--\s*ste:mode\s+(procedural|descriptive)\s*-->$").unwrap());

struct Scan<'a> {
    source: &'a str,
    lines: Vec<usize>,
    findings: Vec<Value>,
    sentences: Vec<Value>,
}
impl Scan<'_> {
    fn point(&self, offset: usize) -> (usize, usize) {
        let index = self
            .lines
            .partition_point(|i| *i <= offset)
            .saturating_sub(1);
        (
            index + 1,
            self.source[self.lines[index]..offset].chars().count() + 1,
        )
    }
    fn finding(&mut self, rule: &str, offset: usize, message: impl Into<String>, suggestion: &str) {
        let (line, column) = self.point(offset);
        self.findings.push(json!({"rule":rule,"line":line,"column":column,"message":message.into(),"suggestion":suggestion}));
    }
    fn prose(&mut self, text: &str, positions: &[usize], mut mode: &str, paragraph: bool) {
        let mut view = text.as_bytes().to_vec();
        for span in LITERAL.find_iter(text) {
            blank(&mut view, span.start(), span.end(), true);
        }
        let upper = String::from_utf8_lossy(&view).trim_start().to_uppercase();
        if upper.starts_with("NOTE:") || upper.starts_with("NOTES:") {
            mode = "descriptive";
        }
        if upper.starts_with("WARNING:") || upper.starts_with("CAUTION:") {
            mode = "procedural";
        }
        let mut counter = view.clone();
        let (mut depth, mut open) = (0, 0);
        for (i, c) in view.iter().enumerate() {
            if *c == b'(' {
                if depth == 0 {
                    open = i;
                }
                depth += 1;
            }
            if *c == b')' && depth > 0 {
                depth -= 1;
                if depth == 0 {
                    blank(&mut counter, open, i + 1, true);
                }
            }
        }
        for span in COUNT_ATOM.find_iter(&String::from_utf8_lossy(&counter.clone())) {
            blank(&mut counter, span.start(), span.end(), true);
        }
        let counter = String::from_utf8(counter).unwrap();
        let view = String::from_utf8(view).unwrap();
        let mut boundaries = vec![];
        for (i, c) in counter.char_indices() {
            let end = i + c.len_utf8();
            if ".!?。！？".contains(c)
                && (end == counter.len()
                    || !c.is_ascii()
                    || counter[end..].starts_with(char::is_whitespace))
            {
                boundaries.push(end);
            }
        }
        if boundaries.last().copied().unwrap_or(0) < counter.len() {
            boundaries.push(counter.len());
        }
        let mut start = 0;
        let mut count = 0;
        for end in boundaries {
            let prose = &view[start..end];
            let words: Vec<_> = WORD.find_iter(&counter[start..end]).collect();
            if words.is_empty() || NON_LATIN.is_match(prose) {
                start = end;
                continue;
            }
            for (i, c) in prose.char_indices() {
                if c == ';' {
                    self.finding(
                        "STE-8.1",
                        positions[start + i],
                        "A semicolon is not permitted in English prose.",
                        "Use a period or rewrite the sentence.",
                    );
                }
            }
            for span in CONTRACTION.find_iter(prose) {
                self.finding(
                    "STE-4.2",
                    positions[start + span.start()],
                    "Use the full form of this contraction.",
                    "Expand the contraction without changing its meaning.",
                );
            }
            let (limit, rule) = if mode == "procedural" {
                (20, "STE-5.1")
            } else {
                (25, "STE-6.3")
            };
            let at = positions[start + words[0].start()];
            let (line, column) = self.point(at);
            self.sentences.push(json!({"line":line,"column":column,"word_count":words.len(),"mode":mode,"limit":limit}));
            if words.len() > limit {
                self.finding(
                    rule,
                    at,
                    format!(
                        "{} words exceed the {limit}-word {mode} limit.",
                        words.len()
                    ),
                    "Split the sentence and preserve its conditions and meaning.",
                );
            }
            count += 1;
            start = end;
        }
        if paragraph && mode == "descriptive" && count > 6 {
            self.finding(
                "STE-6.6",
                positions[0],
                format!("{count} English sentences exceed the six-sentence paragraph limit."),
                "Split the paragraph by topic.",
            );
        }
    }
}
fn blank(view: &mut [u8], start: usize, end: usize, atom: bool) {
    for c in &mut view[start..end] {
        if *c != b'\n' && *c != b'\r' {
            *c = b' ';
        }
    }
    if atom && start < end {
        view[start] = b'X';
    }
}

pub fn check(content: &str, default_mode: &str, review: Option<&Value>) -> Result<Value> {
    if content.len() > MAX_FILE_BYTES {
        return Err(Error::new(400, "正文必须是 UTF-8 文本，且不能超过 16 MiB"));
    }
    let (_, body) = parse_markdown(content)?;
    let base = content.len() - body.len();
    let mode = if default_mode.is_empty() {
        "descriptive"
    } else {
        default_mode
    };
    if mode != "descriptive" && mode != "procedural" {
        return Err(Error::new(400, "CI 模式无效"));
    }
    let mut scan = Scan {
        source: content,
        lines: vec![0],
        findings: vec![],
        sentences: vec![],
    };
    scan.lines
        .extend(content.match_indices('\n').map(|(i, _)| i + 1));
    let (mut fence, mut fence_offset, mut position) = (String::new(), 0, 0);
    let mut comment = false;
    for line in body.split_inclusive('\n') {
        let trimmed = line.trim();
        if fence.is_empty() && (comment || trimmed.starts_with("<!--")) {
            comment = !trimmed.contains("-->");
        } else if let Some((mark, suffix)) = fence_marker(line) {
            if fence.is_empty() {
                fence = mark.into();
                fence_offset = position;
            } else if mark.starts_with(&fence[..1])
                && mark.len() >= fence.len()
                && suffix.trim().is_empty()
            {
                fence.clear();
            }
        }
        position += line.len();
    }
    if !fence.is_empty() {
        scan.finding(
            "INPUT.MARKUP",
            base + fence_offset,
            "Unclosed fenced code block hides document text.",
            "Close the code fence before submitting.",
        );
    }
    let (mut text, mut positions) = (String::new(), vec![]);
    let mut current_mode = mode.to_string();
    let mut excluded: usize = 0;
    let flush = |scan: &mut Scan<'_>, text: &mut String, positions: &mut Vec<usize>, mode: &str| {
        if !text.trim().is_empty() {
            scan.prose(text, positions, mode, true);
        }
        text.clear();
        positions.clear();
    };
    for (event, range) in Parser::new_ext(
        &body,
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS,
    )
    .into_offset_iter()
    {
        match event {
            Event::Start(Tag::Heading { .. } | Tag::CodeBlock(_) | Tag::Image { .. }) => {
                if excluded == 0 {
                    flush(&mut scan, &mut text, &mut positions, &current_mode);
                }
                excluded += 1;
            }
            Event::End(TagEnd::Heading(_) | TagEnd::CodeBlock | TagEnd::Image) => {
                excluded = excluded.saturating_sub(1);
            }
            _ if excluded > 0 => {}
            Event::Start(Tag::Paragraph | Tag::TableCell | Tag::Item)
            | Event::End(TagEnd::Paragraph | TagEnd::TableCell | TagEnd::Item) => {
                flush(&mut scan, &mut text, &mut positions, &current_mode)
            }
            Event::Text(value) => {
                let exact = body.get(range.clone()) == Some(value.as_ref());
                for (i, c) in value.char_indices() {
                    text.push(c);
                    positions.extend(std::iter::repeat_n(
                        base + range.start + if exact { i } else { 0 },
                        c.len_utf8(),
                    ));
                }
            }
            Event::Code(_) => {
                text.push('X');
                positions.push(base + range.start);
            }
            Event::SoftBreak | Event::HardBreak => {
                text.push('\n');
                positions.push(base + range.start);
            }
            Event::Html(value) | Event::InlineHtml(value) => {
                let value = value.trim();
                if let Some(caps) = DIRECTIVE.captures(value) {
                    flush(&mut scan, &mut text, &mut positions, &current_mode);
                    current_mode = caps[1].into();
                } else if value.starts_with("<!--") && !value.contains("-->") {
                    scan.finding(
                        "INPUT.MARKUP",
                        base + range.start,
                        "Unclosed HTML comment hides document text.",
                        "Close the comment before submitting.",
                    );
                } else if value.starts_with("<!-- ste:") {
                    scan.finding(
                        "INPUT.DIRECTIVE",
                        base + range.start,
                        "Unknown STE directive.",
                        "Use ste:mode procedural or ste:mode descriptive.",
                    );
                }
            }
            _ => {}
        }
    }
    flush(&mut scan, &mut text, &mut positions, &current_mode);
    let hash = digest(content.as_bytes());
    let mut issues = vec![];
    let mut semantic = "pending";
    let mut failed = !scan.findings.is_empty();
    if let Some(review) = review {
        semantic = "completed";
        if review["content_sha256"] != hash {
            issues.push("Review hash does not match the final content. Review the changed text and recompute content_sha256.".to_string());
        }
        if review["checks"]
            .as_object()
            .is_none_or(|checks| checks.len() != 5)
        {
            issues.push("Review must contain exactly the five required check groups.".into());
        }
        for name in CHECK_NAMES {
            let value = &review["checks"][name];
            let status = value["status"].as_str().unwrap_or("");
            if value["reason"].as_str().is_none_or(|s| s.trim().is_empty())
                || status != "pass" && status != "not_applicable"
            {
                issues.push(format!("{name}: supply a passing or inapplicable result with document-specific evidence."));
            }
            if status == "fail" {
                failed = true;
            }
        }
        if !issues.is_empty() {
            semantic = "incomplete";
        }
    } else {
        issues.push(
            "Contextual agent review is required before saving, even when the fixed checks pass."
                .into(),
        );
    }
    let status = if failed {
        "failed"
    } else if semantic == "completed" {
        "passed"
    } else {
        "incomplete"
    };
    let mut report = json!({"status":status,"content_sha256":hash,"mode":mode,"findings":scan.findings,"sentence_metrics":scan.sentences,"required_checks":CHECK_NAMES,"semantic_review":semantic,"review_issues":issues,"next_step":if status=="passed"{"Save, then read back the returned URI and version."}else{"Read get_writing_guide(topic=ci). Review and repair this draft in context. Resubmit complete content with ci_review bound to its final SHA-256. The server runs fixed checks again before saving."},"limits":"Fixed checks cover Markdown structure and English STE sentence length, paragraph length, semicolons and contractions. Vocabulary, grammar, clarity and fidelity require agent review in both languages. No restricted STE dictionary is bundled. This is not STE certification."});
    if let Some(review) = review {
        report["agent_review"] = review.clone();
    }
    Ok(report)
}
