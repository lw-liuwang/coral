use crate::{Error, Result, string};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{cmp::Ordering, path::Path};

pub const MAX_FILE_BYTES: usize = 16 * 1024 * 1024;
pub type Metadata = Map<String, Value>;
pub fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn safe_parts(relative: &str, empty: bool) -> Result<Vec<&str>> {
    if relative.is_empty() && empty {
        return Ok(vec![]);
    }
    let parts: Vec<_> = relative.split('/').collect();
    if parts.iter().any(|p| {
        p.is_empty()
            || p.starts_with('.')
            || p.contains(['\\', ':'])
            || p.chars().any(|c| c < ' ' || c == '\u{7f}')
    }) {
        return Err(Error::new(400, "无效的知识库相对路径"));
    }
    Ok(parts)
}

pub fn encode_uri(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|c| match c {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'~'
            | b'!'
            | b'\''
            | b'('
            | b')'
            | b'*' => (*c as char).to_string(),
            _ => format!("%{c:02X}"),
        })
        .collect()
}

pub fn resource_uri(id: &str, relative: &str) -> String {
    format!(
        "coral://vault/{id}/{}",
        relative
            .split('/')
            .map(encode_uri)
            .collect::<Vec<_>>()
            .join("/")
    )
}

pub fn parse_uri(uri: &str) -> Result<(String, String)> {
    let rest = uri
        .strip_prefix("coral://vault/")
        .ok_or_else(|| Error::new(400, "需要 coral://vault/<知识库ID>/<文档> 资源 URI"))?;
    let (id, rel) = rest
        .split_once('/')
        .ok_or_else(|| Error::new(400, "资源 URI 无效"))?;
    if !crate::config::valid_id(id) || rel.contains(['?', '#']) {
        return Err(Error::new(400, "资源 URI 无效"));
    }
    let mut parts = vec![];
    for part in rel.split('/') {
        let bytes = part.as_bytes();
        if bytes.iter().enumerate().any(|(i, c)| {
            *c == b'%'
                && (i + 2 >= bytes.len()
                    || !bytes[i + 1].is_ascii_hexdigit()
                    || !bytes[i + 2].is_ascii_hexdigit())
        }) {
            return Err(Error::new(400, "资源 URI 编码无效"));
        }
        let decoded = percent_encoding::percent_decode_str(part)
            .decode_utf8()
            .map_err(|_| Error::new(400, "资源 URI 编码无效"))?;
        if decoded.contains('/') {
            return Err(Error::new(400, "资源 URI 编码无效"));
        }
        parts.push(decoded.into_owned());
    }
    let relative = parts.join("/");
    safe_parts(&relative, false)?;
    Ok((id.into(), relative))
}

pub fn has_frontmatter(raw: &str) -> bool {
    let raw = raw.trim_start_matches('\u{feff}');
    raw.split_once('\n')
        .is_some_and(|(line, _)| line.trim_end() == "---")
}

pub fn parse_markdown(raw: &str) -> Result<(Metadata, String)> {
    let raw = raw.trim_start_matches('\u{feff}');
    if !has_frontmatter(raw) {
        return Ok((Metadata::new(), raw.into()));
    }
    let start = raw.find('\n').unwrap() + 1;
    let mut end = start;
    for line in raw[start..].split_inclusive('\n') {
        if line.trim_end() == "---" {
            let value: Value = serde_yaml::from_str(&raw[start..end])
                .map_err(|_| Error::new(400, "Markdown 的 YAML 属性格式无效"))?;
            let meta = if value.is_null() {
                Metadata::new()
            } else {
                value
                    .as_object()
                    .cloned()
                    .ok_or_else(|| Error::new(400, "Markdown 的 YAML 属性格式无效"))?
            };
            return Ok((meta, raw[end + line.len()..].into()));
        }
        end += line.len();
    }
    Err(Error::new(400, "Markdown 的 YAML 属性格式无效"))
}

pub fn serialize(meta: &Metadata, body: &str) -> Result<Vec<u8>> {
    let yaml = serde_yaml::to_string(meta)
        .map_err(|_| Error::new(400, "Markdown 的 YAML 属性格式无效"))?;
    let raw = format!(
        "---\n{yaml}---\n{}",
        body.strip_prefix('\n').unwrap_or(body)
    )
    .into_bytes();
    if raw.len() > MAX_FILE_BYTES {
        return Err(Error::new(413, "文档超过 16 MiB 大小限制"));
    }
    Ok(raw)
}

