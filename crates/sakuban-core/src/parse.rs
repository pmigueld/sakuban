use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;

use crate::hash::hash_text;
use crate::slug_letters::{FOLDS, LETTERS};
use crate::text::{has_line_break, is_blank, is_space, trim, trim_end};
use crate::types::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedHeading {
    pub level: u8,
    pub title: String,
    pub marker: Option<SectionMarker>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WikiLink<'a> {
    pub range: Range<usize>,
    pub chapter: &'a str,
    pub section: Option<&'a str>,
    pub label: Option<&'a str>,
}

struct SlugWriter {
    slug: String,
    gap: bool,
}

impl SlugWriter {
    fn separate(&mut self) {
        self.gap = !self.slug.is_empty();
    }

    fn keep(&mut self, letter: char) {
        if self.gap {
            self.slug.push('-');
            self.gap = false;
        }
        self.slug.push(letter);
    }

    fn keep_syllable(&mut self, syllable: char) {
        let index = u32::from(syllable) - 0xac00;
        let tail = index % 28;
        let jamo = [Some(0x1100 + index / 588), Some(0x1161 + index % 588 / 28), (tail > 0).then_some(0x11a7 + tail)];
        jamo.into_iter().flatten().filter_map(char::from_u32).for_each(|letter| self.keep(letter));
    }

    fn write(&mut self, letter: char) {
        match letter {
            '-' | '_' => self.separate(),
            _ if is_space(letter) => self.separate(),
            _ if letter.is_ascii_alphanumeric() => self.keep(letter),
            '\0'..='\u{7f}' => {}
            '\u{ac00}'..='\u{d7a3}' => self.keep_syllable(letter),
            _ => match FOLDS.binary_search_by_key(&letter, |(from, _)| *from) {
                Ok(at) => FOLDS[at].1.chars().for_each(|part| if part == '-' { self.separate() } else { self.keep(part) }),
                Err(_) if is_letter_or_number(letter) => self.keep(letter),
                Err(_) => {}
            },
        }
    }
}

fn is_letter_or_number(letter: char) -> bool {
    let after = LETTERS.partition_point(|(from, _)| *from <= letter);
    after > 0 && letter <= LETTERS[after - 1].1
}

pub fn slugify(text: &str) -> String {
    let mut writer = SlugWriter { slug: String::with_capacity(text.len()), gap: false };
    text.to_lowercase().chars().for_each(|letter| writer.write(letter));
    if writer.slug.is_empty() { "section".to_owned() } else { writer.slug }
}

pub fn unique_id(base: &str, taken: &mut HashSet<String>) -> String {
    let id = if taken.contains(base) { first_free(base, 2, taken).0 } else { base.to_owned() };
    taken.insert(id.clone());
    id
}

fn first_free(base: &str, from: usize, taken: &HashSet<String>) -> (String, usize) {
    let mut number = from;
    loop {
        let id = format!("{base}-{number}");
        if !taken.contains(&id) {
            return (id, number);
        }
        number += 1;
    }
}

#[derive(Default)]
struct IdClaims {
    taken: HashSet<String>,
    next: HashMap<String, usize>,
}

impl IdClaims {
    fn claim(&mut self, base: &str) -> String {
        let id = if self.taken.contains(base) {
            let next = self.next.entry(base.to_owned()).or_insert(2);
            let (id, number) = first_free(base, *next, &self.taken);
            *next = number + 1;
            id
        } else {
            base.to_owned()
        };
        self.taken.insert(id.clone());
        id
    }
}

fn attribute(text: &str) -> Option<(&str, &str, &str)> {
    let start = text.trim_start_matches(is_space);
    if start.len() == text.len() || !start.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
        return None;
    }
    let name_end = start.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))?;
    let value = start[name_end..].strip_prefix("=\"")?;
    let value_end = value.find('"')?;
    Some((&start[..name_end], &value[..value_end], &value[value_end + 1..]))
}

