use std::borrow::Cow;

use sakuban_core::{Chapter, Section, SpecWorkspace};

const RANKS: usize = 6;
const SNIPPET: usize = 90;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Chapter,
    Section,
    Text,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hit {
    pub reference: String,
    pub title: String,
    pub context: String,
    pub chapter: String,
    pub kind: Kind,
}

#[derive(Clone, Copy)]
enum Found<'a> {
    Chapter(&'a Chapter),
    Section(&'a Chapter, &'a Section),
    Text(&'a Chapter, &'a Section, usize),
}

impl Found<'_> {
    fn hit(self) -> Option<Hit> {
        let hit = |section: &Section, chapter: &Chapter, context: String, kind| Hit {
            reference: section.reference.clone(),
            title: section.title.clone(),
            context,
            chapter: chapter.title.clone(),
            kind,
        };
        Some(match self {
            Self::Chapter(chapter) => {
                let first = chapter.sections.first()?;
                Hit { title: chapter.title.clone(), ..hit(first, chapter, chapter.path.clone(), Kind::Chapter) }
            }
            Self::Section(chapter, section) => hit(section, chapter, section.reference.clone(), Kind::Section),
            Self::Text(chapter, section, line) => {
                let line = plain_line(section.body.split('\n').nth(line).unwrap_or_default());
                hit(section, chapter, cut(&line), Kind::Text)
            }
        })
    }
}

fn cut(line: &str) -> String {
    let mut units = 0;
    for (at, char) in line.char_indices() {
        units += char.len_utf16();
        if units > SNIPPET {
            return format!("{}…", &line[..at]);
        }
    }
    line.into()
}

pub fn search_spec(spec: &SpecWorkspace, query: &str, limit: usize) -> Vec<Hit> {
    let query = sakuban_core::text::trim(query).to_lowercase();
    let q = query.as_str();
    let keep = limit.max(1);
    let mut buckets: [Vec<Found>; RANKS] = Default::default();
    for chapter in &spec.chapters {
        let title = chapter.title.to_lowercase();
        let first = chapter.sections.first();
        let named = first.is_some() && (title.contains(q) || chapter.key.to_lowercase().contains(q));
        if named {
            offer(&mut buckets[rank_of(&title, q, [0, 1, 3])], keep, Found::Chapter(chapter));
        }
        if q.is_empty() {
            continue;
        }
        for (at, section) in chapter.sections.iter().enumerate() {
            let heading = section.title.to_lowercase();
            if heading.contains(q) || section.id.contains(q) {
                if !(named && at == 0 && heading == title) {
                    offer(&mut buckets[rank_of(&heading, q, [0, 2, 4])], keep, Found::Section(chapter, section));
                }
            } else {
                let body = section.body.to_lowercase();
                if let Some(at) = body.find(q) {
                    offer(&mut buckets[5], keep, Found::Text(chapter, section, body[..at].matches('\n').count()));
                }
            }
        }
    }
    buckets.into_iter().flatten().take(limit).filter_map(Found::hit).collect()
}

fn offer<'a>(bucket: &mut Vec<Found<'a>>, keep: usize, found: Found<'a>) {
    if bucket.len() < keep {
        bucket.push(found);
    }
}

fn rank_of(title: &str, query: &str, [exact, starts, holds]: [usize; 3]) -> usize {
    match title.strip_prefix(query) {
        Some("") => exact,
        Some(_) => starts,
        None => holds,
    }
}

pub fn plain_line(line: &str) -> String {
    let line = without_links(&without_comments(line));
    let line =
        line.trim_start_matches(|char: char| char.is_whitespace() || ">|*+-".contains(char)).trim_end_matches(|char: char| char.is_whitespace() || char == '|');
    let line = without_number(line).replace("**", "").replace("__", "").replace('`', "");
    let cells: Vec<&str> = line.split('|').collect();
    let last = cells.len() - 1;
    let cells = cells.iter().enumerate().map(|(at, cell)| {
        let cell = if at > 0 { cell.trim_start() } else { cell };
        if at < last { cell.trim_end() } else { cell }
    });
    one_space(cells.collect::<Vec<_>>().join(" · ").trim())
}

fn without_comments(line: &str) -> Cow<'_, str> {
    let mut kept = String::new();
    let mut rest = line;
    while let Some(start) = rest.find("<!--") {
        let Some(end) = rest[start + 4..].find("-->") else { break };
        kept.push_str(&rest[..start]);
        rest = &rest[start + 4 + end + 3..];
    }
    if kept.is_empty() && rest.len() == line.len() { Cow::Borrowed(line) } else { Cow::Owned(kept + rest) }
}

fn without_links(line: &str) -> String {
    let mut kept = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find("[[") {
        let inside = &rest[start + 2..];
        let end = inside.find(']').filter(|end| inside[*end..].starts_with("]]"));
        match end {
            Some(end) => {
                kept.push_str(&rest[..start]);
                let link = &inside[..end];
                kept.push_str(link.split_once('|').map_or(link, |(_, label)| label));
                rest = &inside[end + 2..];
            }
            None => {
                kept.push_str(&rest[..=start]);
                rest = &rest[start + 1..];
            }
        }
    }
    kept + rest
}

fn without_number(line: &str) -> &str {
    let after = line.trim_start_matches(|char: char| char.is_ascii_digit());
    match after.strip_prefix('.') {
        Some(rest) if after.len() < line.len() && rest.starts_with(char::is_whitespace) => rest.trim_start(),
        _ => line,
    }
}

fn one_space(line: &str) -> String {
    let mut said = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(char) = chars.next() {
        let many = char.is_whitespace() && chars.peek().is_some_and(|next| next.is_whitespace());
        said.push(if many { ' ' } else { char });
        while many && chars.next_if(|next| next.is_whitespace()).is_some() {}
    }
    said
}
