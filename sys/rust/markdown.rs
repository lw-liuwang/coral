use crate::{content::*, vault::Document};
use pulldown_cmark::{CodeBlockKind, CowStr, Event, LinkType, Options, Parser, Tag, TagEnd, html};
use regex::Regex;
use serde::Serialize;
use std::{
    cell::Cell,
    collections::HashMap,
    hash::Hash,
    ops::Range,
    sync::{Arc, LazyLock},
};

pub fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&#34;")
        .replace('\'', "&#39;")
}
fn is_escaped(source: &str, index: usize) -> bool {
    source.as_bytes()[..index]
        .iter()
        .rev()
        .take_while(|c| **c == b'\\')
        .count()
        % 2
        == 1
}
pub fn view_url(uri: &str) -> String {
    format!("/document?uri={}", encode_uri(uri))
}
pub fn edit_url(uri: &str) -> String {
    format!("/edit?uri={}", encode_uri(uri))
}
pub fn heading_id(value: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for c in value.trim().chars().map(simple_lower) {
        if c.is_whitespace() {
            space = true;
        } else if is_letter_or_digit(c) || c == '_' || c == '-' {
            if space && !out.is_empty() {
                out.push('-');
            }
            space = false;
            out.push(c);
        }
    }
    if out.is_empty() {
        "section".into()
    } else {
        out
    }
}
pub fn clean_path(path: &str) -> String {
    let mut parts = vec![];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|s| *s != "..") {
                    parts.pop();
                } else {
                    parts.push(part);
                }
            }
            _ => parts.push(part),
        }
    }
    parts.join("/")
}
pub fn decode_candidates(target: &str) -> Vec<String> {
    let decoded = percent_encoding::percent_decode_str(target)
        .decode_utf8_lossy()
        .into_owned();
    if decoded == target {
        vec![target.into()]
    } else {
        vec![target.into(), decoded]
    }
}
pub(crate) struct LinkIndex<K> {
    paths: HashMap<K, usize>,
    names: HashMap<K, Vec<usize>>,
}
pub(crate) type OwnedLinkIndex = LinkIndex<String>;
fn index_links<'a, K>(documents: &'a [Document]) -> LinkIndex<K>
where
    K: From<&'a str> + Eq + Hash,
{
    let mut paths = HashMap::new();
    let mut names: HashMap<K, Vec<usize>> = HashMap::new();
    for (document_index, d) in documents.iter().enumerate() {
        let base = strip_extension(&d.relative);
        paths.entry(K::from(base)).or_insert(document_index);
        let mut add_name = |key: &'a str| {
            let matches = names.entry(K::from(key)).or_default();
            if matches.last().is_none_or(|last| *last != document_index) {
                matches.push(document_index);
            }
        };
        add_name(base);
        for (index, _) in base.match_indices('/') {
            add_name(&base[index + 1..]);
        }
        if let Some(aliases) = d.metadata.get("aliases").and_then(|v| v.as_array()) {
            for alias in aliases {
                if let Some(value) = alias.as_str() {
                    add_name(value);
                }
            }
        }
    }
    LinkIndex { paths, names }
}
impl LinkIndex<String> {
    pub(crate) fn new(documents: &[Document]) -> Self {
        index_links(documents)
    }
}
enum LinkStorage<'a> {
    Borrowed(LinkIndex<&'a str>),
    Cached(Arc<OwnedLinkIndex>),
}
pub struct Links<'a> {
    documents: &'a [Document],
    storage: LinkStorage<'a>,
}
impl<'a> Links<'a> {
    pub fn new(documents: &'a [Document]) -> Self {
        Self {
            documents,
            storage: LinkStorage::Borrowed(index_links(documents)),
        }
    }
    pub(crate) fn from_cached(documents: &'a [Document], index: Arc<OwnedLinkIndex>) -> Self {
        Self {
            documents,
            storage: LinkStorage::Cached(index),
        }
    }
    fn path(&self, key: &str) -> Option<&Document> {
        let index = match &self.storage {
            LinkStorage::Borrowed(index) => index.paths.get(key),
            LinkStorage::Cached(index) => index.paths.get(key),
        }?;
        Some(&self.documents[*index])
    }
    fn names(&self, key: &str) -> Option<&[usize]> {
        match &self.storage {
            LinkStorage::Borrowed(index) => index.names.get(key),
            LinkStorage::Cached(index) => index.names.get(key),
        }
        .map(Vec::as_slice)
    }
    pub fn resolve<'b>(
        &'b self,
        target: &str,
        current: Option<&'b Document>,
        relative: bool,
    ) -> Option<&'b Document> {
        let mut candidates = decode_candidates(target.split('#').next().unwrap_or(""));
        if relative {
            candidates.reverse();
        }
        for candidate in candidates {
            let base = strip_extension(&candidate);
            if base.is_empty()
                && let Some(d) = current
            {
                return Some(d);
            }
            let local = current
                .map(|d| clean_path(&join(parent(&d.relative), base)))
                .unwrap_or_default();
            if relative {
                if let Some(d) = self.path(strip_extension(&local)) {
                    return Some(d);
                }
                continue;
            }
            if let Some(d) = self.path(base) {
                return Some(d);
            }
            if let Some(d) = self.path(strip_extension(&local)) {
                return Some(d);
            }
            if let Some(matches) = self.names(base) {
                return if matches.len() == 1 {
                    Some(&self.documents[matches[0]])
                } else {
                    None
                };
            }
        }
        None
    }
}
pub fn strip_extension(path: &str) -> &str {
    if is_markdown(path) { stem(path) } else { path }
}
pub fn external_target(target: &str) -> bool {
    target.starts_with('/') || target.starts_with('#') || url::Url::parse(target).is_ok()
}
pub fn dangerous_url(target: &str) -> bool {
    let target = target.trim().to_lowercase();
    target.starts_with("javascript:")
        || target.starts_with("vbscript:")
        || target.starts_with("data:")
}
pub fn image_mime(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => "",
    }
}
static WIKI: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?)\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]").unwrap());
static BRACKET_MATH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\\\(([^\n]+?)\\\)|\\\[([^\n]+?)\\\]").unwrap());
static CAPTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:图|表|Figure|Fig\.?|Table)\s*(?:\d+(?:[.\-–]\d+)*|[一二三四五六七八九十百]+)\s*(?:[:：．、]|\.(?:\D|$))").unwrap()
});
pub fn protected_source(raw: &str) -> Vec<bool> {
    let mut mask = vec![false; raw.len()];
    if let Ok((_, body)) = parse_markdown(raw) {
        mask[..raw.len() - body.len()].fill(true);
    }
    let mut block_start = None;
    for (event, range) in Parser::new_ext(raw, Options::ENABLE_TABLES).into_offset_iter() {
        match event {
            Event::Start(Tag::CodeBlock(_) | Tag::HtmlBlock) => block_start = Some(range.start),
            Event::End(TagEnd::CodeBlock | TagEnd::HtmlBlock) => {
                if let Some(start) = block_start.take() {
                    mask[start..range.end].fill(true);
                }
            }
            Event::Code(_) | Event::InlineHtml(_) => mask[range].fill(true),
            _ => {}
        }
    }
    static HTML: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)<(/?)([a-z][\w:-]*)(?:\s[^<>]*|\s*)>").unwrap());
    let mut opening_tags: HashMap<String, Vec<usize>> = HashMap::new();
    let mut ranges = vec![];
    for caps in HTML.captures_iter(raw) {
        let all = caps.get(0).unwrap();
        let openings = opening_tags.entry(caps[2].to_lowercase()).or_default();
        if caps[1].is_empty() && !all.as_str().ends_with("/>") {
            openings.push(all.start());
        } else if !caps[1].is_empty()
            && let Some(start) = openings.pop()
        {
            ranges.push(start..all.end());
        }
    }
    ranges.sort_by_key(|range| range.start);
    let mut protected_end = 0;
    for range in ranges {
        if range.end > protected_end {
            mask[range.start.max(protected_end)..range.end].fill(true);
            protected_end = range.end;
        }
    }
    mask
}
pub fn wiki_targets(raw: &str) -> Vec<String> {
    let mut mask = protected_source(raw);
    mask_math(raw, &mut mask);
    for caps in BRACKET_MATH.captures_iter(raw) {
        let full = caps.get(0).unwrap();
        if !is_escaped(raw, full.start()) {
            mask[full.start()..full.end()].fill(true);
        }
    }
    WIKI.captures_iter(raw)
        .filter(|c| c.get(1).unwrap().as_str().is_empty() && !mask[c.get(0).unwrap().start()])
        .map(|c| c[2].trim().into())
        .collect()
}
fn mask_math(source: &str, mask: &mut [bool]) {
    for (event, range) in Parser::new_ext(source, Options::ENABLE_MATH).into_offset_iter() {
        if matches!(event, Event::InlineMath(_) | Event::DisplayMath(_)) {
            mask[range].fill(true);
        }
    }
}
fn mask_link_sources(source: &str, mask: &mut [bool]) {
    let parser = Parser::new_ext(
        source,
        Options::ENABLE_TABLES
            | Options::ENABLE_STRIKETHROUGH
            | Options::ENABLE_TASKLISTS
            | Options::ENABLE_MATH,
    );
    let mut protected = vec![false; source.len()];
    for (_, definition) in parser.reference_definitions().iter() {
        protected[definition.span.clone()].fill(true);
    }
    let mut labels = vec![];
    for (event, range) in parser.into_offset_iter() {
        match event {
            Event::Start(Tag::Link { link_type, .. } | Tag::Image { link_type, .. }) => {
                protected[range].fill(true);
                labels.push(matches!(link_type, LinkType::Inline | LinkType::Reference));
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                labels.pop();
            }
            Event::Text(_) if labels.last() == Some(&true) => protected[range].fill(false),
            _ => {}
        }
    }
    for (mask, protected) in mask.iter_mut().zip(protected) {
        *mask |= protected;
    }
}
struct Prepared {
    source: String,
    trusted: HashMap<usize, String>,
    source_maps: Vec<Vec<SourceEdit>>,
}
struct SourceEdit {
    before: Range<usize>,
    after: Range<usize>,
}
impl Prepared {
    fn original_range(&self, range: Range<usize>) -> (Range<usize>, bool) {
        let translate = |mut offset: usize, end: bool| {
            let mut exact = true;
            for edits in self.source_maps.iter().rev() {
                let index = edits.partition_point(|edit| edit.after.start <= offset);
                if let Some(edit) = index.checked_sub(1).map(|index| &edits[index]) {
                    offset = if offset >= edit.after.end {
                        edit.before.end + offset - edit.after.end
                    } else if offset == edit.after.start {
                        edit.before.start
                    } else {
                        exact = false;
                        if end {
                            edit.before.end
                        } else {
                            edit.before.start
                        }
                    };
                }
            }
            (offset, exact)
        };
        let (start, start_exact) = translate(range.start, false);
        let (end, end_exact) = translate(range.end, true);
        (start..end, start_exact && end_exact)
    }
}
fn prepare(body: &str, collect_blocks: bool) -> Prepared {
    let mut mask = if body.contains("[[") || body.contains(r"\(") || body.contains(r"\[") {
        let mut mask = protected_source(body);
        mask_math(body, &mut mask);
        mask
    } else {
        vec![]
    };
    let mut edits = vec![];
    for caps in BRACKET_MATH.captures_iter(body) {
        let full = caps.get(0).unwrap();
        let (value, marker) = match caps.get(1) {
            Some(value) => (value.as_str(), "$"),
            None => (caps.get(2).unwrap().as_str(), "$$"),
        };
        if !mask[full.start()]
            && !is_escaped(body, full.start())
            && !value.is_empty()
            && value.trim() == value
        {
            edits.push((full.start(), full.end(), format!("{marker}{value}{marker}")));
            mask[full.start()..full.end()].fill(true);
        }
    }
    for caps in WIKI.captures_iter(body) {
        let full = caps.get(0).unwrap();
        if mask[full.start()] {
            continue;
        }
        let image = !caps[1].is_empty();
        let target = caps[2].trim();
        let label = caps
            .get(3)
            .map(|m| m.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(target);
        let label = label
            .replace('\\', "\\\\")
            .replace('[', "\\[")
            .replace(']', "\\]");
        let value = format!(
            "{}[{label}](coral-wiki{}:{})",
            if image { "!" } else { "" },
            if image { "-image" } else { "" },
            encode_uri(target)
        );
        edits.push((full.start(), full.end(), value));
    }
    edits.sort_by_key(|edit| edit.0);
    let mut source = String::with_capacity(body.len());
    let mut source_maps = vec![];
    let mut source_edits = vec![];
    let mut offset = 0;
    for (start, end, value) in edits {
        if start < offset {
            continue;
        }
        source.push_str(&body[offset..start]);
        if collect_blocks {
            source_edits.push(SourceEdit {
                before: start..end,
                after: source.len()..source.len() + value.len(),
            });
        }
        source.push_str(&value);
        offset = end;
    }
    source.push_str(&body[offset..]);
    if collect_blocks {
        source_maps.push(source_edits);
    }
    let mut source_edits = vec![];
    let mut out = String::new();
    let (mut fence, mut math) = (String::new(), String::new());
    let mut offset = 0;
    for line in source.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        let trim = line.trim();
        if let Some((mark, suffix)) = fence_marker(line)
            && math.is_empty()
        {
            if fence.is_empty() {
                fence = mark.into();
            } else if mark.starts_with(&fence[..1])
                && mark.len() >= fence.len()
                && suffix.trim().is_empty()
            {
                fence.clear();
            }
        }
        if fence.is_empty() {
            if math.is_empty() && (trim == "$$" || trim == r"\[") {
                math = if trim == "$$" {
                    "$$".into()
                } else {
                    r"\]".into()
                };
                if collect_blocks {
                    source_edits.push(SourceEdit {
                        before: start..offset,
                        after: out.len()..out.len() + "```coral-math\n".len(),
                    });
                }
                out.push_str("```coral-math\n");
                continue;
            }
            if !math.is_empty() && trim == math {
                math.clear();
                if collect_blocks {
                    source_edits.push(SourceEdit {
                        before: start..offset,
                        after: out.len()..out.len() + "```\n".len(),
                    });
                }
                out.push_str("```\n");
                continue;
            }
        }
        out.push_str(line);
    }
    if collect_blocks {
        source_maps.push(source_edits);
    }
    static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\*\*\*([^\n]+?)\*\*\*|\*\*([^\n]+?)\*\*|\*([^\n]+?)\*").unwrap()
    });
    static CJK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}]$").unwrap());
    static PUNCTUATION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\p{P}\p{S}]$").unwrap());
    let mut mask = None;
    let mut edits = vec![];
    let mut offset = 0;
    while let Some(caps) = EMPHASIS.captures_at(&out, offset) {
        let full = caps.get(0).unwrap();
        let inner = (1..=3).find_map(|index| caps.get(index)).unwrap();
        let marker_length = inner.start() - full.start();
        offset = inner.start();
        let before = out[..full.start()]
            .chars()
            .next_back()
            .map(|c| c.to_string())
            .unwrap_or_default();
        let after = out[full.end()..]
            .chars()
            .next()
            .map(|c| c.to_string())
            .unwrap_or_default();
        let first = inner.as_str().chars().next().unwrap().to_string();
        let last = inner.as_str().chars().next_back().unwrap().to_string();
        let cjk_open = CJK.is_match(&before) && PUNCTUATION.is_match(&first);
        let cjk_close = PUNCTUATION.is_match(&last) && CJK.is_match(&after);
        if !cjk_open && !cjk_close {
            continue;
        }
        let can_open = !first.chars().any(char::is_whitespace)
            && (!PUNCTUATION.is_match(&first)
                || before.is_empty()
                || before.chars().any(char::is_whitespace)
                || PUNCTUATION.is_match(&before)
                || cjk_open);
        let can_close = !last.chars().any(char::is_whitespace)
            && (!PUNCTUATION.is_match(&last)
                || after.is_empty()
                || after.chars().any(char::is_whitespace)
                || PUNCTUATION.is_match(&after)
                || cjk_close);
        if !can_open || !can_close || before == "*" || first == "*" || last == "*" || after == "*" {
            continue;
        }
        let mask = mask.get_or_insert_with(|| {
            let mut mask = protected_source(&out);
            mask_math(&out, &mut mask);
            mask_link_sources(&out, &mut mask);
            mask
        });
        if mask[full.start()]
            || mask[inner.end()]
            || is_escaped(&out, full.start())
            || is_escaped(&out, inner.end())
        {
            continue;
        }
        if marker_length != 2 {
            edits.push((full.start(), full.start() + 1, "<em>"));
        }
        if marker_length != 1 {
            edits.push((inner.start() - 2, inner.start(), "<strong>"));
            edits.push((inner.end(), inner.end() + 2, "</strong>"));
        }
        if marker_length != 2 {
            edits.push((full.end() - 1, full.end(), "</em>"));
        }
        offset = full.end();
    }
    let mut source = String::new();
    let mut trusted = HashMap::new();
    let mut source_edits = vec![];
    let mut offset = 0;
    for (start, end, html) in edits {
        if start < offset {
            continue;
        }
        source.push_str(&out[offset..start]);
        trusted.insert(source.len(), html.to_string());
        if collect_blocks {
            source_edits.push(SourceEdit {
                before: start..end,
                after: source.len()..source.len() + html.len(),
            });
        }
        source.push_str(html);
        offset = end;
    }
    source.push_str(&out[offset..]);
    if collect_blocks {
        source_maps.push(source_edits);
    }
    Prepared {
        source,
        trusted,
        source_maps,
    }
}
#[derive(Clone, Serialize)]
pub struct RenderedHeading {
    pub id: String,
    pub title: String,
    pub level: usize,
}
#[derive(Clone)]
pub struct Rendered {
    pub html: String,
    pub headings: Vec<RenderedHeading>,
}
#[derive(Debug, Serialize)]
pub struct LiveRange {
    pub from: usize,
    pub to: usize,
}
#[derive(Debug, Serialize)]
pub struct LiveBlock {
    pub from: usize,
    pub to: usize,
    pub html: String,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cells: Vec<LiveRange>,
}
struct SourceBlock {
    events: Range<usize>,
    source: Range<usize>,
    kind: &'static str,
    cells: Vec<Range<usize>>,
}
fn source_blocks(events: &[Event<'_>], ranges: &[Range<usize>]) -> Vec<SourceBlock> {
    let mut blocks = vec![];
    let mut depth = 0;
    let mut start = 0;
    for (index, event) in events.iter().enumerate() {
        match event {
            Event::Start(_) => {
                if depth == 0 {
                    start = index;
                }
                depth += 1;
            }
            Event::End(_) => {
                depth -= 1;
                if depth != 0 {
                    continue;
                }
                let block = &events[start..=index];
                let kind = match &events[start] {
                    Event::Start(Tag::CodeBlock(kind)) => match kind {
                        CodeBlockKind::Fenced(info) => {
                            let mut words = info.split_whitespace();
                            match words.next().unwrap_or("").to_ascii_lowercase().as_str() {
                                "math" | "tex" | "coral-math" => "math",
                                "mermaid" => "mermaid",
                                "html"
                                    if words
                                        .next()
                                        .is_none_or(|s| !s.eq_ignore_ascii_case("source")) =>
                                {
                                    "html"
                                }
                                _ => "code",
                            }
                        }
                        CodeBlockKind::Indented => "code",
                    },
                    Event::Start(Tag::Table(_)) => "table",
                    Event::Start(Tag::HtmlBlock) => "html",
                    _ if block
                        .iter()
                        .any(|event| matches!(event, Event::Start(Tag::Image { .. }))) =>
                    {
                        "image"
                    }
                    _ if block.iter().any(|event| match event {
                        Event::InlineMath(_) | Event::DisplayMath(_) | Event::InlineHtml(_) => true,
                        Event::Start(Tag::Link {
                            link_type,
                            dest_url,
                            ..
                        }) => {
                            matches!(
                                link_type,
                                LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut
                            ) || dest_url.starts_with("coral-wiki:")
                        }
                        _ => false,
                    }) =>
                    {
                        "paragraph"
                    }
                    _ => continue,
                };
                let mut cells = vec![];
                let mut cell_start = None;
                let mut row_end = 0;
                let mut complete_cells = true;
                for cell_index in start..=index {
                    match events[cell_index] {
                        Event::Start(Tag::TableHead | Tag::TableRow) => {
                            row_end = ranges[cell_index].end;
                        }
                        Event::Start(Tag::TableCell) => {
                            let range = &ranges[cell_index];
                            if range.start == range.end && range.end == row_end {
                                complete_cells = false;
                            }
                            cell_start = Some(range.start);
                        }
                        Event::End(TagEnd::TableCell) => {
                            if let Some(from) = cell_start.take() {
                                cells.push(from..ranges[cell_index].end);
                            }
                        }
                        _ => {}
                    }
                }
                if !complete_cells {
                    cells.clear();
                }
                blocks.push(SourceBlock {
                    events: start..index + 1,
                    source: ranges[start].start..ranges[index].end,
                    kind,
                    cells,
                });
            }
            _ => {}
        }
    }
    blocks
}
struct BlockHtml<'a> {
    html: &'a mut String,
    active: &'a Cell<Option<usize>>,
    ranges: &'a mut [Range<usize>],
}
impl std::fmt::Write for BlockHtml<'_> {
    fn write_str(&mut self, value: &str) -> std::fmt::Result {
        if value.is_empty() {
            return Ok(());
        }
        let start = self.html.len();
        self.html.push_str(value);
        if let Some(index) = self.active.get() {
            let range = &mut self.ranges[index];
            if range.start == range.end {
                range.start = start;
            }
            range.end = self.html.len();
        }
        Ok(())
    }
}
pub fn render_preview(
    body: &str,
    documents: &[Document],
    current: Option<&Document>,
    metadata: &Metadata,
) -> (Rendered, Vec<LiveBlock>) {
    render_document(body, &Links::new(documents), current, metadata, true)
}
pub fn render(
    body: &str,
    documents: &[Document],
    current: Option<&Document>,
    metadata: &Metadata,
) -> Rendered {
    render_with_links(body, &Links::new(documents), current, metadata)
}
pub(crate) fn render_with_links(
    body: &str,
    links: &Links<'_>,
    current: Option<&Document>,
    metadata: &Metadata,
) -> Rendered {
    render_document(body, links, current, metadata, false).0
}
fn render_document(
    body: &str,
    links: &Links<'_>,
    current: Option<&Document>,
    metadata: &Metadata,
    collect_blocks: bool,
) -> (Rendered, Vec<LiveBlock>) {
    let prepared = prepare(body, collect_blocks);
    let parsed: Vec<_> = Parser::new_ext(
        &prepared.source,
        Options::ENABLE_TABLES
            | Options::ENABLE_STRIKETHROUGH
            | Options::ENABLE_TASKLISTS
            | Options::ENABLE_MATH,
    )
    .into_offset_iter()
    .collect();
    let ranges: Vec<_> = parsed.iter().map(|(_, range)| range.clone()).collect();
    let events: Vec<_> = parsed.into_iter().map(|(event, _)| event).collect();
    let blocks = if collect_blocks {
        source_blocks(&events, &ranges)
    } else {
        vec![]
    };
    let mut event_blocks = vec![None; if collect_blocks { events.len() } else { 0 }];
    for (index, block) in blocks.iter().enumerate() {
        event_blocks[block.events.clone()].fill(Some(index));
    }
    let mut output = vec![];
    let mut output_blocks = vec![];
    let mut headings = vec![];
    let mut ids: HashMap<String, usize> = HashMap::new();
    let mut stack = vec![];
    let mut previous_visual = false;
    let mut paragraph_visual = false;
    let mut i = 0;
    let indented = metadata.get("paragraph_indent").map_or_else(
        || metadata.get("coral_language").is_some_and(|v| v == "en"),
        |v| v == "2em",
    );
    let raw = |s: String| Event::Html(CowStr::Boxed(s.into_boxed_str()));
    while i < events.len() {
        let event_index = i;
        let output_start = output.len();
        let event = events[i].clone();
        match event{
            Event::Start(Tag::CodeBlock(kind))=>{
                let info=match kind{CodeBlockKind::Fenced(info)=>info.to_string(),_=>String::new()};let mut code=String::new();i+=1;
                while i<events.len()&&!matches!(events[i],Event::End(TagEnd::CodeBlock)){if let Event::Text(value)=&events[i]{code.push_str(value);}i+=1;}
                let language=info.split_whitespace().next().unwrap_or("");let escaped=escape(&code);
                let copy=format!(r#"<div class="code-block-tools"><button class="btn small" type="button" data-copy="{escaped}" aria-label="复制代码" title="复制代码">复制代码</button></div>"#);
                let html=match language.to_ascii_lowercase().as_str(){
                    "html" if info.split_whitespace().nth(1).is_none_or(|s|!s.eq_ignore_ascii_case("source"))=>format!("<div class=\"html-diagram\" data-html><details class=\"html-source\"><summary>查看 HTML 源码</summary><div class=\"code-block\">{copy}<pre><code class=\"language-html\">{escaped}</code></pre></div></details></div>\n"),
                    "mermaid"=>format!("<div class=\"mermaid-diagram\" data-mermaid><div class=\"code-block\">{copy}<pre><code class=\"language-mermaid\">{escaped}</code></pre></div></div>\n"),
                    "math"|"tex"|"coral-math"=>format!("<div class=\"math-expression math-display katex-block\" data-math-display data-tex=\"{}\">{escaped}</div>\n",escape(code.trim())),
                    _=>format!("<div class=\"code-block\">{copy}<pre class=\"hljs-chroma\"><code class=\"language-{}\">{}</code></pre></div>\n",escape(language),highlight_code(&code,language))
                };output.push(raw(html));previous_visual=true;
            },
            Event::Start(Tag::Heading{level,..})=>{
                let mut title=String::new();let mut j=i+1;
                while j<events.len()&&!matches!(events[j],Event::End(TagEnd::Heading(_))){match &events[j]{Event::Text(s)|Event::Code(s)|Event::InlineMath(s)=>title.push_str(s),Event::SoftBreak|Event::HardBreak=>title.push(' '),_=>{}}j+=1;}
                let base=heading_id(&title);let mut id=base.clone();
                if let Some(mut n)=ids.get(&base).copied(){loop{id=format!("{base}-{n}");n+=1;if !ids.contains_key(&id){break;}}ids.insert(base,n);}
                ids.insert(id.clone(),1);
                let number=level as usize;headings.push(RenderedHeading{id:id.clone(),title:title.trim().into(),level:number});
                output.push(raw(format!("<h{number} id=\"{}\">",escape(&id))));stack.push(TagEnd::Heading(level));previous_visual=false;
            },
            Event::End(TagEnd::Heading(level))=>{stack.pop();output.push(raw(format!("</h{}>\n",level as usize)));},
            Event::Start(Tag::Paragraph)=>{
                let mut plain=String::new();let mut image=false;let mut narrative=false;
                for next in &events[i+1..]{if matches!(next,Event::End(TagEnd::Paragraph)){break;}match next{Event::Text(s)=>{plain.push_str(s);if !s.trim().is_empty(){narrative=true;}},Event::Start(Tag::Image{..})=>image=true,Event::Start(Tag::Emphasis|Tag::Strong|Tag::Link{..})=>narrative=true,_=>{}}}
                let indent=indented&&stack.is_empty()&&narrative&&!plain.trim().is_empty()&&!image&&!(previous_visual&&CAPTION.is_match(plain.trim()));
                output.push(raw(if indent{"<p class=\"paragraph-indent\">".into()}else{"<p>".into()}));stack.push(TagEnd::Paragraph);paragraph_visual=image;
            },
            Event::End(TagEnd::Paragraph)=>{stack.pop();output.push(raw("</p>\n".into()));previous_visual=paragraph_visual;},
            Event::Start(Tag::Image{dest_url,title,..})=>{
                let mut label=String::new();i+=1;while i<events.len()&&!matches!(events[i],Event::End(TagEnd::Image)){if let Event::Text(value)|Event::Code(value)=&events[i]{label.push_str(value);}i+=1;}
                let (target,width)=if let Some(encoded)=dest_url.strip_prefix("coral-wiki-image:"){
                    let target=percent_encoding::percent_decode_str(encoded).decode_utf8_lossy();let width=if label.len()<=4&&label.parse::<usize>().is_ok(){format!(" width=\"{}\"",escape(&label))}else{String::new()};label=target.to_string();(image_url(&target,current,true),width)
                }else{(image_url(&dest_url,current,false),String::new())};
                let title=if title.is_empty(){String::new()}else{format!(" title=\"{}\"",escape(&title))};output.push(raw(format!("<img src=\"{}\" alt=\"{}\"{title}{width}>",escape(&target),escape(&label))));
            },
            Event::Start(Tag::Link{dest_url,title,..})=>{
                let (target,class)=if let Some(encoded)=dest_url.strip_prefix("coral-wiki:"){
                    let target=percent_encoding::percent_decode_str(encoded).decode_utf8_lossy();
                    if let Some(d)=links.resolve(&target,current,false){let fragment=target.split_once('#').map(|(_,f)|format!("#{}",encode_uri(&heading_id(f)))).unwrap_or_default();(format!("{}{fragment}",view_url(&d.uri)),"")}
                    else{(format!("/new?vault={}&title={}",current.map(|d|d.vault_id.as_str()).unwrap_or("default"),encode_uri(target.split('#').next().unwrap_or("")))," class=\"broken\" title=\"页面不存在\"")}
                }else if dest_url.starts_with("coral://vault/"){
                    let (uri,fragment)=dest_url.split_once('#').map_or((dest_url.as_ref(),""),|(a,b)|(a,b));(format!("{}{}",view_url(uri),if fragment.is_empty(){String::new()}else{format!("#{}",encode_uri(&heading_id(fragment)))}),"")
                }else if current.is_some()&&!external_target(&dest_url)&&is_markdown(dest_url.split('#').next().unwrap_or("")){
                    match links.resolve(&dest_url,current,true){Some(d)=>{let fragment=dest_url.split_once('#').map(|(_,f)|format!("#{}",encode_uri(&heading_id(&percent_encoding::percent_decode_str(f).decode_utf8_lossy())))).unwrap_or_default();(format!("{}{fragment}",view_url(&d.uri)),"")},None=>(dest_url.to_string()," class=\"broken\"")}
                }else{(if dangerous_url(&dest_url){String::new()}else{dest_url.to_string()},"")};
                let title=if title.is_empty(){String::new()}else{format!(" title=\"{}\"",escape(&title))};output.push(raw(format!("<a href=\"{}\"{class}{title}>",escape(&target))));stack.push(TagEnd::Link);
            },
            Event::End(TagEnd::Link)=>{stack.pop();output.push(raw("</a>".into()));},
            Event::InlineMath(value)=>output.push(raw(format!("<span class=\"math-expression\" data-tex=\"{}\">{}</span>",escape(&value),escape(&value)))),
            Event::DisplayMath(value)=>output.push(raw(format!("<div class=\"math-expression math-display katex-block\" data-math-display data-tex=\"{}\">{}</div>",escape(value.trim()),escape(&value)))),
            Event::Html(value)|Event::InlineHtml(value)=>output.push(raw(if prepared.trusted.get(&ranges[i].start).is_some_and(|html|html==value.as_ref()){value.to_string()}else{escape(&value)})),
            Event::Start(tag)=>{stack.push(tag.to_end());output.push(Event::Start(tag));},
            Event::End(tag)=>{stack.pop();if tag==TagEnd::Table{previous_visual=true;}output.push(Event::End(tag));},
            other=>output.push(other)
        }
        if collect_blocks {
            output_blocks.extend(std::iter::repeat_n(
                event_blocks[event_index],
                output.len() - output_start,
            ));
        }
        i += 1;
    }
    let mut html = String::new();
    let mut live_blocks = vec![];
    if collect_blocks {
        let active = Cell::new(None);
        let mut html_ranges = vec![0..0; blocks.len()];
        html::write_html_fmt(
            BlockHtml {
                html: &mut html,
                active: &active,
                ranges: &mut html_ranges,
            },
            output.into_iter().zip(output_blocks).map(|(event, block)| {
                active.set(block);
                event
            }),
        )
        .unwrap();
        let mut byte_offset = 0;
        let mut utf16_offset = 0;
        let mut source_offset = |offset| {
            utf16_offset += body[byte_offset..offset].encode_utf16().count();
            byte_offset = offset;
            utf16_offset
        };
        for (block, html_range) in blocks.into_iter().zip(html_ranges) {
            let (source, _) = prepared.original_range(block.source);
            let from = source_offset(source.start);
            let cells = block
                .cells
                .into_iter()
                .map(|cell| {
                    let (cell, exact) = prepared.original_range(cell);
                    if !exact {
                        return None;
                    }
                    let source = &body[cell.clone()];
                    let start =
                        cell.start + source.len() - source.trim_start_matches([' ', '\t']).len();
                    Some(start..start + source.trim_matches([' ', '\t']).len())
                })
                .collect::<Option<Vec<_>>>()
                .unwrap_or_default()
                .into_iter()
                .map(|cell| LiveRange {
                    from: source_offset(cell.start),
                    to: source_offset(cell.end),
                })
                .collect();
            live_blocks.push(LiveBlock {
                from,
                to: source_offset(source.end),
                html: html[html_range].to_string(),
                kind: block.kind,
                cells,
            });
        }
    } else {
        html::push_html(&mut html, output.into_iter());
    }
    (Rendered { html, headings }, live_blocks)
}
fn image_url(target: &str, current: Option<&Document>, wiki: bool) -> String {
    if let Some(d) = current
        && !external_target(target)
    {
        let decoded = if wiki {
            target.to_string()
        } else {
            percent_encoding::percent_decode_str(target)
                .decode_utf8_lossy()
                .into_owned()
        };
        let relative = clean_path(&join(parent(&d.relative), &decoded));
        if safe_parts(&relative, false).is_err() {
            return String::new();
        }
        if !image_mime(&relative).is_empty() {
            return format!(
                "/asset?uri={}",
                encode_uri(&resource_uri(&d.vault_id, &relative))
            );
        }
    }
    if dangerous_url(target) {
        String::new()
    } else {
        target.into()
    }
}
pub fn highlight_code(code: &str, language: &str) -> String {
    use syntect::{
        html::{ClassStyle, ClassedHTMLGenerator},
        parsing::SyntaxSet,
        util::LinesWithEndings,
    };
    static SYNTAX: LazyLock<SyntaxSet> = LazyLock::new(SyntaxSet::load_defaults_newlines);
    let language =
        if language.eq_ignore_ascii_case("typescript") || language.eq_ignore_ascii_case("ts") {
            "js"
        } else {
            language
        };
    let Some(syntax) = SYNTAX.find_syntax_by_token(language) else {
        return escape(code);
    };
    let mut generator = ClassedHTMLGenerator::new_with_class_style(
        syntax,
        &SYNTAX,
        ClassStyle::SpacedPrefixed { prefix: "hljs-" },
    );
    for line in LinesWithEndings::from(code) {
        if generator
            .parse_html_for_line_which_includes_newline(line)
            .is_err()
        {
            return escape(code);
        }
    }
    generator.finalize()
}
pub fn syntax_css() -> &'static str {
    static CSS: LazyLock<String> = LazyLock::new(|| {
        use syntect::{
            highlighting::ThemeSet,
            html::{ClassStyle, css_for_theme_with_class_style},
        };
        let themes = ThemeSet::load_defaults();
        css_for_theme_with_class_style(
            &themes.themes["InspiredGitHub"],
            ClassStyle::SpacedPrefixed { prefix: "hljs-" },
        )
        .unwrap()
    });
    &CSS
}