fn marker_at(text: &str) -> Option<(SectionMarker, usize)> {
    let inner = text.strip_prefix("<!--")?.trim_start_matches(is_space);
    let prefix = ["section", "card"].into_iter().find(|prefix| inner.starts_with(prefix))?;
    let id_on = inner[prefix.len()..].strip_prefix(":id=\"")?;
    let id_end = id_on.find('"')?;
    let mut marker = SectionMarker { prefix: prefix.to_owned(), id: trim(&id_on[..id_end]).to_owned(), status: None, extra: Vec::new() };
    let mut rest = &id_on[id_end + 1..];
    while let Some((name, value, after)) = attribute(rest) {
        match SectionStatus::parse(value) {
            Some(status) if name == "status" && marker.status.is_none() => marker.status = Some(status),
            _ => marker.extra.push((name.to_owned(), value.to_owned())),
        }
        rest = after;
    }
    let after = rest.trim_start_matches(is_space).strip_prefix("-->")?;
    Some((marker, text.len() - after.len()))
}

pub fn parse_marker(text: &str) -> Option<(SectionMarker, Range<usize>)> {
    text.match_indices("<!--").find_map(|(start, _)| marker_at(&text[start..]).map(|(marker, length)| (marker, start..start + length)))
}

pub fn format_marker(marker: &SectionMarker) -> String {
    let mut out = format!("<!-- {}:id=\"{}\"", marker.prefix, marker.id);
    let status = marker.status.map(|status| ("status", status.as_str()));
    let extra = marker.extra.iter().map(|(name, value)| (name.as_str(), value.as_str()));
    for (name, value) in status.into_iter().chain(extra) {
        out.push(' ');
        out.push_str(name);
        out.push_str("=\"");
        out.push_str(value);
        out.push('"');
    }
    out.push_str(" -->");
    out
}

fn after_indent(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(' ');
    (line.len() - rest.len() <= 3).then_some(rest)
}

const INLINE_SPACE: [char; 2] = [' ', '\t'];

fn heading_parts(line: &str) -> Option<(u8, &str)> {
    let marks = after_indent(line)?;
    let rest = marks.trim_start_matches('#');
    let level = marks.len() - rest.len();
    if !(1..=6).contains(&level) || !(rest.is_empty() || rest.starts_with(INLINE_SPACE)) {
        return None;
    }
    let text = rest.trim_matches(INLINE_SPACE);
    (!has_line_break(text)).then_some((level as u8, text))
}

fn without_closing_marks(text: &str) -> &str {
    let end = text.trim_end_matches(INLINE_SPACE);
    let open = end.trim_end_matches('#');
    if open.len() < end.len() && open.ends_with(INLINE_SPACE) { open.trim_end_matches(INLINE_SPACE) } else { text }
}

pub fn parse_heading_line(line: &str) -> Option<ParsedHeading> {
    let (level, text) = heading_parts(line)?;
    let Some((marker, range)) = parse_marker(text) else {
        return Some(ParsedHeading { level, title: trim(without_closing_marks(text)).to_owned(), marker: None });
    };
    let text = [&text[..range.start], &text[range.end..]].concat();
    Some(ParsedHeading { level, title: trim(without_closing_marks(&text)).to_owned(), marker: Some(marker) })
}

pub fn format_heading_line(level: u8, title: &str, marker: Option<&SectionMarker>) -> String {
    let mut head = "#".repeat(usize::from(level));
    head.push(' ');
    head.push_str(title);
    head.truncate(trim_end(&head).len());
    if let Some(marker) = marker {
        head.push(' ');
        head.push_str(&format_marker(marker));
    }
    head
}

#[derive(Clone, Copy)]
struct Fence {
    mark: char,
    length: usize,
}

fn fence_line(line: &str) -> Option<(Fence, &str)> {
    let text = after_indent(line)?;
    let mark = text.chars().next().filter(|mark| matches!(mark, '`' | '~'))?;
    let info = text.trim_start_matches(mark);
    let length = text.len() - info.len();
    (length >= 3 && !has_line_break(info)).then_some((Fence { mark, length }, info))
}