pub fn title_for(meta: &Metadata, fallback: &str) -> String {
    meta.get("title")
        .map(string)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback)
        .into()
}
pub fn is_markdown(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
}
pub fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(p, _)| p)
}
pub fn filename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}
pub fn is_index(path: &str) -> bool {
    filename(path).eq_ignore_ascii_case("index.md")
        || filename(path).eq_ignore_ascii_case("index.markdown")
}
pub fn stem(path: &str) -> &str {
    path.rsplit_once('.').map_or(path, |(p, _)| p)
}
pub fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.into()
    } else {
        format!("{dir}/{name}")
    }
}
pub fn json_digest(value: &impl Serialize) -> String {
    digest(&serde_json::to_vec(value).unwrap())
}

pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    fn number<'a>(chars: &mut std::str::Chars<'a>) -> &'a str {
        let rest = chars.as_str();
        while chars.clone().next().is_some_and(|c| c.is_ascii_digit()) {
            chars.next();
        }
        rest[..rest.len() - chars.as_str().len()].trim_start_matches('0')
    }
    let mut aa = a.chars();
    let mut bb = b.chars();
    while let (Some(ac), Some(bc)) = (aa.clone().next(), bb.clone().next()) {
        if ac.is_ascii_digit() && bc.is_ascii_digit() {
            let av = number(&mut aa);
            let bv = number(&mut bb);
            let cmp = av.len().cmp(&bv.len()).then_with(|| av.cmp(bv));
            if cmp != Ordering::Equal {
                return cmp;
            }
        } else {
            let cmp = simple_lower(ac).cmp(&simple_lower(bc));
            if cmp != Ordering::Equal {
                return cmp;
            }
            aa.next();
            bb.next();
        }
    }
    aa.as_str()
        .len()
        .cmp(&bb.as_str().len())
        .then_with(|| a.cmp(b))
}

pub fn document_cmp(a: &str, b: &str) -> Ordering {
    let mut aa = a.split('/').peekable();
    let mut bb = b.split('/').peekable();
    while let (Some(ac), Some(bc)) = (aa.next(), bb.next()) {
        let a_index = aa.peek().is_none() && is_index(ac);
        let b_index = bb.peek().is_none() && is_index(bc);
        let order = b_index.cmp(&a_index).then_with(|| natural_cmp(ac, bc));
        if order != Ordering::Equal {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Heading {
    pub title: String,
    pub level: usize,
    pub offset: usize,
    pub line: usize,
}

pub fn headings(raw: &str) -> Vec<Heading> {
    let mut result = vec![];
    let mut offset = 0;
    let mut fence = String::new();
    let mut front = has_frontmatter(raw);
    for (i, line) in raw.split_inclusive('\n').enumerate() {
        let trimmed = line.trim_end();
        if front {
            if i > 0 && trimmed.trim() == "---" {
                front = false;
            }
        } else if let Some((mark, suffix)) = fence_marker(trimmed) {
            if fence.is_empty() {
                fence = mark.into();
            } else if mark.starts_with(&fence[..1])
                && mark.len() >= fence.len()
                && suffix.trim().is_empty()
            {
                fence.clear();
            }
        } else if fence.is_empty() {
            let text = trimmed.trim_start_matches(' ');
            let level = text.bytes().take_while(|c| *c == b'#').count();
            if trimmed.len() - text.len() <= 3
                && (1..=6).contains(&level)
                && text
                    .as_bytes()
                    .get(level)
                    .is_some_and(u8::is_ascii_whitespace)
            {
                result.push(Heading {
                    title: text[level..].trim().trim_end_matches('#').trim_end().into(),
                    level,
                    offset,
                    line: i + 1,
                });
            }
        }
        offset += line.encode_utf16().count();
    }
    result
}

pub fn fence_marker(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let c = *trimmed.as_bytes().first()?;
    if c != b'`' && c != b'~' {
        return None;
    }
    let count = trimmed.bytes().take_while(|x| *x == c).count();
    (count >= 3).then_some((&trimmed[..count], &trimmed[count..]))
}

pub fn valid_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
pub fn simple_lower(value: char) -> char {
    value.to_lowercase().next().unwrap_or(value)
}
pub fn is_letter_or_digit(value: char) -> bool {
    use unicode_general_category::{GeneralCategory::*, get_general_category};
    matches!(
        get_general_category(value),
        UppercaseLetter
            | LowercaseLetter
            | TitlecaseLetter
            | ModifierLetter
            | OtherLetter
            | DecimalNumber
    )
}
