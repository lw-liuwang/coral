use crate::{Error, Result, content::*, vault::*};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone)]
pub struct Token {
    pub value: String,
    pub start: usize,
    pub end: usize,
}
pub(crate) struct SearchIndex {
    title: Vec<Token>,
    body: Vec<Token>,
}

#[derive(Clone)]
pub struct Hit {
    pub start: usize,
    pub end: usize,
    pub term: usize,
}
pub fn tokens(text: &str) -> Vec<Token> {
    let mut out = vec![];
    let mut word = String::new();
    let mut start = 0;
    for (i, c) in text.char_indices() {
        if ('\u{3000}'..='\u{9fff}').contains(&c) || ('\u{ff00}'..='\u{ffef}').contains(&c) {
            if !word.is_empty() {
                out.push(Token {
                    value: std::mem::take(&mut word),
                    start,
                    end: i,
                });
            }
            out.push(Token {
                value: c.to_lowercase().to_string(),
                start: i,
                end: i + c.len_utf8(),
            });
            continue;
        }
        if is_letter_or_digit(c)
            || unicode_general_category::get_general_category(c)
                == unicode_general_category::GeneralCategory::PrivateUse
        {
            if word.is_empty() {
                start = i;
            }
            let lower = simple_lower(c);
            let normalized = if lower.is_ascii() {
                lower
            } else if lower == 'ſ' {
                's'
            } else {
                let text = lower.to_string();
                let mut decomposed = text.nfd();
                let first = decomposed.next().unwrap();
                if first.is_ascii_lowercase()
                    && decomposed
                        .next()
                        .is_some_and(unicode_normalization::char::is_combining_mark)
                    && decomposed.next().is_none()
                {
                    first
                } else {
                    lower
                }
            };
            word.push(normalized);
        } else if matches!(c,'\u{300}'..='\u{304}'|'\u{306}'..='\u{30c}'|'\u{30f}'|'\u{311}'|'\u{31b}'|'\u{323}'..='\u{328}'|'\u{32d}'|'\u{32e}'|'\u{330}'|'\u{331}')
        {
        } else if !word.is_empty() {
            out.push(Token {
                value: std::mem::take(&mut word),
                start,
                end: i,
            });
        }
    }
    if !word.is_empty() {
        out.push(Token {
            value: word,
            start,
            end: text.len(),
        });
    }
    out
}
pub fn query_hits(tokens: &[Token], phrases: &[Vec<Token>]) -> Vec<Hit> {
    let mut out = vec![];
    for (term, phrase) in phrases.iter().enumerate() {
        if phrase.is_empty() {
            continue;
        }
        for (i, window) in tokens.windows(phrase.len()).enumerate() {
            if window.iter().zip(phrase).all(|(a, b)| a.value == b.value) {
                out.push(Hit {
                    start: tokens[i].start,
                    end: tokens[i + phrase.len() - 1].end,
                    term,
                });
            }
        }
    }
    out.sort_by_key(|h| (h.start, h.end));
    out
}
fn snippet(document: &Document, hits: &[Hit]) -> (String, usize) {
    let (mut best_start, mut best_count, mut best_span, mut left) = (0, 0, usize::MAX, 0);
    let mut counts = HashMap::<usize, usize>::new();
    for (right, hit) in hits.iter().enumerate() {
        *counts.entry(hit.term).or_default() += 1;
        while left < right
            && document.body[hits[left].start..hit.end]
                .encode_utf16()
                .count()
                > 250
        {
            let count = counts.get_mut(&hits[left].term).unwrap();
            *count -= 1;
            if *count == 0 {
                counts.remove(&hits[left].term);
            }
            left += 1;
        }
        let span = hit.end - hits[left].start;
        if counts.len() > best_count || counts.len() == best_count && span < best_span {
            best_start = hits[left].start;
            best_count = counts.len();
            best_span = span;
        }
    }
    let begin = document.body[..best_start]
        .char_indices()
        .rev()
        .nth(79)
        .map_or(0, |(offset, _)| offset);
    let end = document.body[begin..]
        .char_indices()
        .nth(360)
        .map_or(document.body.len(), |(offset, _)| begin + offset);
    let body_offset = document.raw.len().saturating_sub(document.body.len());
    let line = document.raw[..body_offset + begin].matches('\n').count() + 1;
    (document.body[begin..end].to_owned(), line)
}
impl Registry {
    pub fn search(&self, query: &str, id: &str, limit: usize, cursor: usize) -> Result<Value> {
        let query = query.trim();
        let id = id.trim();
        if query.is_empty() || query.encode_utf16().count() > 500 || !(1..=100).contains(&limit) {
            return Err(Error::new(400, "搜索参数无效"));
        }
        let vaults = if id.is_empty() {
            self.vaults()?
        } else {
            vec![self.vault(id)?]
        };
        let phrases: Vec<_> = query.split_whitespace().map(tokens).collect();
        let mut results = vec![];
        let mut unavailable = vec![];
        let mut skipped = 0;
        for vault in vaults {
            let scan = match self.scan(&vault.id) {
                Ok(scan) => scan,
                Err(e) => {
                    if !id.is_empty() {
                        return Err(e);
                    }
                    unavailable.push(resource_uri(&vault.id, ""));
                    continue;
                }
            };
            skipped += scan.skipped;
            for d in scan.notes() {
                let index = d.search_index.get_or_init(|| SearchIndex {
                    title: tokens(&format!("{}\n{}", d.title, d.relative)),
                    body: tokens(&d.body),
                });
                let body_hits = query_hits(&index.body, &phrases);
                let title_hits = query_hits(&index.title, &phrases);
                let found: HashSet<_> = body_hits
                    .iter()
                    .chain(&title_hits)
                    .map(|h| h.term)
                    .collect();
                if found.len() != phrases.len() {
                    continue;
                }
                let normalize = |s: &str| {
                    s.split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase()
                };
                let exact = [
                    d.title.as_str(),
                    filename(&d.relative),
                    stem(filename(&d.relative)),
                ]
                .iter()
                .any(|s| normalize(s) == normalize(query));
                let rank = if exact {
                    0
                } else if title_hits
                    .iter()
                    .map(|h| h.term)
                    .collect::<HashSet<_>>()
                    .len()
                    == phrases.len()
                {
                    1
                } else {
                    2
                };
                let score = body_hits.len() as f64 / (1.0 + 0.75 * index.body.len() as f64 / 500.0);
                results.push((d, rank, score, body_hits));
            }
        }
        results.sort_by(|a, b| {
            a.1.cmp(&b.1)
                .then_with(|| b.2.total_cmp(&a.2))
                .then_with(|| a.0.uri.cmp(&b.0.uri))
        });
        let (start, end, next) = page_bounds(results.len(), cursor, limit);
        let mut values = vec![];
        for (d, _, _, hits) in &results[start..end] {
            let mut value = d.public();
            let (text, line) = snippet(d, hits);
            value["snippet"] = text.into();
            value["start_line"] = line.into();
            values.push(value);
        }
        Ok(
            json!({"results":values,"total":results.len(),"next_cursor":next,"unavailable_vaults":unavailable,"skipped_documents":skipped}),
        )
    }
}