pub fn code_spans(line: &str) -> Vec<Range<usize>> {
    let mut spans = Vec::new();
    let mut from = 0;
    while let Some(start) = line[from..].find('`').map(|at| from + at) {
        let rest = line[start..].trim_start_matches('`');
        let length = line.len() - start - rest.len();
        let closing = rest.find('`').map(|at| line.len() - rest.len() + at);
        let closed = closing.filter(|at| line.as_bytes()[*at..].iter().take(length).filter(|byte| **byte == b'`').count() == length);
        let end = match closed {
            Some(at) => at + length,
            None if length >= 2 => start + length / 2 * 2,
            None => break,
        };
        spans.push(start..end);
        from = end;
    }
    spans
}

fn without_code(line: &str) -> Cow<'_, str> {
    let spans = code_spans(line);
    if spans.is_empty() {
        return Cow::Borrowed(line);
    }
    let mut prose = String::with_capacity(line.len());
    let mut from = 0;
    for span in spans {
        prose.push_str(&line[from..span.start]);
        from = span.end;
    }
    prose.push_str(&line[from..]);
    Cow::Owned(prose)
}

fn opens_comment(line: &str) -> bool {
    let prose = without_code(line);
    prose.rfind("<!--").is_some_and(|open| !prose[open..].contains("-->"))
}

pub fn fenced_lines<S: AsRef<str>>(lines: &[S], from: usize) -> Vec<bool> {
    enum Inside {
        Prose,
        Comment,
        Fence(Fence),
    }
    let mut skipped = vec![false; lines.len()];
    let mut inside = Inside::Prose;
    for (line, skip) in lines.iter().zip(&mut skipped).skip(from) {
        let line = line.as_ref();
        match inside {
            Inside::Comment => {
                *skip = true;
                if line.contains("-->") {
                    inside = Inside::Prose;
                }
            }
            Inside::Fence(open) => {
                *skip = true;
                if fence_line(line).is_some_and(|(close, info)| close.mark == open.mark && close.length >= open.length && is_blank(info)) {
                    inside = Inside::Prose;
                }
            }
            Inside::Prose => match fence_line(line) {
                Some((fence, info)) if !(fence.mark == '`' && info.contains('`')) => {
                    *skip = true;
                    inside = Inside::Fence(fence);
                }
                _ if opens_comment(line) => inside = Inside::Comment,
                _ => {}
            },
        }
    }
    skipped
}

fn wiki_link_at(text: &str, start: usize) -> Option<WikiLink<'_>> {
    let inner = &text[start + 2..];
    let (chapter, rest) = inner.split_at(inner.find(['[', ']', '|', '#'])?);
    let (section, rest) = match rest.strip_prefix('#') {
        Some(rest) => rest.split_at_checked(rest.find(['[', ']', '|'])?).map(|(section, rest)| (Some(section), rest))?,
        None => (None, rest),
    };
    let (label, rest) = match rest.strip_prefix('|') {
        Some(rest) => rest.split_at_checked(rest.find(['[', ']'])?).map(|(label, rest)| (Some(label), rest))?,
        None => (None, rest),
    };
    let range = start..text.len() - rest.strip_prefix("]]")?.len();
    let before_label = |part: &'_ str| part.len() - usize::from(label.is_some() && part.ends_with('\\'));
    Some(match section {
        Some(section) => WikiLink { range, chapter, section: Some(&section[..before_label(section)]), label },
        None => WikiLink { range, chapter: &chapter[..before_label(chapter)], section, label },
    })
}

pub fn wiki_links(text: &str) -> impl Iterator<Item = WikiLink<'_>> {
    let mut from = 0;
    std::iter::from_fn(move || {
        while let Some(start) = text[from..].find("[[").map(|at| from + at) {
            if let Some(link) = wiki_link_at(text, start) {
                from = link.range.end;
                return Some(link);
            }
            from = start + 1;
        }
        None
    })
}

pub fn to_link_target(chapter: Option<&str>, section: Option<&str>, label: Option<&str>) -> Option<LinkTarget> {
    let named = |part: Option<&str>| part.map(trim).filter(|part| !part.is_empty()).map(str::to_owned);
    let target = LinkTarget { chapter: named(chapter), section_id: named(section), label: named(label) };
    (target.chapter.is_some() || target.section_id.is_some()).then_some(target)
}

pub fn extract_links(text: &str) -> Vec<LinkTarget> {
    if !text.contains('[') {
        return Vec::new();
    }
    let lines: Vec<&str> = text.split('\n').collect();
    let fenced = fenced_lines(&lines, 0);
    let mut seen = HashSet::new();
    let mut links = Vec::new();
    for (line, _) in lines.iter().zip(fenced).filter(|(line, fenced)| !fenced && line.contains('[')) {
        for link in wiki_links(&without_code(line)) {
            let Some(target) = to_link_target(Some(link.chapter), link.section, link.label) else { continue };
            if seen.insert((target.chapter.clone(), target.section_id.clone())) {
                links.push(target);
            }
        }
    }
    links
}

pub(crate) fn without_extension(name: &str) -> &str {
    match name.len().checked_sub(3).and_then(|at| name.split_at_checked(at)) {
        Some((stem, extension)) if extension.eq_ignore_ascii_case(".md") => stem,
        _ => name,
    }
}

pub(crate) fn without_number(name: &str) -> &str {
    let rest = name.trim_start_matches(|c: char| c.is_ascii_digit());
    if rest.len() == name.len() { name } else { rest.trim_start_matches(['-', '_', '.', ' ']) }
}

pub(crate) fn file_name(key: &str) -> &str {
    key.rsplit('/').next().unwrap_or(key)
}

pub fn chapter_key_of(path: &str) -> String {
    without_extension(path).to_owned()
}

fn capitalized(words: &str) -> String {
    let mut letters = words.chars();
    match letters.next() {
        Some(first) if first.len_utf16() == 1 => first.to_uppercase().chain(letters).collect(),
        _ => words.to_owned(),
    }
}

pub fn title_from_path(path: &str) -> String {
    let base = file_name(without_extension(path));
    let mut words = String::with_capacity(base.len());
    let mut joined = false;
    for letter in without_number(base).chars() {
        let joins = matches!(letter, '-' | '_');
        if !joins {
            words.push(letter);
        } else if !joined {
            words.push(' ');
        }
        joined = joins;
    }
    let words = trim(&words);
    if words.is_empty() { base.to_owned() } else { capitalized(words) }
}

fn unquoted(value: &str) -> &str {
    let inner = ['"', '\''].into_iter().find_map(|quote| value.strip_prefix(quote)?.strip_suffix(quote));
    inner.filter(|inner| !has_line_break(inner)).unwrap_or(value)
}

fn parse_frontmatter(lines: &[String]) -> (BTreeMap<String, String>, usize) {
    let closes = |line: &String| matches!(trim_end(line), "---" | "...");
    if lines.first().is_none_or(|line| trim_end(line) != "---") {
        return (BTreeMap::new(), 0);
    }
    let Some(end) = lines.iter().skip(1).position(closes).map(|at| at + 1) else {
        return (BTreeMap::new(), 0);
    };
    let entries = lines[1..end].iter().filter(|line| !line.starts_with(is_space)).filter_map(|line| {
        let (key, value) = line.split_once(':')?;
        let key = trim(key);
        (!key.is_empty()).then(|| (key.to_owned(), unquoted(trim(value)).to_owned()))
    });
    (entries.collect(), end + 1)
}

fn trim_blank_edges(lines: &[String]) -> String {
    let start = lines.iter().position(|line| !is_blank(line)).unwrap_or(lines.len());
    let end = lines.iter().rposition(|line| !is_blank(line)).map_or(start, |last| last + 1);
    lines[start..end].join("\n")
}

struct RawHeading {
    line: usize,
    parsed: ParsedHeading,
    explicit_id: Option<String>,
}

fn subtree_ends(headings: &[RawHeading], line_count: usize) -> Vec<usize> {
    let mut ends = vec![line_count; headings.len()];
    let mut closers: Vec<&RawHeading> = Vec::new();
    for (heading, end) in headings.iter().zip(&mut ends).rev() {
        while closers.last().is_some_and(|closer| closer.parsed.level > heading.parsed.level) {
            closers.pop();
        }
        *end = closers.last().map_or(line_count, |closer| closer.line);
        closers.push(heading);
    }
    ends
}

fn is_pinning(marker: &SectionMarker) -> bool {
    marker.extra.iter().any(|(name, value)| name == "context" && value == "always")
}

fn build_sections(key: &str, lines: &[String], headings: Vec<RawHeading>, mut ids: IdClaims) -> Vec<Section> {
    let subtree_ends = subtree_ends(&headings, lines.len());
    let next_lines: Vec<usize> = headings.iter().skip(1).map(|heading| heading.line).chain([lines.len()]).collect();
    let mut sections: Vec<Section> = Vec::with_capacity(headings.len());
    let mut open: Vec<usize> = Vec::new();
    for (index, heading) in headings.into_iter().enumerate() {
        let RawHeading { line, parsed: ParsedHeading { level, title, marker }, explicit_id } = heading;
        let has_marker = explicit_id.is_some();
        let id = explicit_id.unwrap_or_else(|| ids.claim(&slugify(&title)));
        while open.last().is_some_and(|last| sections[*last].level >= level) {
            open.pop();
        }
        let parent = open.last().copied();
        if let Some(parent) = parent {
            sections[parent].child_ids.push(id.clone());
        }
        let own_end_line = next_lines[index];
        let body = trim_blank_edges(&lines[line + 1..own_end_line]);
        sections.push(Section {
            reference: format!("{key}#{id}"),
            id,
            chapter_key: key.to_owned(),
            level,
            title: if title.is_empty() { "Untitled".to_owned() } else { title },
            status: marker.as_ref().and_then(|marker| marker.status),
            has_marker,
            pinned: marker.as_ref().is_some_and(is_pinning),
            marker: marker.filter(|_| has_marker),
            parent_id: parent.map(|parent| sections[parent].id.clone()),
            child_ids: Vec::new(),
            depth: parent.map_or(0, |parent| sections[parent].depth + 1),
            heading_line: line,
            own_end_line,
            subtree_end_line: subtree_ends[index],
            links: extract_links(&body),
            body,
        });
        open.push(index);
    }
    sections
}

pub fn parse_chapter(path: &str, content: Arc<str>, hash: Option<String>) -> Chapter {
    let key = chapter_key_of(path);
    let text = content.strip_prefix('\u{feff}').unwrap_or(&content);
    let bom_length = content.len() - text.len();
    let lines: Vec<String> = text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line).to_owned()).collect();

    let (frontmatter, frontmatter_end_line) = parse_frontmatter(&lines);
    let fenced = fenced_lines(&lines, frontmatter_end_line);
    let mut ids = IdClaims::default();
    let headings: Vec<RawHeading> = (frontmatter_end_line..lines.len())
        .filter(|line| !fenced[*line])
        .filter_map(|line| {
            let parsed = parse_heading_line(&lines[line])?;
            let explicit_id = parsed.marker.as_ref().filter(|marker| !marker.id.is_empty()).map(|marker| ids.claim(&marker.id));
            Some(RawHeading { line, parsed, explicit_id })
        })
        .collect();

    let first_heading_line = headings.first().map_or(lines.len(), |heading| heading.line);
    let preamble = trim_blank_edges(&lines[frontmatter_end_line..first_heading_line]);
    let sections = build_sections(&key, &lines, headings, ids);

    let field = |name: &str| frontmatter.get(name).map(|value| trim(value)).filter(|value| !value.is_empty());
    let opening_title = || sections.first().filter(|section| section.level == 1).map(|section| section.title.clone());
    Chapter {
        title: field("title").map(str::to_owned).or_else(opening_title).unwrap_or_else(|| title_from_path(path)),
        hash: hash.unwrap_or_else(|| hash_text(&content)),
        eol: if content.contains("\r\n") { Eol::CrLf } else { Eol::Lf },
        pinned: field("context").is_some_and(|value| value.to_lowercase() == "always"),
        parent: frontmatter.get("parent").and_then(|parent| extract_links(parent).into_iter().next()),
        preamble_links: extract_links(&preamble),
        path: path.to_owned(),
        key,
        lines,
        frontmatter,
        frontmatter_end_line,
        preamble,
        sections,
        bom_length,
        content,
    }
}
